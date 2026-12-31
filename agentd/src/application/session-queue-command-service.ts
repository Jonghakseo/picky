import type { PickyAgentSession, PickyContextPacket, PickyHeldInput, PickyScheduledMessage } from "../protocol.js";
import { buildFollowUpPrompt } from "../prompt-builder.js";
import { queuedSteersToResend, type MaterializedQueueDeliveryIdentity, type PendingQueueDelivery, type QueuedInputResend } from "../domain/queue-policy.js";
import { logAgentd } from "../local-log.js";
import type { RuntimeExtensionToolResult, RuntimeSessionHandle } from "../runtime/types.js";
import { delayedActionDurationArgument } from "../domain/delayed-action-store.js";
import {
  delayedActionCancelOutcome,
  findScheduledMessage,
  locateRuntimeQueueItem,
  remainingDelayMs,
  SessionQueueCommandError,
  type QueueItemLocation,
  type SelfQueueMutation,
} from "../domain/session-queue-commands.js";
import { HeldInputCoordinator } from "./held-input-coordinator.js";
import type { ScheduledMessageProjector } from "./scheduled-message-projector.js";

/** Registered by `@ryan_nookpi/pi-extension-delayed-action`. */
const DELAYED_ACTION_TOOL = "delay";
const DELAYED_ACTION_CANCEL_COMMAND = "delay-cancel";

/**
 * The extension persists its schedule on a serialized write chain, so the store file lands a
 * moment after its tool or command returns. Picky re-reads until the file agrees rather than
 * publishing a snapshot that still shows the previous schedule.
 */
const STORE_SETTLE_TIMEOUT_MS = 1_000;
const STORE_SETTLE_POLL_MS = 25;

/** An input hook can keep a message on its way to the agent for long; a queue edit does not wait for it longer than this. */
const HANDOFF_WAIT_MS = 5_000;

export interface SessionQueueCommandDeps {
  session(sessionId: string): PickyAgentSession;
  handle(sessionId: string, action: string): Promise<RuntimeSessionHandle>;
  /** Pending deliveries for this session, mutated in place to keep delivery bookkeeping aligned. */
  pendingDeliveries(sessionId: string): PendingQueueDelivery[] | undefined;
  /** Deliveries already journaled as user bubbles while still sitting in the runtime queue snapshot. */
  materializedDeliveries(sessionId: string): MaterializedQueueDeliveryIdentity[] | undefined;
  dropPendingDelivery(sessionId: string, itemId: string): void;
  /** Announces a per-item edit so the queue update it causes is not read as a delivery. */
  beginSelfMutation(sessionId: string, mutation: SelfQueueMutation): void;
  endSelfMutation(sessionId: string): void;
  waitForQueuedStateToSettle(sessionId: string): Promise<void>;
  applyQueueUpdate(sessionId: string, steering: readonly string[], followUp: readonly string[]): Promise<void>;
  /** The runtime attached right now, without starting or resuming one. */
  liveHandle(sessionId: string): RuntimeSessionHandle | undefined;
  /** Resolves once every runtime event received so far is applied. */
  drainRuntimeEvents(sessionId: string): Promise<void>;
  scheduledMessages: ScheduledMessageProjector;
  /** Delivers text through the session's ordinary input path, exactly like a composer send. */
  send(sessionId: string, text: string): Promise<unknown>;
  /** Discards both runtime queues and their delivery records, as the user's Clear does. Empties the runtime queue before its first await. */
  clearQueue(sessionId: string): Promise<void>;
  patchHeldInputs(sessionId: string, heldInputs: PickyHeldInput[]): Promise<unknown>;
  /** A steer that refuses when no runtime can take it, where a plain steer to a stopped Pickle is dropped. */
  steerHeldInput(sessionId: string, text: string, context: PickyContextPacket | undefined, visualDslEnabled: boolean): Promise<unknown>;
}

function queueItemGone(itemId: string): SessionQueueCommandError {
  return new SessionQueueCommandError("queueItemNotFound", `Queued message is no longer pending: ${itemId}`);
}

/** False when `work` did not settle in time. */
async function settlesWithin(work: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); })]);
  } finally {
    clearTimeout(timer);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Per-item edits on a session's queued input, and the timed messages the delayed-action
 * extension holds for it.
 *
 * Queue edits apply to the runtime first: only after Pi confirms the entry is gone does the
 * matching pending delivery change, which is what keeps a removed message from later
 * materializing as a user bubble and a promoted one from materializing twice.
 */
export class SessionQueueCommandService {
  /** Queued inputs a stop set aside for the user. The per-item commands below address them too, so every client's queue row works on them. */
  readonly held: HeldInputCoordinator;

  constructor(private readonly deps: SessionQueueCommandDeps) {
    this.held = new HeldInputCoordinator({
      session: (sessionId) => deps.session(sessionId),
      patch: (sessionId, patch) => deps.patchHeldInputs(sessionId, patch.heldInputs),
      steer: (sessionId, text, context, visualDslEnabled) => deps.steerHeldInput(sessionId, text, context, visualDslEnabled),
    });
  }

  /**
   * A stop's discard of the runtime queue (Pi's full abort clears it too). Every queued input is set aside first, in order and
   * with its images, for the user to send, edit, or delete (`HeldInputCoordinator`). What to hold is read and the runtime queue
   * cleared in one tick, so the model cannot take a steer in between and have it both delivered and held.
   */
  async discardQueueForStop(sessionId: string): Promise<void> {
    await this.deps.drainRuntimeEvents(sessionId);
    await this.deps.waitForQueuedStateToSettle(sessionId);
    const toHold = this.held.prepareHold(sessionId, this.deps.pendingDeliveries(sessionId) ?? []);
    await this.deps.clearQueue(sessionId);
    if (toHold) await this.held.hold(sessionId, toHold);
  }

  async removeQueuedInput(sessionId: string, itemId: string): Promise<void> {
    if (this.held.has(sessionId, itemId)) return this.held.remove(sessionId, itemId);
    await this.editRuntimeQueue(sessionId, "remove queued input", { action: "remove", itemId }, (handle, location) => {
      if (!handle.removeQueuedMessage?.(location.kind, location.index)) throw queueItemGone(itemId);
      this.deps.dropPendingDelivery(sessionId, itemId);
    });
    this.completeIfNothingWaits(sessionId);
  }

  /** The message a turn was stopped for was sent or failed (`releaseYieldingFollowUps`). */
  releaseYieldingFollowUps(sessionId: string): void {
    this.deps.liveHandle(sessionId)?.releaseYieldingFollowUps?.();
  }

  /** After the user removed queued input: a session kept running only for it has no turn that would end that. */
  completeIfNothingWaits(sessionId: string): void {
    if (this.deps.session(sessionId).status === "running" && !this.deps.pendingDeliveries(sessionId)?.length) this.deps.liveHandle(sessionId)?.completeIfNothingLeft?.();
  }

  /** A model turn is running and takes queued input: not compacting, and no question waiting for the user. */
  turnTakesQueuedInput(sessionId: string): boolean {
    const handle = this.deps.liveHandle(sessionId);
    if (!handle?.isStreaming || handle.isCompacting) return false;
    const session = this.deps.session(sessionId);
    return session.archived !== true && !session.pendingExtensionUiRequest;
  }

  /**
   * Takes every queued steer back out of the runtime queue and hands them over, in queue order, with what their senders gave,
   * so a caller that stops the turn for a newer message can send them again first (auto delivery): a stopped turn would
   * otherwise still take one, and the rest would be read after the newer message. They are read and removed without an await
   * in between, so a steer is handed back exactly when the model was not given it. Follow-ups are left alone: a stopped turn
   * does not take them. `undefined`: nothing was taken, because the model already took `requireItemId`, or the queue cannot
   * be edited now.
   */
  async takeQueuedSteers(sessionId: string, requireItemId?: string): Promise<QueuedInputResend[] | undefined> {
    const handle = this.deps.liveHandle(sessionId);
    if (!handle?.removeQueuedMessage || handle.isCompacting) return undefined;
    // The model takes a steer a few ticks before Pi's queue lists agree again, and an edit in between is refused. Try again then.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await this.deps.drainRuntimeEvents(sessionId);
      await this.deps.waitForQueuedStateToSettle(sessionId);
      const steering = handle.getSteeringMessages();
      const taken = queuedSteersToResend(steering, this.deps.pendingDeliveries(sessionId) ?? [], this.deps.materializedDeliveries(sessionId) ?? []);
      if (requireItemId && !taken.some((entry) => entry.id === requireItemId)) return undefined;
      // One of them is on its way to the model; what became of it decides whether it is handed back.
      const handoff = steering.map((_, index) => handle.queuedMessageHandoff?.("steering", index)).find((pending) => pending !== undefined);
      if (handoff) {
        if (!(await settlesWithin(handoff, HANDOFF_WAIT_MS))) return undefined;
        continue;
      }
      try {
        for (let index = steering.length - 1; index >= 0; index -= 1) handle.removeQueuedMessage("steering", index);
      } catch (error) {
        logAgentd("queued steers could not be taken", { sessionId, attempt, error: errorText(error) });
        await new Promise((resolve) => setImmediate(resolve));
        continue;
      }
      // Their delivery records go in the same tick, so the queue update the removal causes is not read as the model taking them.
      for (const entry of taken) if (entry.id) this.deps.dropPendingDelivery(sessionId, entry.id);
      await this.deps.applyQueueUpdate(sessionId, handle.getSteeringMessages(), handle.getFollowUpMessages());
      return taken;
    }
    return undefined;
  }

  /**
   * Rewrites one queued follow-up in place. Rewriting the pending delivery too keeps the queue
   * item's id (so the HUD row does not flicker as delete-then-add) and makes the user bubble Pi
   * eventually journals show the edited text. Screenshots attached to the original submission
   * are dropped: the edit affordance is text-only. A reply keeps its excerpt, so the model still
   * reads `## Replying to` with the edited words.
   */
  async editQueuedFollowUp(sessionId: string, itemId: string, text: string): Promise<void> {
    if (this.held.has(sessionId, itemId)) return this.held.edit(sessionId, itemId, text);
    await this.editRuntimeQueue(sessionId, "edit queued follow-up", { action: "rewrite", itemId, text }, (handle, location) => {
      if (location.kind !== "followUp") throw queueItemGone(itemId);
      const pending = this.pending(sessionId, itemId);
      const queueText = editedFollowUpQueueText(text, pending);
      if (!handle.replaceQueuedFollowUpText?.(location.index, queueText)) throw queueItemGone(itemId);
      if (pending) {
        pending.text = text;
        if (queueText === text) delete pending.queueText;
        else pending.queueText = queueText;
        delete pending.attachedImagesCount;
      }
    });
  }

  /** Promotes one queued follow-up into the steering queue so the agent takes it at the next tool boundary. */
  async sendQueuedFollowUpNow(sessionId: string, itemId: string): Promise<void> {
    if (this.held.has(sessionId, itemId)) return this.held.send(sessionId, itemId);
    await this.editRuntimeQueue(sessionId, "send queued follow-up now", { action: "promote", itemId }, (handle, location) => {
      if (location.kind !== "followUp" || !handle.moveFollowUpToSteering?.(location.index)) throw queueItemGone(itemId);
      const pending = this.pending(sessionId, itemId);
      if (pending) pending.kind = "steering";
    });
  }

  async scheduleMessage(sessionId: string, text: string, delayMs: number): Promise<void> {
    const handle = await this.delayedActionHandle(sessionId, "schedule message");
    const before = (this.deps.session(sessionId).scheduledMessages ?? []).length;
    const result = await this.schedule(handle, delayMs, text);
    const scheduledId = typeof result.details?.id === "string" ? result.details.id : undefined;
    await this.settleSchedule(sessionId, (messages) => (scheduledId
      ? messages.some((message) => message.id === scheduledId)
      : messages.length > before));
  }

  async cancelScheduledMessage(sessionId: string, scheduledId: string): Promise<void> {
    const handle = await this.delayedActionHandle(sessionId, "cancel scheduled message");
    await handle.runExtensionCommandSilently!(DELAYED_ACTION_CANCEL_COMMAND, scheduledId);
    await this.settleSchedule(sessionId, (messages) => !findScheduledMessage(messages, scheduledId));
  }

  /**
   * Cancels one task and reports whether the extension actually held it. A task whose timer
   * fired just before the cancel arrived is already delivered, so the caller must not
   * re-schedule or re-send it.
   */
  private async cancelScheduled(sessionId: string, handle: RuntimeSessionHandle, scheduledId: string): Promise<void> {
    const result = await handle.runExtensionCommandSilently!(DELAYED_ACTION_CANCEL_COMMAND, scheduledId);
    if (delayedActionCancelOutcome(result?.notifications ?? []) === "missing") {
      await this.deps.scheduledMessages.refresh(sessionId);
      throw queueItemGone(scheduledId);
    }
    const settled = await this.settleSchedule(sessionId, (messages) => !findScheduledMessage(messages, scheduledId));
    if (findScheduledMessage(settled, scheduledId)) {
      throw new Error(`Cancelling the scheduled message failed, so it was left untouched: ${scheduledId}`);
    }
  }

  /**
   * Rewrites a scheduled message while keeping its due time: the extension has no edit API,
   * so Picky cancels and re-schedules the remaining delay under the same id. A failed
   * re-schedule puts the original message back, so a rejected edit never silently drops it.
   */
  async editScheduledMessage(sessionId: string, scheduledId: string, text: string): Promise<void> {
    const handle = await this.delayedActionHandle(sessionId, "edit scheduled message");
    const existing = await this.requireScheduled(sessionId, scheduledId);
    await this.cancelScheduled(sessionId, handle, scheduledId);
    try {
      await this.schedule(handle, remainingDelayMs(existing.dueAt, Date.now()), text, scheduledId);
    } catch (error) {
      await this.restoreScheduled(sessionId, handle, existing, error);
      throw error;
    }
    await this.settleSchedule(sessionId, (messages) => findScheduledMessage(messages, scheduledId)?.text === text);
  }

  /**
   * Cancels the schedule and delivers the message exactly like a composer send would. The send
   * waits for the cancel to land on disk: a message that already fired, or whose cancel did not
   * take, must not be delivered a second time.
   */
  async sendScheduledMessageNow(sessionId: string, scheduledId: string): Promise<void> {
    const handle = await this.delayedActionHandle(sessionId, "send scheduled message now");
    const existing = await this.requireScheduled(sessionId, scheduledId);
    await this.cancelScheduled(sessionId, handle, scheduledId);
    try {
      await this.deps.send(sessionId, existing.text);
    } catch (error) {
      // The schedule is already gone, so a failed send would drop the message entirely.
      await this.restoreScheduled(sessionId, handle, existing, error);
      throw error;
    }
  }

  /**
   * Puts a cancelled schedule back after the operation that replaced it failed, keeping its id
   * and what was left of its delay. A failed restore is reported with the message text, so a
   * user whose message Picky could not put back can still see and resend it.
   */
  private async restoreScheduled(
    sessionId: string,
    handle: RuntimeSessionHandle,
    original: PickyScheduledMessage,
    cause: unknown,
  ): Promise<void> {
    try {
      await this.schedule(handle, remainingDelayMs(original.dueAt, Date.now()), original.text, original.id);
    } catch {
      throw new Error(`${errorText(cause)} The scheduled message could not be restored either: "${original.text}"`);
    } finally {
      await this.deps.scheduledMessages.refresh(sessionId).catch(() => undefined);
    }
  }

  private pending(sessionId: string, itemId: string): PendingQueueDelivery | undefined {
    return this.deps.pendingDeliveries(sessionId)?.find((entry) => entry.id === itemId);
  }

  /**
   * Finds the item in the runtime queue and edits it there, with no await in between: the agent can take a message at any
   * await, which would leave the position pointing at another one. A message on its way to the agent is waited for, so the
   * edit either applies or reports that the message was sent, or that it still is being sent.
   */
  private async editRuntimeQueue(
    sessionId: string,
    action: string,
    mutation: SelfQueueMutation,
    edit: (handle: RuntimeSessionHandle, location: QueueItemLocation) => void,
  ): Promise<void> {
    const handle = await this.deps.handle(sessionId, action);
    if (!handle.removeQueuedMessage || !handle.replaceQueuedFollowUpText || !handle.moveFollowUpToSteering) {
      throw new Error("Runtime does not support per-item queue edits");
    }
    const deadline = Date.now() + HANDOFF_WAIT_MS;
    for (;;) {
      await this.deps.waitForQueuedStateToSettle(sessionId);
      const location = this.locate(sessionId, mutation.itemId, handle);
      const handoff = handle.queuedMessageHandoff?.(location.kind, location.index);
      if (!handoff) {
        return this.asSelfMutation(sessionId, mutation, async () => {
          edit(handle, location);
          await this.republishQueue(sessionId, handle);
        });
      }
      if (!(await settlesWithin(handoff, Math.max(0, deadline - Date.now())))) {
        throw new SessionQueueCommandError("queueItemBeingSent", `Queued message is being sent: ${mutation.itemId}`);
      }
      await this.deps.drainRuntimeEvents(sessionId);
    }
  }

  /**
   * Runs a queue edit with the mutation announced to the supervisor. It has to be announced
   * before the runtime call, because Pi publishes its queue update synchronously from inside
   * that call, and withdrawn once the republished queue has settled.
   */
  private async asSelfMutation(sessionId: string, mutation: SelfQueueMutation, edit: () => Promise<void>): Promise<void> {
    this.deps.beginSelfMutation(sessionId, mutation);
    try {
      await edit();
    } finally {
      this.deps.endSelfMutation(sessionId);
    }
  }

  /**
   * Re-reads the extension's store before mutating it. The projected row the user clicked can
   * be one refresh behind a message that already fired or was cancelled elsewhere.
   */
  private async requireScheduled(sessionId: string, scheduledId: string): Promise<PickyScheduledMessage> {
    const existing = findScheduledMessage(await this.deps.scheduledMessages.refresh(sessionId), scheduledId);
    if (!existing) throw queueItemGone(scheduledId);
    return existing;
  }

  /** Re-reads the store until it reflects the mutation, or until the settle window elapses. */
  private async settleSchedule(
    sessionId: string,
    settled: (messages: readonly PickyScheduledMessage[]) => boolean,
  ): Promise<PickyScheduledMessage[]> {
    const deadline = Date.now() + STORE_SETTLE_TIMEOUT_MS;
    let messages = await this.deps.scheduledMessages.refresh(sessionId);
    while (!settled(messages) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, STORE_SETTLE_POLL_MS));
      messages = await this.deps.scheduledMessages.refresh(sessionId);
    }
    return messages;
  }

  private async republishQueue(sessionId: string, handle: RuntimeSessionHandle): Promise<void> {
    await this.deps.applyQueueUpdate(sessionId, handle.getSteeringMessages(), handle.getFollowUpMessages());
  }

  private locate(sessionId: string, itemId: string, handle: RuntimeSessionHandle): QueueItemLocation {
    const session = this.deps.session(sessionId);
    const location = locateRuntimeQueueItem(
      { steering: session.queuedSteers ?? [], followUp: session.queuedFollowUps ?? [] },
      { steering: handle.getSteeringMessages(), followUp: handle.getFollowUpMessages() },
      itemId,
      {
        pending: this.deps.pendingDeliveries(sessionId) ?? [],
        materialized: this.deps.materializedDeliveries(sessionId) ?? [],
      },
    );
    if (!location) throw queueItemGone(itemId);
    return location;
  }

  private async delayedActionHandle(sessionId: string, action: string): Promise<RuntimeSessionHandle> {
    const handle = await this.deps.handle(sessionId, action);
    const available = handle.hasExtensionTool?.(DELAYED_ACTION_TOOL) === true
      && handle.hasExtensionCommand?.(DELAYED_ACTION_CANCEL_COMMAND) === true
      && Boolean(handle.runExtensionToolSilently)
      && Boolean(handle.runExtensionCommandSilently);
    if (!available) {
      throw new SessionQueueCommandError("delayedActionUnavailable", "The delayed action plugin is not installed for this session");
    }
    await this.deps.scheduledMessages.track(sessionId, handle.getPiSessionId?.());
    return handle;
  }

  /**
   * Uses the extension's tool rather than its `/delay` command: the command parses the duration
   * out of free text, so a message that starts with something like "5m" would be swallowed as
   * part of the delay.
   */
  private async schedule(handle: RuntimeSessionHandle, delayMs: number, text: string, id?: string): Promise<RuntimeExtensionToolResult> {
    const result = await handle.runExtensionToolSilently!(DELAYED_ACTION_TOOL, {
      delay: delayedActionDurationArgument(delayMs),
      prompt: text,
      ...(id ? { id } : {}),
    });
    if (result.isError) throw new Error(result.text || "Scheduling the message failed");
    return result;
  }
}

/** What an edited follow-up puts in the runtime queue: the plain words, or for a reply the follow-up envelope with its excerpt. */
function editedFollowUpQueueText(text: string, pending: PendingQueueDelivery | undefined): string {
  const replyTo = pending?.replyTo;
  const context = pending?.resend?.context;
  if (!replyTo || !context) return text;
  return buildFollowUpPrompt(text, { id: context.id, source: context.source, capturedAt: context.capturedAt, replyTo, screenshots: [], inkMarks: [], warnings: context.warnings }).text;
}
