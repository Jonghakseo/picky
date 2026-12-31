/**
 * Auto delivery (Hub > Plugins > Auto delivery): decides how a plain send to a working Pickle reaches the model, and carries
 * the decision out. Rules, limits, and the reasons for each are in docs/pickle-input-routing.md; the state machine is modelled
 * in `tools/pickle-input-routing/tla/PickleInputRoute.tla` (the take-back itself is `SessionQueueCommandService.takeQueuedSteers`). Change a rule here together with the model.
 *
 * The rules the model checks:
 *   - Decisions are asked for at once, applied one at a time in the order the messages were sent.
 *   - A follow-up the user chose is never decided, but waits behind earlier messages still waiting for their decision.
 *   - A decision is applied to the turn's state at that moment, never to the state the deciding model was shown.
 *   - A message that should be read soon while tools run goes in as a steer with a deadline: it stops the turn only when the
 *     tool batch has run for the deadline, or a new reply starts while the message is still queued.
 *   - Stopping the turn takes the queued steers out first and sends them again in order, so no message is read twice and
 *     none overtakes an earlier one. Follow-ups (only the user queues them) stay queued and are read when the new turn ends.
 *   - The user's stop cancels messages that were not applied yet (their send fails, and the app puts the text back in the
 *     composer), and waits for a stop-and-deliver that is already under way.
 */
import {
  describePickleActivity, PICKLE_INPUT_ROUTE_TIMEOUT_MS, PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS, pickleInputRouteAction,
  type PickleInputRoute, type PickleInputRouteSource, type PickleTurnPhase,
} from "../domain/pickle-input-route.js";
import type { QueuedInputResend } from "../domain/queue-policy.js";
import type { TurnStopReason } from "../domain/turn-stop-marker.js";
import { logAgentd } from "../local-log.js";
import type { PickyAgentSession, PickyContextPacket } from "../protocol.js";
import type { RuntimeEvent } from "../runtime/types.js";

/** What the router needs of the session supervisor. */
export interface PickleInputRouterPort {
  steer(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled?: boolean): Promise<PickyAgentSession>;
  followUp(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled?: boolean): Promise<PickyAgentSession>;
  session(sessionId: string): PickyAgentSession | undefined;
  turnTakesQueuedInput(sessionId: string): boolean;
  /** Stops the turn and hands back the steers that were still queued. `undefined`: nothing was stopped. */
  interruptForInput(sessionId: string, requireQueuedItemId?: string): Promise<QueuedInputResend[] | undefined>;
  /** The messages the turn was stopped for were sent, or could not be. */
  interruptSettled(sessionId: string): void;
}

/** The session supervisor, as far as auto delivery uses it. */
export interface PickleInputRoutingSupervisor {
  steer(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled?: boolean): Promise<PickyAgentSession>;
  followUp(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled?: boolean): Promise<PickyAgentSession>;
  get(sessionId: string): PickyAgentSession | undefined;
  abortResponse(sessionId: string, reason?: TurnStopReason): Promise<unknown>;
  queueCommands: {
    turnTakesQueuedInput(sessionId: string): boolean;
    takeQueuedSteers(sessionId: string, requireItemId?: string): Promise<QueuedInputResend[] | undefined>;
    releaseYieldingFollowUps(sessionId: string): void;
  };
}

/** Stopping the turn for a message: the queued steers come out first, then the turn stops, with the follow-ups left queued. */
export function pickleInputRouterPort(supervisor: PickleInputRoutingSupervisor): PickleInputRouterPort {
  return {
    steer: (sessionId, text, context, visualDslEnabled) => supervisor.steer(sessionId, text, context, visualDslEnabled),
    followUp: (sessionId, text, context, visualDslEnabled) => supervisor.followUp(sessionId, text, context, visualDslEnabled),
    session: (sessionId) => supervisor.get(sessionId),
    turnTakesQueuedInput: (sessionId) => supervisor.queueCommands.turnTakesQueuedInput(sessionId),
    interruptForInput: async (sessionId, requireQueuedItemId) => {
      const taken = await supervisor.queueCommands.takeQueuedSteers(sessionId, requireQueuedItemId);
      if (taken) await supervisor.abortResponse(sessionId, "input");
      return taken;
    },
    interruptSettled: (sessionId) => supervisor.queueCommands.releaseYieldingFollowUps(sessionId),
  };
}

export interface PickleInputRouterOptions {
  now?: () => number;
  deadlineMs?: number;
  /** How long the router itself waits for a decision before sending a plain steer. */
  decisionTimeoutMs?: number;
}

/** The user stopped the Pickle before the message was applied. The app answers a failed send by restoring the text. */
export class PickleInputStoppedError extends Error {
  readonly code = "stoppedBeforeDelivery";
  constructor() {
    super("The Pickle was stopped before this message was delivered.");
    this.name = "PickleInputStoppedError";
  }
}

interface HeldInput {
  /** Rejects with `PickleInputStoppedError` when the user stops the Pickle first. */
  stopped: Promise<never>;
  stop: () => void;
}

/** An `interrupt` message waiting in the steering queue under a deadline. */
interface ArmedInput {
  itemId: string;
}

interface SessionRouting {
  /** Applies and deadline checks, one at a time. Never rejects. */
  chain: Promise<void>;
  held: Set<HeldInput>;
  armed: ArmedInput[];
  /** When the running tool batch started. Absent while the model thinks or writes, and while a turn is starting. */
  batchStartedAt?: number;
  /** A reply is being written. The model took at most one queued steer before it began, so a steer still queued waits for all of it. */
  replying: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** `followUp`: the user chose to send after the task (never a decision of the model). */
type Decision = PickleInputRoute | "off" | "followUp";

/** Slash commands and `!` shell lines are commands, not messages to weigh. */
function isCommandInput(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith("/") || trimmed.startsWith("!");
}

function queuedSteerId(session: PickyAgentSession, text: string, taken: ReadonlySet<string>): string | undefined {
  const items = session.queuedSteers ?? [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.id && !taken.has(item.id) && (item.displayText ?? item.text) === text) return item.id;
  }
  return undefined;
}

export class PickleInputRouter {
  private readonly sessions = new Map<string, SessionRouting>();
  private readonly now: () => number;
  private readonly deadlineMs: number;
  private readonly decisionTimeoutMs: number;

  constructor(private readonly port: PickleInputRouterPort, private readonly source: PickleInputRouteSource, options: PickleInputRouterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.deadlineMs = options.deadlineMs ?? PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS;
    this.decisionTimeoutMs = options.decisionTimeoutMs ?? PICKLE_INPUT_ROUTE_TIMEOUT_MS + 2_500;
  }

  /** A plain send. Resolves once the message is applied: queued, sent, or delivered after a stop. */
  async submit(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled = false): Promise<PickyAgentSession> {
    const routing = this.routing(sessionId);
    const weighed = this.port.turnTakesQueuedInput(sessionId) && !isCommandInput(text);
    // Nothing to decide and nothing ahead of it: the plain steer, as without the plugin.
    if (!weighed && routing.held.size === 0) return this.port.steer(sessionId, text, context, visualDslEnabled);
    return this.hold(sessionId, routing, { text, ...(context ? { context } : {}), visualDslEnabled }, weighed ? this.decide(sessionId, text) : Promise.resolve("off"));
  }

  /**
   * A follow-up the user chose. Nothing is decided, but it waits behind messages sent earlier that are still waiting for their
   * decision: sent at once, a turn that ends in the meantime would read it before them.
   */
  async followUp(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled = false): Promise<PickyAgentSession> {
    const routing = this.sessions.get(sessionId);
    if (!routing || routing.held.size === 0) return this.port.followUp(sessionId, text, context, visualDslEnabled);
    return this.hold(sessionId, routing, { text, ...(context ? { context } : {}), visualDslEnabled }, Promise.resolve("followUp"));
  }

  private async hold(sessionId: string, routing: SessionRouting, input: QueuedInputResend, decision: Promise<Decision>): Promise<PickyAgentSession> {
    let stop: () => void = () => undefined;
    const stopped = new Promise<never>((_resolve, reject) => { stop = () => reject(new PickleInputStoppedError()); });
    stopped.catch(() => undefined);
    const held: HeldInput = { stopped, stop };
    routing.held.add(held);
    const applied = routing.chain.then(async () => {
      const route = await Promise.race([decision, stopped]);
      routing.held.delete(held);
      return this.apply(sessionId, routing, input, route);
    });
    routing.chain = applied.then(() => undefined, () => undefined);
    try {
      return await Promise.race([applied, stopped]);
    } finally {
      routing.held.delete(held);
    }
  }

  /** Every runtime event of a Pickle, before the supervisor applies it. Tracks where the turn is and when a deadline is due. */
  noteRuntimeEvent(sessionId: string, event: RuntimeEvent): void {
    const routing = this.sessions.get(sessionId);
    if (event.type === "tool" && event.status === "running") {
      const tracked = routing ?? this.routing(sessionId);
      tracked.replying = false;
      if (tracked.batchStartedAt === undefined) {
        tracked.batchStartedAt = this.now();
        this.armTimer(sessionId, tracked);
      }
      return;
    }
    if (!routing) return;
    if (event.type === "assistant_turn_start") {
      this.endBatch(routing);
      routing.replying = true;
      if (routing.armed.length > 0) this.checkDeadline(sessionId, routing);
      return;
    }
    if (event.type === "status" && (event.status === "completed" || event.status === "failed" || event.status === "cancelled")) this.endBatch(routing);
  }

  /**
   * The user's stop, before it reaches the supervisor: messages not applied yet are cancelled, and a stop-and-deliver under way
   * finishes first, so the stop that follows ends whatever it started and nothing starts a turn after it.
   */
  async beforeStop(sessionId: string): Promise<void> {
    const routing = this.sessions.get(sessionId);
    if (!routing) return;
    for (const held of routing.held) held.stop();
    routing.held.clear();
    await routing.chain;
    routing.armed = [];
    this.endBatch(routing);
  }

  private routing(sessionId: string): SessionRouting {
    let routing = this.sessions.get(sessionId);
    if (!routing) {
      routing = { chain: Promise.resolve(), held: new Set(), armed: [], replying: false };
      this.sessions.set(sessionId, routing);
    }
    return routing;
  }

  /** Never rejects: a failed or late decision is a plain steer. */
  private async decide(sessionId: string, text: string): Promise<Decision> {
    const session = this.port.session(sessionId);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Decision>((resolve) => {
      timer = setTimeout(() => { abort.abort(); resolve("steer"); }, this.decisionTimeoutMs);
      timer.unref?.();
    });
    const startedAt = this.now();
    try {
      const asked = this.source.suggest(text, session ? describePickleActivity(session, startedAt) : "", abort.signal)
        .then((suggestion): Decision => ("route" in suggestion ? suggestion.route : "off"));
      const decision = await Promise.race([asked, late]);
      logAgentd("pickle input route decided", { sessionId, decision, elapsedMs: this.now() - startedAt, timedOut: abort.signal.aborted ? 1 : 0 });
      return decision;
    } catch (error) {
      logAgentd("pickle input route failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
      return "steer";
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private phase(sessionId: string, routing: SessionRouting): PickleTurnPhase {
    if (!this.port.turnTakesQueuedInput(sessionId)) return { kind: "idle" };
    if (routing.batchStartedAt === undefined) return { kind: "responding" };
    return { kind: "tools", batchElapsedMs: this.now() - routing.batchStartedAt };
  }

  private async apply(sessionId: string, routing: SessionRouting, input: QueuedInputResend, decision: Decision): Promise<PickyAgentSession> {
    const phase = this.phase(sessionId, routing);
    if (decision === "followUp") return this.port.followUp(sessionId, input.text, input.context, input.visualDslEnabled);
    const action = decision === "off" ? "send" : pickleInputRouteAction(decision, phase, this.deadlineMs);
    if (decision !== "off") logAgentd("pickle input route applied", { sessionId, decision, action, phase: phase.kind, batchElapsedMs: phase.kind === "tools" ? phase.batchElapsedMs : undefined });
    if (action === "interruptNow") return this.interrupt(sessionId, routing, input);
    const session = await this.port.steer(sessionId, input.text, input.context, input.visualDslEnabled);
    if (action === "steerWithDeadline") this.arm(sessionId, routing, session, input.text);
    return session;
  }

  private arm(sessionId: string, routing: SessionRouting, session: PickyAgentSession, text: string): void {
    const itemId = queuedSteerId(session, text, new Set(routing.armed.map((entry) => entry.itemId)));
    // Not in the queue: the model already has it.
    if (!itemId) return;
    routing.armed.push({ itemId });
    // Queued behind a reply that already began: overdue now. Otherwise the batch timer or the next reply decides.
    if (routing.replying) this.checkDeadline(sessionId, routing);
    else this.armTimer(sessionId, routing);
  }

  /**
   * Stops the turn and sends again, in order, the steers that were queued, with `input` last (a message that never reached the
   * queue) or in its place (`overdue`, a queued message past its deadline). The first one sent starts the new turn, which ends
   * with the follow-ups that stayed queued. An `interrupt` message that ends up queued behind an earlier one keeps its deadline.
   */
  private async interrupt(sessionId: string, routing: SessionRouting, input: QueuedInputResend | undefined, overdue?: ArmedInput): Promise<PickyAgentSession> {
    const taken = await this.port.interruptForInput(sessionId, overdue?.itemId);
    if (!taken) {
      // Nothing was stopped: the model took the overdue message a moment ago, or the queue cannot be edited right now.
      return input ? this.port.steer(sessionId, input.text, input.context, input.visualDslEnabled) : this.mustSession(sessionId);
    }
    const deadlineIds = new Set([...routing.armed.map((entry) => entry.itemId), ...(overdue ? [overdue.itemId] : [])]);
    routing.armed = [];
    this.endBatch(routing);
    try {
      return await this.resend(sessionId, routing, taken, input, deadlineIds, overdue !== undefined);
    } finally {
      this.port.interruptSettled(sessionId);
    }
  }

  private async resend(sessionId: string, routing: SessionRouting, taken: QueuedInputResend[], input: QueuedInputResend | undefined, deadlineIds: ReadonlySet<string>, overdue: boolean): Promise<PickyAgentSession> {
    let session = this.mustSession(sessionId);
    for (const steer of taken) {
      try {
        session = await this.port.steer(sessionId, steer.text, steer.context, steer.visualDslEnabled);
        if (steer.id && deadlineIds.has(steer.id)) this.arm(sessionId, routing, session, steer.text);
      } catch (error) {
        logAgentd("pickle input route resend failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (input) {
      session = await this.port.steer(sessionId, input.text, input.context, input.visualDslEnabled);
      this.arm(sessionId, routing, session, input.text);
    }
    logAgentd("pickle input route interrupted", { sessionId, resentSteers: taken.length, overdue: overdue ? 1 : 0 });
    return session;
  }

  /** Runs after whatever is being applied. Stops the turn for the first queued message that is past its deadline. */
  private checkDeadline(sessionId: string, routing: SessionRouting): void {
    routing.chain = routing.chain.then(async () => {
      const queued = new Set((this.port.session(sessionId)?.queuedSteers ?? []).map((item) => item.id));
      routing.armed = routing.armed.filter((entry) => queued.has(entry.itemId));
      const overdue = routing.armed[0];
      if (!overdue) return;
      const phase = this.phase(sessionId, routing);
      // No turn, or one that is still starting and takes a queued steer by itself before its first reply.
      if (phase.kind === "idle" || (phase.kind === "responding" && !routing.replying)) return;
      if (phase.kind === "tools" && phase.batchElapsedMs < this.deadlineMs) {
        this.armTimer(sessionId, routing);
        return;
      }
      routing.armed = routing.armed.slice(1);
      await this.interrupt(sessionId, routing, undefined, overdue);
    }).catch((error: unknown) => {
      logAgentd("pickle input route deadline failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
    });
  }

  private armTimer(sessionId: string, routing: SessionRouting): void {
    if (routing.armed.length === 0 || routing.batchStartedAt === undefined) return;
    if (routing.timer) clearTimeout(routing.timer);
    const wait = Math.max(0, routing.batchStartedAt + this.deadlineMs - this.now());
    routing.timer = setTimeout(() => {
      routing.timer = undefined;
      this.checkDeadline(sessionId, routing);
    }, wait);
    routing.timer.unref?.();
  }

  private endBatch(routing: SessionRouting): void {
    routing.replying = false;
    routing.batchStartedAt = undefined;
    if (routing.timer) clearTimeout(routing.timer);
    routing.timer = undefined;
  }

  private mustSession(sessionId: string): PickyAgentSession {
    const session = this.port.session(sessionId);
    if (!session) throw new Error(`Unknown session: ${sessionId}`);
    return session;
  }
}
