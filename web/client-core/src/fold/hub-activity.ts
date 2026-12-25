/** What people do with Picky itself and the medals that earned, as the Host keeps them (`agentd/src/host/activity-ledger-*.ts`). */
import type { HubActivityCommand } from "@src/host/activity-ledger-protocol";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { HubActivityState } from "../page/protocol";

/** The Host sees every other kind pass by. */
type ReportedActivity = Extract<HubActivityCommand, { type: "recordHubActivity" }>["activity"];

export class HubActivity {
  /** Kept while the connection is away: what was counted stays counted. */
  private held: HubActivityState = { loaded: false, days: {}, earned: {} };
  private lastReply?: string;

  constructor(private readonly send: (command: HostCommand) => void, private readonly onChanged: () => void) {}

  state(): HubActivityState {
    return this.held;
  }

  /** Takes a frame of the ledger; returns false for any other. */
  receive(frame: HostFrame): boolean {
    if (frame.type !== "hubActivitySnapshot") return false;
    const { activity, earned } = frame as HostFrame & { activity: HubActivityState["days"]; earned: HubActivityState["earned"] };
    this.held = { loaded: true, days: activity, earned };
    this.onChanged();
    return true;
  }

  /** Nobody waits for it, and a Host that keeps no ledger is not told. */
  record(activity: ReportedActivity, count = 1): void {
    if (this.held.loaded && count > 0) this.send({ type: "recordHubActivity", activity, count });
  }

  /** Once per reply, however many sentences it has. The Host remembers the ids too, for after a restart of this process. */
  replyRead(contextId: string): void {
    if (contextId === this.lastReply || !this.held.loaded) return;
    this.lastReply = contextId;
    this.send({ type: "recordHubActivity", activity: "spokenReply", activityId: contextId });
  }
}
