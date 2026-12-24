/**
 * The Vault's items, permissions and import, for the Hub's page. The waiting uses of the same snapshot are `NoticeBoards`'.
 *
 * The Host sends the list only to a client that also claims to show waiting uses (`vault`), and client-core stops claiming that when
 * no page took one, so that the Host refuses the use. The page's list must not undo this: it claims again only after the use that
 * nobody saw is over.
 */
import type { VaultGrant, VaultItem, VaultNotice } from "@src/domain/vault";
import type { VaultImportState } from "@src/host/vault-import-protocol";
import type { HostFrame } from "../host/host-client";
import type { VaultItemsState } from "../page/protocol";

const KINDS: ReadonlySet<string> = new Set(["token", "login"] satisfies Array<VaultItem["kind"]>);
const NOTHING: VaultItemsState = { loaded: false, items: [], grants: [] };
const CHOOSE: VaultImportState = { kind: "choose" };
/** The Host decides at `firesAt`, on its own timer. */
const AFTER_FIRE_MS = 1_000;

export interface VaultItemsHandlers {
  onChanged(topic: "vaultItems" | "vaultImport"): void;
  isWatched(): boolean;
  /** Registers as a client that shows waiting uses, if this one does not already. */
  claim(): void;
}

export class VaultItems {
  private held = NOTHING;
  private revision = -1;
  private importing = CHOOSE;
  private claimAfter = 0;
  private timer?: NodeJS.Timeout;

  constructor(private readonly handlers: VaultItemsHandlers) {}

  state(): VaultItemsState {
    return this.held;
  }

  importState(): VaultImportState {
    return this.importing;
  }

  /** Reads along: a `vaultSnapshot` belongs to the waiting uses too. Returns whether the frame was only for this. */
  receive(frame: HostFrame): boolean {
    if (frame.type === "vaultImportUpdated") {
      this.showImport(frame.state as VaultImportState);
      return true;
    }
    if (frame.type !== "vaultSnapshot") return false;
    const { revision, items, grants } = frame as HostFrame & { revision: number; items: VaultItem[]; grants: VaultGrant[] };
    if (revision < this.revision) return false;
    this.revision = revision;
    this.held = { loaded: true, items: this.unchangedKept(items.filter(({ kind }) => KINDS.has(kind))), grants };
    this.handlers.onChanged("vaultItems");
    return false;
  }

  disconnected(): void {
    this.revision = -1;
    this.held = NOTHING;
    this.handlers.onChanged("vaultItems");
    // The Host ends an import with its connection.
    this.showImport(CHOOSE);
  }

  importClosed(): void {
    this.showImport(CHOOSE);
  }

  /** No page showed these uses. */
  unseen(notices: readonly VaultNotice[]): void {
    this.claimAfter = Math.max(this.claimAfter, ...notices.map(({ firesAt }) => Date.parse(firesAt) + AFTER_FIRE_MS));
    this.claimWhenOver();
  }

  /** A page looks at the list. */
  claimWhenOver(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const wait = this.claimAfter - Date.now();
    if (wait > 0) this.timer = setTimeout(() => this.claimWhenOver(), wait);
    else if (this.handlers.isWatched()) this.handlers.claim();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Every snapshot is whole. An item that is as it was stays the same object, so a patch holds only what changed. */
  private unchangedKept(items: VaultItem[]): VaultItem[] {
    const before = new Map(this.held.items.map((item) => [item.id, item]));
    return items.map((item) => {
      const held = before.get(item.id);
      return held && JSON.stringify(held) === JSON.stringify(item) ? held : item;
    });
  }

  private showImport(state: VaultImportState): void {
    if (this.importing === state) return;
    this.importing = state;
    this.handlers.onChanged("vaultImport");
  }
}
