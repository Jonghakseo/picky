/**
 * Auto delivery of a message sent to a working Pickle (Hub > Plugins > Auto delivery, core setting `pickleAgent.autoRoute`).
 * A plain send is a steer. With the plugin on, the Pickle's daemon asks the primary how the message should reach the model
 * (`classifyPickleInput`) and applies the answer. docs/pickle-input-routing.md holds the rules and their limits, and
 * `tools/pickle-input-routing/tla/` the TLA+ model of them: change a rule here and there together.
 */
import type { PickyAgentSession } from "../protocol.js";

/**
 * - `steer`: read at the next step of the work in progress. Nothing is stopped.
 * - `interrupt`: read soon. A reply being written is stopped at once; running tools are stopped once their batch has run for
 *   `PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS`.
 * - `urgent`: the step running now must not finish. Everything is stopped at once.
 *
 * Holding a message until the task ends (a follow-up) is never decided here: only the user chooses it (`Option + Return`).
 */
export const PICKLE_INPUT_ROUTES = ["steer", "interrupt", "urgent"] as const;
export type PickleInputRoute = typeof PICKLE_INPUT_ROUTES[number];

/** How long a batch of tool calls may run before an `interrupt` message stops it, counted from the batch's first tool. */
export const PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS = 10_000;

/** A steer is worth less every second it waits, so the primary gives up after this and the message goes as a plain steer. */
export const PICKLE_INPUT_ROUTE_TIMEOUT_MS = 6_000;

/** What reaches the model of the message and of the work. A decision needs the gist. */
export const PICKLE_INPUT_ROUTE_MESSAGE_LIMIT = 2_000;
export const PICKLE_INPUT_ROUTE_ACTIVITY_LIMIT = 3_000;

/**
 * One word, but a model may think first even at its least reasoning, and a reply cut off at the limit is a plain steer. The
 * time limit bounds the wait, so this only has to be larger than such a thought.
 */
export const PICKLE_INPUT_ROUTE_MAX_TOKENS = 1_000;

export const PICKLE_INPUT_ROUTE_SYSTEM_PROMPT = [
  "A user sent a message to an AI agent that is in the middle of a task. Decide how the message should reach the agent. Reply with exactly one word: steer, interrupt, or urgent.",
  "",
  "The agent reads a steer only when the step it is on ends, which can take many minutes. An interrupt stops that step so the agent reads the message now.",
  "",
  "interrupt, when any of these holds:",
  "- The user wants the agent to stop, pause, wait, or hold off, even briefly.",
  "- The user rules out, or tells the agent not to do, something that is part of the work under way.",
  "- The user wants the work under way done differently: another method, target, source, or order.",
  "- The user says the agent misunderstood, or corrects a fact the work under way rests on.",
  "- The agent is waiting (for a code, a file, an approval, a sign-in, a process to end) and the message supplies it, asks what is needed for it, or says the wait is over.",
  "",
  "urgent: like interrupt, and the step running right now would do harm or could not be undone if it finished (pushing to the wrong branch, deleting or sending something the user does not want). A message that asks for such an action is not urgent.",
  "",
  "steer, for everything else: the work under way is still wanted as it is, and the message adds to it. Extra information, one more request, a change to something already finished, a small fix to make along the way, what to do next or at the end, a question, a choice the agent asked for, approval, thanks.",
  "",
  "Judge by what the message means for the work under way, in whatever language it is written, not by its tone, length, or single words. When it could be either, ask whether the agent would throw away or redo what it is making now once it has read the message: if so choose interrupt, otherwise steer.",
  "",
  "A tool stopped halfway can leave its effect half done. When the running tool pushes, publishes, deploys, installs, or migrates something and the message is not against that, choose steer. No explanation.",
].join("\n");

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
 * - `steerWithDeadline`: a steer, stopped for once the tool batch reaches the deadline or a new reply starts with it still queued.
 * - `interruptNow`: stop the turn and deliver.
 */
export type PickleInputRouteAction = "send" | "steerWithDeadline" | "interruptNow";

/** Decided from the turn's state at the moment of applying, never from the state the classifier saw. */
export function pickleInputRouteAction(route: PickleInputRoute, phase: PickleTurnPhase, deadlineMs: number = PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS): PickleInputRouteAction {
  if (phase.kind === "idle" || route === "steer") return "send";
  if (route === "urgent" || phase.kind === "responding") return "interruptNow";
  return phase.batchElapsedMs >= deadlineMs ? "interruptNow" : "steerWithDeadline";
}
