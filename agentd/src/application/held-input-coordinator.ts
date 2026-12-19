import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { heldInputResend, queuedInputsToHold, type HeldInputResend, type HeldQueuedInput } from "../domain/held-inputs.js";
import type { PendingQueueDelivery } from "../domain/queue-policy.js";
import { SessionQueueCommandError } from "../domain/session-queue-commands.js";
import { logAgentd } from "../local-log.js";
import type { PickyAgentSession, PickyContextPacket, PickyHeldInput } from "../protocol.js";

export interface HeldInputDeps {
  session(sessionId: string): PickyAgentSession;
  patch(sessionId: string, patch: { heldInputs: PickyHeldInput[] }): Promise<unknown>;
  /** Delivers like a composer send, so a stopped Pickle starts a new turn on it. */
  steer(sessionId: string, text: string, context: PickyContextPacket | undefined, visualDslEnabled: boolean): Promise<unknown>;
  fileExists?(path: string): Promise<boolean>;
  now?(): Date;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function heldInputGone(itemId: string): SessionQueueCommandError {
  return new SessionQueueCommandError("queueItemNotFound", `Held message is no longer waiting: ${itemId}`);
}

/**
 * Inputs a stop set aside because they carried screen images (`PickyAgentSession.heldInputs`). The stop used to discard the
 * queue and the app kept only the words, so an image the user attached was lost without a word. Here each one waits, in queue
 * order with its own images, until the user sends, edits, or deletes it through the per-item queue commands. Sending goes
 * through the ordinary steer with what the sender gave, so its images reach the model exactly once, or not at all with a
 * reason when they are gone.
 */
export class HeldInputCoordinator {
  private readonly resends = new Map<string, Map<string, HeldInputResend>>();
  /**
   * Each session's list changes one at a time, each reading the list it changes inside its turn. Without this, a change that
   * awaits (a file check, the session save) wrote back a list read before it, so a second send of the same input still found
   * it, and an edit or a hold made meanwhile was lost. A steer never runs inside a turn: it can wait for a stop that holds.
   */
  private readonly turns = new Map<string, Promise<void>>();

  constructor(private readonly deps: HeldInputDeps) {}

  /**
   * What a stop sets aside, read without awaiting so the caller can clear the runtime queue in the same tick: a steer the
   * model takes after this read would otherwise be both delivered and held. `undefined` when nothing has to be held.
   */
  prepareHold(sessionId: string, pendingDeliveries: readonly PendingQueueDelivery[]): HeldQueuedInput[] | undefined {
    const session = this.deps.session(sessionId);
    const heldAt = (this.deps.now?.() ?? new Date()).toISOString();
    return queuedInputsToHold({ steering: session.queuedSteers ?? [], followUp: session.queuedFollowUps ?? [] }, pendingDeliveries, heldAt, randomUUID);
  }

  /** Adds what `prepareHold` read, after the runtime queue it came from was cleared. */
  async hold(sessionId: string, toHold: readonly HeldQueuedInput[]): Promise<void> {
    const resends = this.resends.get(sessionId) ?? new Map<string, HeldInputResend>();
    for (const entry of toHold) if (entry.resend) resends.set(entry.held.id, entry.resend);
    this.resends.set(sessionId, resends);
    await this.inTurn(sessionId, async () => {
      await this.deps.patch(sessionId, { heldInputs: [...(this.deps.session(sessionId).heldInputs ?? []), ...toHold.map((entry) => entry.held)] });
    });
    logAgentd("queued inputs held", { sessionId, count: toHold.length, images: toHold.reduce((sum, entry) => sum + (entry.held.attachedImagesCount ?? 0), 0) });
  }

  has(sessionId: string, itemId: string): boolean {
    return (this.deps.session(sessionId).heldInputs ?? []).some((held) => held.id === itemId);
  }

  async remove(sessionId: string, itemId: string): Promise<void> {
    await this.inTurn(sessionId, async () => {
      const { list, index } = this.locate(sessionId, itemId);
      await this.deps.patch(sessionId, { heldInputs: list.filter((_, position) => position !== index) });
    });
    this.resends.get(sessionId)?.delete(itemId);
  }

  /** Changes the words only; the images it carries stay with it. */
  async edit(sessionId: string, itemId: string, text: string): Promise<void> {
    await this.inTurn(sessionId, async () => {
      const { list, index } = this.locate(sessionId, itemId);
      await this.deps.patch(sessionId, { heldInputs: list.map((held, position) => (position === index ? { ...held, text } : held)) });
    });
  }

  /**
   * Sends one held input now. It leaves the list, in its session's turn, before the steer, so a second send finds it gone, and
   * comes back to its place when the steer is refused. One whose images are gone is not sent: its words alone would not be
   * what the user sent.
   */
  async send(sessionId: string, itemId: string): Promise<void> {
    const { held, index, resend } = await this.inTurn(sessionId, async () => {
      const { list, index } = this.locate(sessionId, itemId);
      const held = list[index]!;
      const resend = heldInputResend(held, this.resends.get(sessionId)?.get(itemId));
      await this.assertImagesAvailable(sessionId, held, resend);
      await this.deps.patch(sessionId, { heldInputs: list.filter((_, position) => position !== index) });
      return { held, index, resend };
    });
    try {
      await this.deps.steer(sessionId, held.text, resend.context, resend.visualDslEnabled);
    } catch (error) {
      await this.inTurn(sessionId, async () => {
        const restored = [...(this.deps.session(sessionId).heldInputs ?? [])];
        restored.splice(Math.min(index, restored.length), 0, held);
        await this.deps.patch(sessionId, { heldInputs: restored });
      });
      throw error;
    }
    this.resends.get(sessionId)?.delete(itemId);
    logAgentd("held input sent", { sessionId, textChars: held.text.length, images: resend.context?.screenshots.length ?? 0 });
  }

  private inTurn<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.turns.get(sessionId) ?? Promise.resolve()).then(work);
    const tail = run.then(() => undefined, () => undefined);
    this.turns.set(sessionId, tail);
    void tail.then(() => { if (this.turns.get(sessionId) === tail) this.turns.delete(sessionId); });
    return run;
  }

  forget(sessionId: string): void {
    this.resends.delete(sessionId);
  }

  private locate(sessionId: string, itemId: string): { list: PickyHeldInput[]; index: number } {
    const list = this.deps.session(sessionId).heldInputs ?? [];
    const index = list.findIndex((held) => held.id === itemId);
    if (index < 0) throw heldInputGone(itemId);
    return { list, index };
  }

  private async assertImagesAvailable(sessionId: string, held: PickyHeldInput, resend: HeldInputResend): Promise<void> {
    if (!held.attachedImagesCount) return;
    const paths = resend.context?.screenshots.map((shot) => shot.path) ?? [];
    const fileExists = this.deps.fileExists ?? exists;
    const found = (await Promise.all(paths.map((path) => fileExists(path)))).filter(Boolean).length;
    if (paths.length > 0 && found === paths.length) return;
    logAgentd("held input images missing", { sessionId, expected: held.attachedImagesCount, found });
    throw new SessionQueueCommandError("heldInputImagesMissing", "The screen images of this held message are gone, so it was not sent. Delete it and send it again.");
  }
}
