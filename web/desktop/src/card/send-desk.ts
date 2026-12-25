/**
 * The sends of one Pickle, for as long as the page lives: a card closes and opens again while one is on its way
 * (Picky/Sessions/PickySessionComposerDraftController.swift). One send at a time; what waits for the reply under way shows in the list
 * above the composer at once; a refusal gives the words back to whichever card is open, or to the draft.
 */
import { computed, signal, type ReadonlySignal, type Signal } from "@preact/signals";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import type { SessionStatus } from "@src/protocol";
import { ACCEPTED_LINGER_MS, pendingSend, reconcilePendingSends, settlePendingSends, type PendingSend, type PendingTarget } from "@ui/room/policy/pending-send";
import type { DraftState } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";
import { memoryOf } from "./memory";
import { rejoinedDraft, rejoinedFiles } from "./send-failure";

/** What left the composer. */
export interface Sent {
  text: string;
  attachments: readonly string[];
  replyTo: PickyReplyReference | null;
}

/** Why it came back: one line under the composer, or a folder that has to be chosen first. */
export interface Refusal {
  text?: string;
  isFolderMissing: boolean;
}

export interface OpenCard {
  /** Puts it back ahead of what was typed since. False while it has no composer yet. */
  giveBack(sent: Sent): boolean;
}

export class SendDesk {
  readonly isSending: ReadonlySignal<boolean>;
  /** From the click on, before client-core knows of it. */
  private readonly isOwnUnderWay = signal(false);
  /** Of a send whose card was closed meanwhile; the card that opens next says it. */
  readonly refusal: Signal<Refusal | undefined> = signal(undefined);
  /** Follow-ups the daemon does not list yet. */
  readonly waiting: ReadonlySignal<readonly PendingSend[]>;
  private readonly held = signal<readonly PendingSend[]>([]);
  private readonly tick = signal(0);
  private readonly target = signal<PendingTarget>({});
  private card?: OpenCard;
  private count = 0;

  constructor(private readonly source: PageSource, private readonly sessionId: string) {
    const { sending } = memoryOf(source, sessionId);
    this.isSending = computed(() => this.isOwnUnderWay.value || sending.value);
    this.waiting = computed(() => {
      void this.tick.value;
      return reconcilePendingSends(this.held.value, this.target.value, Date.now()).visible;
    });
  }

  opened(card: OpenCard): () => void {
    this.card = card;
    return () => {
      if (this.card !== card) return;
      this.card = undefined;
      // Said once, not in the next card again.
      this.refusal.value = undefined;
    };
  }

  /** What the conversation and the queue have now. */
  follow(target: PendingTarget): void {
    this.target.value = target;
    this.held.value = settlePendingSends(this.held.peek(), target, Date.now());
  }

  /** Runs one send. Undefined while another one is on its way. */
  run<T extends { ok: boolean }>(send: () => Promise<T>, follows?: string): Promise<T> | undefined {
    if (this.isSending.peek()) return undefined;
    this.isOwnUnderWay.value = true;
    this.refusal.value = undefined;
    const placed = follows === undefined ? undefined : this.place(follows);
    const end = (isTaken: boolean): void => {
      this.isOwnUnderWay.value = false;
      if (placed !== undefined) this.settle(placed, isTaken);
    };
    return send().then((outcome) => { end(outcome.ok); return outcome; }, (error: unknown) => { end(false); throw error; });
  }

  /** For a send whose own card is gone. */
  async giveBack(sent: Sent, refusal: Refusal): Promise<void> {
    this.refusal.value = refusal;
    if (this.card?.giveBack(sent)) return;
    // Another window may write in between: its revision then counts.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const draft = await this.draft();
      const outcome = await this.source.command("draft.set", {
        draftId: this.sessionId, editorRevision: draft.editorRevision, text: rejoinedDraft(draft.text, sent.text),
        attachments: rejoinedFiles(draft.attachments, sent.attachments), replyTo: draft.replyTo ?? sent.replyTo,
      });
      if (outcome.ok || outcome.error.code !== "staleDraft") return;
    }
  }

  private draft(): Promise<DraftState> {
    return new Promise((resolve) => {
      let stop: (() => void) | undefined;
      let isDone = false;
      stop = this.source.subscribe(`draft/${this.sessionId}`, (draft) => { if (!isDone) { isDone = true; resolve(draft); stop?.(); } });
      if (isDone) stop();
    });
  }

  private place(text: string): string {
    const id = `sending-${(this.count += 1)}`;
    this.held.value = [...this.held.peek(), pendingSend(id, text, [], this.target.peek())];
    return id;
  }

  private settle(id: string, isTaken: boolean): void {
    const held = this.held.peek();
    if (!isTaken) { this.held.value = held.filter((sent) => sent.id !== id); return; }
    this.held.value = held.map((sent) => (sent.id === id ? { ...sent, acceptedAt: Date.now() } : sent));
    setTimeout(() => { this.tick.value += 1; }, ACCEPTED_LINGER_MS + 50);
  }
}

const desks = new WeakMap<PageSource, Map<string, SendDesk>>();
export function sendDesk(source: PageSource, sessionId: string): SendDesk {
  const known = desks.get(source) ?? new Map<string, SendDesk>();
  desks.set(source, known);
  const desk = known.get(sessionId) ?? new SendDesk(source, sessionId);
  known.set(sessionId, desk);
  return desk;
}

/** `PickyComposerOptimisticMessage.Placement.forSend`. A new Pickle waits without a message and runs the first one at once. */
export function waitsForReply(kind: "steer" | "followUp", status: SessionStatus, hasMessages: boolean): boolean {
  return kind === "followUp" && (status === "running" || status === "queued" || (status === "waiting_for_input" && hasMessages));
}
