import type { PickySessionMessage } from "@src/protocol";

interface Offer {
  removedMessageCount: number;
  /** What the rewind put into the input box. */
  inserted?: string;
  removedIds: ReadonlySet<string>;
  tail: string | undefined;
}

/**
 * The offer to undo a rewind (`Picky/Sessions/PickyRewindUndoController.swift`). It ends as soon as the conversation has a new
 * last message, whoever sent it, because the daemon refuses the undo from then on. What the rewind removed does not count: its
 * removal may arrive later, and an undo brings it back before it is confirmed. Neither does thinking, which a stopped turn drops
 * late.
 */
export class RewindUndo {
  private readonly offers = new Map<string, Offer>();

  get(sessionId: string): { removedMessageCount: number } | undefined {
    const offer = this.offers.get(sessionId);
    return offer && { removedMessageCount: offer.removedMessageCount };
  }

  inserted(sessionId: string): string | undefined {
    return this.offers.get(sessionId)?.inserted;
  }

  offer(sessionId: string, rewound: { removedMessageCount: number; removedIds: readonly string[]; inserted?: string }, messages: readonly PickySessionMessage[]): void {
    const removedIds = new Set(rewound.removedIds);
    this.offers.set(sessionId, { ...rewound, removedIds, tail: tailOf(messages, removedIds) });
  }

  conversationChanged(sessionId: string, messages: readonly PickySessionMessage[]): void {
    const offer = this.offers.get(sessionId);
    if (offer && tailOf(messages, offer.removedIds) !== offer.tail) this.offers.delete(sessionId);
  }

  end(sessionId: string): void {
    this.offers.delete(sessionId);
  }
}

function tailOf(messages: readonly PickySessionMessage[], removed: ReadonlySet<string>): string | undefined {
  return messages.filter(({ id, kind }) => kind !== "agent_thinking" && !removed.has(id)).at(-1)?.id;
}
