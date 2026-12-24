/** What the Host pushes for the Statistics, Vault and Dashboard pages: the activity ledger, and the Vault's list and import. */
import type { VaultNotice } from "@src/domain/vault";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { Topic, TopicState } from "../page/protocol";
import { HubActivity } from "./hub-activity";
import { VaultItems } from "./vault-items";

export type HubRecordTopic = "hubActivity" | "vaultItems" | "vaultImport";

export interface HubRecordsHandlers {
  send(command: HostCommand): void;
  onChanged(topic: HubRecordTopic): void;
  isWatched(topic: HubRecordTopic): boolean;
  /** Registers as a client that shows waiting Vault uses, if this one does not already. */
  claimVault(): void;
}

export class HubRecords {
  readonly activity: HubActivity;
  readonly vault: VaultItems;

  constructor(private readonly handlers: HubRecordsHandlers) {
    this.activity = new HubActivity(handlers.send, () => handlers.onChanged("hubActivity"));
    this.vault = new VaultItems({ onChanged: handlers.onChanged, isWatched: () => handlers.isWatched("vaultItems"), claim: handlers.claimVault });
  }

  state(topic: HubRecordTopic): TopicState<HubRecordTopic> {
    switch (topic) {
      case "hubActivity": return this.activity.state();
      case "vaultItems": return this.vault.state();
      case "vaultImport": return this.vault.importState();
    }
  }

  /** Returns false for a frame that somebody else wants too. */
  receive(frame: HostFrame): boolean {
    return this.activity.receive(frame) || this.vault.receive(frame);
  }

  disconnected(): void {
    this.vault.disconnected();
  }

  stop(): void {
    this.vault.stop();
  }

  /** A page looks at a topic nobody looked at before. */
  watched(topic: Topic): void {
    if (topic === "vaultItems") this.vault.claimWhenOver();
  }

  /** The last page stopped looking. Of an import nobody can see what was read, and that holds passwords. */
  left(topic: Topic): void {
    if (topic !== "vaultImport" || this.vault.importState().kind === "choose") return;
    this.handlers.send({ type: "closeVaultImport" });
    this.vault.importClosed();
  }

  vaultUnseen(waiting: readonly VaultNotice[]): void {
    this.vault.unseen(waiting);
  }
}
