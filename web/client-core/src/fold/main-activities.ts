/**
 * What the main agent is doing, for the card beside the pointer (`PickyMainAgentActivityStore`, `PickyMainActivityStack`). When the turn
 * ends the card stays a moment beside the reply and then fades; a stop, a new conversation or a lost connection takes it away at once.
 */
import type { PickyMainActivity } from "@src/protocol";
import type { MainActivityCard } from "../page/protocol-main-agent";

const LINGER_MS = 2_000;
/** The page draws the fade; the lines leave when it is over. */
const FADE_MS = 250;

/** The last tool and the one before it; a thought replaces them. */
export function stackActivity(next: PickyMainActivity, current: readonly PickyMainActivity[]): PickyMainActivity[] {
  if (next.kind !== "tool") return [next];
  const known = next.toolCallId === undefined ? -1 : current.findIndex(({ toolCallId }) => toolCallId === next.toolCallId);
  if (known >= 0) return current.map((activity, index) => (index === known ? { ...activity, status: next.status } : activity));
  if (next.status !== "running") return [...current];
  const last = current.at(-1);
  return last?.kind === "tool" ? [last, next] : [next];
}

export class MainActivities {
  private card: MainActivityCard = { activities: [], phase: "live" };
  private timer?: NodeJS.Timeout;

  constructor(private readonly changed: () => void = () => {}) {}

  state(): MainActivityCard {
    return this.card;
  }

  apply(activity: PickyMainActivity): void {
    this.show({ activities: stackActivity(activity, this.card.phase === "fading" ? [] : this.card.activities), phase: "live" });
  }

  /** The turn is over, or this step of it: the next activity brings the card back to life. */
  settle(): void {
    const { activities, phase } = this.card;
    if (activities.length === 0 || phase === "fading") return;
    this.show({ activities, phase: "lingering" });
    this.later(LINGER_MS, () => {
      this.show({ activities, phase: "fading" });
      this.later(FADE_MS, () => this.clear());
      this.changed();
    });
  }

  clear(): void {
    const wasShown = this.card.activities.length > 0;
    this.show({ activities: [], phase: "live" });
    if (wasShown) this.changed();
  }

  private show(card: MainActivityCard): void {
    clearTimeout(this.timer);
    this.card = card;
  }

  private later(milliseconds: number, run: () => void): void {
    this.timer = setTimeout(run, milliseconds);
  }
}
