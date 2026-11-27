/**
 * Auto delivery of a message sent to a working Pickle (Hub > Plugins > Auto delivery, core setting `pickleAgent.autoRoute`).
 * A plain send is a steer. With the plugin on, the Pickle's daemon asks the primary how the message should reach the model
 * (`classifyPickleInput`) and applies the answer. docs/pickle-input-routing.md holds the rules and their limits, and
 * `tools/pickle-input-routing/tla/` the TLA+ model of them: change a rule here and there together.
 */
import type { PickyAgentSession } from "../protocol.js";

/**
 * - `steer`: read at the next step of the work in progress. Nothing is stopped.
 * - `queue`: read after the work in progress ends (a follow-up).
 * - `interrupt`: read soon. A reply being written is stopped at once; running tools are stopped once their batch has run for
 *   `PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS`.
 * - `urgent`: the step running now must not finish. Everything is stopped at once.
 */
export const PICKLE_INPUT_ROUTES = ["steer", "queue", "interrupt", "urgent"] as const;
export type PickleInputRoute = typeof PICKLE_INPUT_ROUTES[number];

/** How long a batch of tool calls may run before an `interrupt` message stops it, counted from the batch's first tool. */
export const PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS = 10_000;

/** A steer is worth less every second it waits, so the primary gives up after this and the message goes as a plain steer. */
export const PICKLE_INPUT_ROUTE_TIMEOUT_MS = 6_000;

/** What reaches the model of the message and of the work. A decision needs the gist. */
export const PICKLE_INPUT_ROUTE_MESSAGE_LIMIT = 2_000;
export const PICKLE_INPUT_ROUTE_ACTIVITY_LIMIT = 3_000;

/** One word; the room also covers a model that spends a few tokens on thinking first. */
export const PICKLE_INPUT_ROUTE_MAX_TOKENS = 200;

export const PICKLE_INPUT_ROUTE_SYSTEM_PROMPT = [
  "A user sent a message to an AI agent that is in the middle of a task. Decide how the message should reach the agent.",
  "Reply with exactly one word: steer, queue, interrupt, or urgent.",
  "steer: an adjustment, a correction of detail, or extra information for the task in progress. The agent reads it at its next step and keeps going. Choose this when unsure.",
  "queue: a separate or later request (\"after that\", \"when you are done\", \"next\") that should not disturb the task in progress. The agent reads it when the task ends.",
  "interrupt: the task in progress is going the wrong way or is no longer wanted, so letting a long step run on wastes time. The agent should read the message soon, even if a long-running step is stopped for it.",
  "urgent: the step that is running right now must not finish, because its effect is harmful or cannot be undone (pushing to the wrong branch, deleting or sending something). Everything stops at once.",
  "Judge by what the message means for the task, in whatever language it is written. No explanation.",
].join(" ");

export type PickleInputRouteSuggestion = { route: PickleInputRoute } | { skipped: "disabled" };

/** How a Pickle's daemon asks for a decision: in the primary itself, or over the Host's session endpoint from a child. */
export interface PickleInputRouteSource {
  suggest(message: string, activity: string, signal?: AbortSignal): Promise<PickleInputRouteSuggestion>;
}

function clip(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

export function pickleInputRoutePrompt(message: string, activity: string): string {
  return `What the agent is doing:\n${clip(activity, PICKLE_INPUT_ROUTE_ACTIVITY_LIMIT) || "(unknown)"}\n\nThe user's new message:\n${clip(message, PICKLE_INPUT_ROUTE_MESSAGE_LIMIT)}`;
}

/** The first route word in the reply. Anything else is a steer, the delivery a plain send has always had. */
export function parsePickleInputRoute(reply: string): PickleInputRoute {
  const word = /[a-z]+/.exec(reply.toLowerCase())?.[0];
  return PICKLE_INPUT_ROUTES.find((route) => route === word) ?? "steer";
}

const ACTIVITY_LINE_LIMIT = 300;

/**
 * The work in progress, for the model that decides: what the user asked last, the open todo items, the tools running now, and
 * the end of what the agent wrote last. Plain lines; never logged.
 */
export function describePickleActivity(session: PickyAgentSession, nowMs: number): string {
  const lines: string[] = [];
  const line = (label: string, value: string | undefined): void => {
    const text = value?.replace(/\s+/g, " ").trim();
    if (text) lines.push(`${label}: ${text.length > ACTIVITY_LINE_LIMIT ? `${text.slice(0, ACTIVITY_LINE_LIMIT)}…` : text}`);
  };
  line("Task name", session.title);
  line("Last request", session.lastRequest?.text);
  for (const todo of session.todoState?.tasks ?? []) {
    if (todo.status === "in_progress") line("Working on", todo.content);
  }
  const running = (session.tools ?? []).filter((tool) => tool.status === "running");
  for (const tool of running) {
    const startedMs = tool.startedAt ? Date.parse(tool.startedAt) : Number.NaN;
    const seconds = Number.isFinite(startedMs) ? Math.max(0, Math.round((nowMs - startedMs) / 1000)) : undefined;
    line(`Running tool (${seconds === undefined ? "just started" : `${seconds}s so far`})`, `${tool.name} ${tool.argsPreview ?? tool.preview ?? ""}`);
  }
  if (running.length === 0) lines.push("Running tool: none, the agent is thinking or writing");
  const messages = session.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.kind !== "agent_text" || !message.text) continue;
    line("Agent's last words", message.text.slice(-ACTIVITY_LINE_LIMIT));
    break;
  }
  return lines.join("\n");
}

/** Where the model's turn is when a decision is applied. `idle`: no turn runs, so any message simply starts one. */
export type PickleTurnPhase =
  | { kind: "idle" }
  /** The model is thinking or writing a reply (tool call arguments included). Stopping it loses tokens, nothing else. */
  | { kind: "responding" }
  /** Tool calls are running. `batchElapsedMs` counts from the first tool of the batch the model asked for together. */
  | { kind: "tools"; batchElapsedMs: number };

/**
 * - `send`: the plain steer (it starts a turn when none runs).
 * - `followUp`: after the work in progress.
 * - `steerWithDeadline`: a steer, stopped for once the tool batch reaches the deadline or a new reply starts with it still queued.
 * - `interruptNow`: stop the turn and deliver.
 */
export type PickleInputRouteAction = "send" | "followUp" | "steerWithDeadline" | "interruptNow";

/** Decided from the turn's state at the moment of applying, never from the state the classifier saw. */
export function pickleInputRouteAction(route: PickleInputRoute, phase: PickleTurnPhase, deadlineMs: number = PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS): PickleInputRouteAction {
  if (phase.kind === "idle" || route === "steer") return "send";
  if (route === "queue") return "followUp";
  if (route === "urgent" || phase.kind === "responding") return "interruptNow";
  return phase.batchElapsedMs >= deadlineMs ? "interruptNow" : "steerWithDeadline";
}
