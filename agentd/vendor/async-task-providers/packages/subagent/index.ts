/**
 * Subagent Tool - Delegate tasks to specialized agents
 *
 * Spawns a separate `pi` process for each subagent invocation,
 * giving it an isolated context window.
 *
 * Supports a single run mode via the CLI-style `subagent` command.
 *
 * Uses JSON mode to capture structured output from subagents.
 *
 * Architecture:
 *   types.ts     — Type definitions, interfaces, Typebox schemas
 *   store.ts     — Shared state (SubagentStore) and state-mutation helpers
 *   format.ts    — Token/usage/tool-call formatting utilities
 *   session.ts   — Session file management and context helpers
 *   runner.ts    — Subagent process execution, agent matching, concurrency
 *   replay.ts    — Session replay viewer (TUI overlay)
 *   widget.ts    — Run status widget (above-editor display)
 *   commands.ts  — Tool handler, slash-commands, event handlers
 *   lifecycle.ts — Hang detection sweeps and shutdown cleanup
 *   index.ts     — Thin boot orchestrator (this file)
 *
 * Boot strategy: this entrypoint imports only constants and registers thin
 * event wrappers, then loads the heavy module graph lazily in the background.
 * before_agent_start awaits the lazy core so tools (subagent, list-agents,
 * ask_master) are always registered before the first agent turn — including
 * headless (`pi -p`) runs.
 */

import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { SubagentAsyncTasks } from "./async-task-lifecycle.js";
import { HANG_CHECK_INTERVAL_MS } from "./constants.js";
import { guardQueuedDeliveries } from "./delivery-guard.js";
import { SUBAGENT_COMMANDS, SUBAGENT_SHORTCUTS, type SubagentCommandName } from "./registration-manifest.js";
import { handleRunningReminderContext, ReminderAnchors } from "./running-reminder.js";

interface SubagentCore {
	store: import("./store.js").SubagentStore;
	commands: typeof import("./commands.js");
	registrations: import("./commands.js").SubagentRegistrations;
	escalation: typeof import("./escalation.js");
	lifecycle: typeof import("./lifecycle.js");
}

/**
 * A host (Picky) turns subagents off by creating the file this names. The check runs each time the extension
 * loads, so a reload applies it. The provider still answers the host's async-task handshake, because the host
 * waits for every provider it bundles; no tool, command, shortcut, or prompt hook is registered.
 */
export const HOST_DISABLED_FILE_ENV = "PI_SUBAGENT_DISABLED_FILE";

function disabledByHost(env: NodeJS.ProcessEnv = process.env): boolean {
	const file = env[HOST_DISABLED_FILE_ENV]?.trim();
	return file ? existsSync(file) : false;
}

function registerProviderOnly(host: ExtensionAPI): void {
	const asyncTasks = new SubagentAsyncTasks(host);
	host.on("session_start", (_event, ctx) => {
		try {
			if (host.events) asyncTasks.bind(ctx.sessionManager.getSessionId());
		} catch (error) {
			process.stderr.write(`[subagent] session binding failed: ${error instanceof Error ? error.message : error}\n`);
		}
	});
	host.on("session_shutdown", () => {
		asyncTasks.shutdown();
	});
}

export default function (host: ExtensionAPI) {
	if (disabledByHost()) {
		registerProviderOnly(host);
		return;
	}
	// Completions are queued while the agent is busy; the guard restores any the queue drops on Escape.
	const pi = guardQueuedDeliveries(host);
	const asyncTasks = new SubagentAsyncTasks(pi);
	let core: SubagentCore | null = null;
	let corePromise: Promise<SubagentCore> | null = null;
	/** Serializes session lifecycle work so events apply in dispatch order. */
	let chain: Promise<void> = Promise.resolve();

	const loadCore = (): Promise<SubagentCore> => {
		corePromise ??= (async () => {
			const [commands, escalation, lifecycle, storeMod] = await Promise.all([
				import("./commands.js"),
				import("./escalation.js"),
				import("./lifecycle.js"),
				import("./store.js"),
			]);
			const store = storeMod.createStore();
			store.asyncTasks = asyncTasks;
			const registrations = commands.registerAll(pi, store);
			core = { store, commands, registrations, escalation, lifecycle };
			return core;
		})().catch((error) => {
			corePromise = null;
			throw error;
		});
		return corePromise;
	};

	const enqueue = (fn: (core: SubagentCore) => void): Promise<void> => {
		chain = chain
			.then(() => loadCore())
			.then(fn)
			.catch((err) => {
				process.stderr.write(`[subagent] deferred init failed: ${err instanceof Error ? err.message : err}\n`);
			});
		return chain;
	};

	const getCommandDefinition = async (name: SubagentCommandName) => {
		const loaded = await loadCore();
		await chain;
		const definition = loaded.registrations.commands.get(name);
		if (!definition) throw new Error(`Subagent command definition not found: ${name}`);
		return definition;
	};

	// Register lightweight proxies synchronously so Pi's initial autocomplete
	// and command registry contain every subagent command before lazy core load.
	for (const [name, description] of Object.entries(SUBAGENT_COMMANDS) as Array<[SubagentCommandName, string]>) {
		pi.registerCommand(name, {
			description,
			getArgumentCompletions: async (prefix) => {
				const definition = await getCommandDefinition(name);
				return definition.getArgumentCompletions?.(prefix) ?? null;
			},
			handler: async (args, ctx) => {
				const definition = await getCommandDefinition(name);
				return definition.handler(args, ctx);
			},
		});
	}

	// These entries document text-prefix shortcuts in /hotkeys. Actual routing
	// remains in commands.ts input handlers after the lazy core is loaded.
	for (const [shortcut, description] of Object.entries(SUBAGENT_SHORTCUTS)) {
		pi.registerShortcut(shortcut as never, {
			description,
			handler: async () => {},
		});
	}

	// Start loading in the background without blocking extension boot.
	// setTimeout keeps the load out of the boot path's microtask drains.
	setTimeout(() => {
		void loadCore().catch(() => {
			// Reported when the first enqueue/await surfaces the failure.
		});
	}, 0);

	let hangCheckTimer: ReturnType<typeof setInterval> | undefined;
	let sessionGeneration = 0;
	const reminderAnchors = new ReminderAnchors();

	pi.on("session_start", (_event, ctx) => {
		const generation = ++sessionGeneration;
		reminderAnchors.clear();
		const sessionId = ctx.sessionManager.getSessionId();
		// Fence tool admission synchronously, before lazy lifecycle work can yield.
		try {
			if (pi.events) asyncTasks.bind(sessionId);
		} catch (error) {
			process.stderr.write(`[subagent] session binding failed: ${error instanceof Error ? error.message : error}\n`);
			return;
		}
		enqueue(async (c) => {
			if (generation !== sessionGeneration) return;
			if (pi.events) await asyncTasks.provider.whenDiscovered();
			if (generation !== sessionGeneration || ctx.sessionManager.getSessionId() !== sessionId) return;
			c.store.disposed = false;
			c.commands.handleSessionStart(asyncTasks.wrap(pi), c.store, ctx as unknown as ExtensionContext);
			c.escalation.maybeRegisterAskMaster(pi, ctx);
		});
		if (!hangCheckTimer) {
			hangCheckTimer = setInterval(() => {
				if (core) core.lifecycle.checkForHungRuns(core.store, pi);
			}, HANG_CHECK_INTERVAL_MS);
		}
	});

	pi.on("session_shutdown", async (event) => {
		++sessionGeneration;
		reminderAnchors.clear();
		asyncTasks.shutdown();
		if (hangCheckTimer) {
			clearInterval(hangCheckTimer);
			hangCheckTimer = undefined;
		}
		// Wait for any queued session_start work so its loadCore() is visible here.
		await chain;
		if (!corePromise) return;
		const c = await loadCore();
		c.lifecycle.shutdownSubagentRuns(c.store, pi, event.reason);
		c.commands.handleSessionShutdown();
		c.lifecycle.cleanupPixelTimer();
	});

	pi.on("before_agent_start", async (event, ctx) => {
		const c = await loadCore();
		await chain;
		return c.commands.handleBeforeAgentStart(event, ctx, c.store);
	});

	// before_agent_start misses turns started by a delivered completion or a steer; context covers every
	// LLM call, including the ones inside a tool loop. Reminders are pinned to the message they were first
	// rendered after, so mid-turn requests keep them without moving the cached prefix.
	// No core means no run was ever started, so there is nothing to wait for.
	// context_with_system, not context: when a context handler changes the list, Pi folds every system
	// message (changed prompt sections, added tools) into one new head, and the request shares no cached
	// prefix with the one before it.
	pi.on("context_with_system", (event, ctx) => {
		if (!core || core.store.disposed) return;
		let sessionFile: string | undefined;
		try {
			sessionFile = ctx.sessionManager.getSessionFile?.();
		} catch {
			sessionFile = undefined;
		}
		return handleRunningReminderContext(reminderAnchors, event.messages, core.store, sessionFile);
	});

	// If input arrives while the core is still loading, awaiting here lets the
	// live handler-array dispatch reach the shortcut handlers registerAll adds.
	pi.on("input", async () => {
		if (!core) await loadCore().catch(() => {});
		return { action: "continue" as const };
	});
}
