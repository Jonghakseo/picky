/**
 * When an alarm makes a sound (`PickyAlarmStore`, `PickyAlarmRingPresenter`): once as it starts to ring, then a few more times while
 * nobody acts on it. The list itself is the Host's; one that was missed is silent.
 */
import type { Alarm } from "@src/features/alarms/schema";

const REMINDER_MS = 5 * 60_000;
const REMINDERS = 3;

export class AlarmRings {
  private alarms: readonly Alarm[] = [];
  private readonly reminders = new Map<string, NodeJS.Timeout | undefined>();
  private isListening = false;

  /** `isReminder`: it rang before, so only the chime sounds again. */
  constructor(private readonly ring: (alarm: Alarm, isReminder: boolean) => void) {}

  apply(alarms: readonly Alarm[]): void {
    this.alarms = alarms;
    if (!this.isListening) return;
    const ringing = alarms.filter(({ state }) => state === "ringing");
    for (const id of [...this.reminders.keys()]) if (!ringing.some((alarm) => alarm.id === id)) this.forget(id);
    for (const alarm of ringing) {
      if (this.reminders.has(alarm.id)) continue;
      this.remind(alarm.id, REMINDERS);
      this.ring(alarm, false);
    }
  }

  /** Only the client that shows things to the user rings. One that starts to finds what rings already. */
  listen(isListening: boolean): void {
    if (this.isListening === isListening) return;
    this.isListening = isListening;
    if (isListening) this.apply(this.alarms);
    else for (const id of [...this.reminders.keys()]) this.forget(id);
  }

  private remind(id: string, left: number): void {
    this.reminders.set(id, left === 0 ? undefined : setTimeout(() => {
      const alarm = this.alarms.find((one) => one.id === id);
      if (!alarm) return;
      this.remind(id, left - 1);
      this.ring(alarm, true);
    }, REMINDER_MS));
  }

  private forget(id: string): void {
    clearTimeout(this.reminders.get(id));
    this.reminders.delete(id);
  }
}
