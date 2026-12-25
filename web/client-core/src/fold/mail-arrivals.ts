/**
 * The dock's row for new mail (`PickyInboxArrivalNoticePresenter`): it stays for a moment, longer while the pointer is over it on any
 * display, and says the newest item with the number of the others. The row is the same on every display, so its time is kept here.
 */
import type { InboxItemSummary } from "../page/protocol";

const MAX_ARRIVALS = 20;
export const ARRIVAL_SHOWN_MS = 8_000;

export class MailArrivals {
  private items: InboxItemSummary[] = [];
  /** Every arrival counts, also one of an item that came before. */
  others = 0;
  /** The displays whose row the pointer is over. */
  private readonly hovered = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly onChanged: () => void, private readonly shownMs = ARRIVAL_SHOWN_MS) {}

  /** The newest one last. */
  get list(): InboxItemSummary[] {
    return this.items;
  }

  add(item: InboxItemSummary): void {
    this.others = this.items.length === 0 ? 0 : this.others + 1;
    this.items = [...this.items.filter(({ id }) => id !== item.id), item].slice(-MAX_ARRIVALS);
    this.count();
    this.onChanged();
  }

  hover(display: string, isOver: boolean): void {
    if (this.items.length === 0) return;
    if (isOver) this.hovered.add(display);
    else this.hovered.delete(display);
    this.count();
  }

  /** The row goes, with all that it counted: the inbox has them. */
  clear(): void {
    this.stop();
    this.hovered.clear();
    if (this.items.length === 0) return;
    this.items = [];
    this.others = 0;
    this.onChanged();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private count(): void {
    this.stop();
    if (this.hovered.size === 0) this.timer = setTimeout(() => this.clear(), this.shownMs);
  }
}
