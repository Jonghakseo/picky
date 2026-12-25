/** The Vault's items, permissions and import, for the Hub's page. The waiting uses of the same snapshot are `NoticeBoards`'. */
import type { VaultGrant, VaultItem } from "@src/domain/vault";
import type { VaultImportState } from "@src/host/vault-import-protocol";
import type { HostFrame } from "../host/host-client";
import type { VaultItemsState } from "../page/protocol";

const KINDS: ReadonlySet<string> = new Set(["token", "login"] satisfies Array<VaultItem["kind"]>);
const NOTHING: VaultItemsState = { loaded: false, items: [], grants: [] };
const CHOOSE: VaultImportState = { kind: "choose" };

export class VaultItems {
  private held = NOTHING;
  private revision = -1;
  private importing = CHOOSE;

  constructor(private readonly onChanged: (topic: "vaultItems" | "vaultImport") => void) {}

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
    const { revision, items, grants, withoutValue, withoutOtp } = frame as HostFrame & { revision: number; items: VaultItem[]; grants: VaultGrant[]; withoutValue?: string[]; withoutOtp?: string[] };
    if (revision < this.revision) return false;
    this.revision = revision;
    this.held = { loaded: true, items: this.unchangedKept(items.filter(({ kind }) => KINDS.has(kind))), grants, ...(withoutValue ? { withoutValue } : {}), ...(withoutOtp ? { withoutOtp } : {}) };
    this.onChanged("vaultItems");
    return false;
  }

  disconnected(): void {
    this.revision = -1;
    this.held = NOTHING;
    this.onChanged("vaultItems");
    // The Host ends an import with its connection.
    this.showImport(CHOOSE);
  }

  importClosed(): void {
    this.showImport(CHOOSE);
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
    this.onChanged("vaultImport");
  }
}
