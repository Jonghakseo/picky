import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it } from "vitest";
import { discoverAgents } from "../packages/subagent/agents.js";
import subagentExtension from "../packages/subagent/index.js";
import { offerStarterPackIfEmpty } from "../packages/subagent/starter-pack.js";

// Picky owns the user-level agents and the on/off switch. These seams are a local patch on the vendored
// package (PROVENANCE.txt), so the tests name what Picky relies on.

let root: string;
const saved = { ...process.env };

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "picky-subagent-host-"));
	process.env.PI_CODING_AGENT_DIR = join(root, "pi");
	await mkdir(join(root, "pi", "agents"), { recursive: true });
	await mkdir(join(root, "host"), { recursive: true });
});

afterEach(async () => {
	process.env = { ...saved };
	await rm(root, { recursive: true, force: true });
});

const agentFile = (name: string) => `---\nname: ${name}\ndescription: ${name} description\n---\n\nPrompt of ${name}.\n`;

it("reads user-level agents from the host's directory instead of Pi's", async () => {
	await writeFile(join(root, "pi", "agents", "from-pi.md"), agentFile("from-pi"));
	await writeFile(join(root, "host", "from-host.md"), agentFile("from-host"));

	expect(discoverAgents(root).agents.map((agent) => agent.name)).toEqual(["from-pi"]);

	process.env.PI_SUBAGENT_AGENTS_DIR = join(root, "host");
	expect(discoverAgents(root).agents.map((agent) => agent.name)).toEqual(["from-host"]);
});

it("never offers the starter pack when the host owns the agents", async () => {
	process.env.PI_SUBAGENT_AGENTS_DIR = join(root, "host");
	let asked = false;
	const offer = await offerStarterPackIfEmpty({
		cwd: root,
		hasUI: true,
		ui: {
			confirm: async () => {
				asked = true;
				return true;
			},
		},
	});
	expect(offer.status).toBe("not-needed");
	expect(asked).toBe(false);
});

function fakePi() {
	const frames: Array<Record<string, unknown>> = [];
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const registered: string[] = [];
	const pi = {
		events: {
			on: () => () => {},
			emit: (_channel: string, message: unknown) => {
				frames.push(message as Record<string, unknown>);
			},
		},
		on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
			handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		},
		registerCommand: (name: string) => registered.push(`command:${name}`),
		registerShortcut: (name: string) => registered.push(`shortcut:${name}`),
		registerTool: (tool: { name: string }) => registered.push(`tool:${tool.name}`),
	};
	return { pi: pi as unknown as ExtensionAPI, frames, handlers, registered };
}

// parity: P23-201
it("registers nothing but still answers the host's provider handshake while the host turned it off", async () => {
	const marker = join(root, "host", "disabled");
	await writeFile(marker, "");
	process.env.PI_SUBAGENT_DISABLED_FILE = marker;
	const { pi, frames, handlers, registered } = fakePi();

	subagentExtension(pi);

	expect(registered).toEqual([]);
	expect([...handlers.keys()].sort()).toEqual(["session_shutdown", "session_start"]);
	for (const start of handlers.get("session_start") ?? []) start({}, { sessionManager: { getSessionId: () => "pi-session" } });
	expect(frames.some((frame) => frame.providerId === "subagent" && frame.piSessionId === "pi-session")).toBe(true);
	for (const stop of handlers.get("session_shutdown") ?? []) stop({ reason: "quit" }, {});
});

it("registers its commands when the marker file is absent", async () => {
	process.env.PI_SUBAGENT_DISABLED_FILE = join(root, "host", "disabled");
	const { pi, registered, handlers } = fakePi();

	subagentExtension(pi);

	expect(registered).toContain("command:subagents");
	for (const stop of handlers.get("session_shutdown") ?? []) await stop({ reason: "quit" }, {});
});
