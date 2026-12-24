import path from "node:path";
import { HostDocumentStore, type HostDocumentState } from "./host-document-store.js";
import { ActivityLedgerSchema, EMPTY_ACTIVITY_LEDGER, mergeLedgers, type ActivityLedger } from "./activity-ledger-policy.js";
import { REGISTRY_DIRECTORY } from "./registry.js";

export const ACTIVITY_LEDGER_FILE = "activity-ledger.json";

/** `<appSupportDir>/Host/activity-ledger.json`, next to the daemon registry. */
export function activityLedgerPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, ACTIVITY_LEDGER_FILE);
}

export type ActivityLedgerState = HostDocumentState<ActivityLedger>;

/** The Host's activity ledger and medals. A file that cannot be read is set aside and the ledger starts empty (`HostDocumentStore`). */
export class ActivityLedgerStore {
  private readonly document: HostDocumentStore<ActivityLedger>;
  readonly ready: Promise<void>;

  constructor(file: string, now: () => number = Date.now) {
    this.document = new HostDocumentStore(file, { key: "ledger", schema: ActivityLedgerSchema, empty: EMPTY_ACTIVITY_LEDGER, label: "activity ledger" }, now);
    this.ready = this.document.ready;
  }

  state(): ActivityLedgerState {
    return this.document.state();
  }

  /** Adds a client's own ledger, once. */
  async seed(offered: ActivityLedger): Promise<ActivityLedgerState> {
    return (await this.document.seed(offered, (ledger) => mergeLedgers(ledger, this.document.state().value))).state;
  }

  update(change: (ledger: ActivityLedger) => ActivityLedger): Promise<ActivityLedgerState> {
    return this.document.update(change);
  }
}
