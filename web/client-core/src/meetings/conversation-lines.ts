/** The words on a conversation's card (`PickyConversationLive`): the newest 80, the user's unsettled ones last. */
export interface TalkLine {
  readonly id: number;
  readonly speaker: "me" | "them";
  readonly text: string;
  readonly isFinal: boolean;
  readonly turn: number;
}
const MAX_LINES = 80;

export class ConversationLines {
  lines: readonly TalkLine[] = [];
  private nextId = 0;

  /** The user's words while the recognizer still works on them. */
  showHearing(text: string, turn: number): void {
    const words = text.trim();
    if (words === "") return this.clearHearing();
    const last = this.unsettled();
    if (last) this.replaceLast({ ...last, text: words });
    else this.add({ speaker: "me", text: words, isFinal: false, turn });
  }

  /** Nothing was understood. */
  clearHearing(): void {
    if (this.unsettled()) this.lines = this.lines.slice(0, -1);
  }

  /** Spoken words settle the line that shows them; a typed line goes above it. */
  showUtterance(text: string, turn: number, isTyped: boolean): void {
    const last = this.unsettled();
    if (last && !isTyped) this.replaceLast({ ...last, text, isFinal: true, turn });
    else this.add({ speaker: "me", text, isFinal: true, turn });
  }

  /** Sentences of one reply read as one line. */
  showSpoken(text: string, turn: number): void {
    const last = this.lines.at(-1);
    if (last?.speaker === "them" && last.turn === turn) this.replaceLast({ ...last, text: `${last.text} ${text}` });
    else this.add({ speaker: "them", text, isFinal: true, turn });
  }

  private unsettled(): TalkLine | undefined {
    const last = this.lines.at(-1);
    return last?.speaker === "me" && !last.isFinal ? last : undefined;
  }

  private replaceLast(line: TalkLine): void {
    this.lines = [...this.lines.slice(0, -1), line];
  }

  private add(line: Omit<TalkLine, "id">): void {
    const last = this.unsettled();
    const added = { ...line, id: this.nextId++ };
    this.lines = (last ? [...this.lines.slice(0, -1), added, last] : [...this.lines, added]).slice(-MAX_LINES);
  }
}
