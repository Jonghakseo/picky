import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { VAULT_LIMITS, type VaultItem, type VaultItemDraft } from "../domain/vault.js";
import type { LogField } from "../local-log.js";
import { moveToTrash } from "../platform/trash.js";
import { readVaultCsv } from "./vault-import-csv.js";
import type { HiddenText } from "./vault-import-hidden.js";
import { settleVaultImport, sortVaultImport, type VaultImportPlan } from "./vault-import-plan.js";
import { VAULT_IMPORT_REVIEW_NAMES, type VaultImportCommand, type VaultImportErrorCode, type VaultImportState } from "./vault-import-protocol.js";

/** Whether the file went to the trash. The platform helper throws with the reason; the dialog only says that it stayed. */
const intoTrash = (file: string): Promise<boolean> => moveToTrash(file).then(() => true, () => false);

/** The Vault as an import uses it (`VaultService`): the same store and policy as every other way to add an item. */
export interface VaultImportTarget {
  items(): readonly VaultItem[];
  createItems(drafts: readonly VaultItemDraft[]): { created: string[] };
  removeItems(itemIds: readonly string[]): unknown;
  /** The password kept for an item; rejects when it cannot be read. */
  readPassword(itemId: string): Promise<HiddenText>;
  /** Has a password kept for an item; rejects when it was not. */
  keepPassword(itemId: string, password: HiddenText): Promise<void>;
  /** Whether a client that keeps values is there. */
  canKeepValues(): boolean;
}

export interface VaultImportOptions {
  vault: VaultImportTarget;
  send(state: VaultImportState): void;
  /** The bytes of a file, or undefined when it cannot be read or is too large. */
  read?: (file: string) => Promise<Uint8Array | undefined>;
  /** Moves a file to the trash; false when it could not. */
  trash?: (file: string) => Promise<boolean>;
  log?: ((event: string, fields?: Record<string, LogField>) => void) | undefined;
}

export class VaultImportError extends Error {
  constructor(readonly code: VaultImportErrorCode, message: string) {
    super(message);
  }
}

const MAX_FILE_BYTES = 20 * 1_024 * 1_024;
/** Values asked for or handed over at once. */
const VALUES_AT_ONCE = 25;

type StartOptions = Pick<Extract<VaultImportCommand, { type: "startVaultImport" }>, "settings" | "trashesFile">;

async function readImportFile(file: string): Promise<Uint8Array | undefined> {
  try {
    const info = await stat(file);
    return info.isFile() && info.size <= MAX_FILE_BYTES ? await readFile(file) : undefined;
  } catch {
    return undefined;
  }
}

function groupsOf<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

/**
 * One connection's import: the states of `Picky/Vault/Import/PickyVaultImportModel.swift` and the writing of `PickyVaultStore.importLogins`.
 *
 * The Mac app writes a batch's passwords and then has the Host make the items. Here the Host makes them first, turned off, and has
 * the values kept after it, as `createItemWithValue` does: whoever keeps values drops those of items it does not see in the list. An
 * item whose value was not kept is removed again.
 *
 * The passwords live in the plan only while it is under review or being carried out. Nothing is logged but counts.
 */
export class VaultImport {
  private state: VaultImportState = { kind: "choose" };
  private plan: VaultImportPlan | undefined;
  private file: string | undefined;
  /** Changed by every start and by `close`: work of an earlier one shows nothing and stops before its next batch. */
  private generation = 0;

  constructor(private readonly options: VaultImportOptions) {}

  /** Starts reading and returns; the result comes as a state. */
  read(file: string): void {
    this.refuseWhileBusy();
    if (!path.isAbsolute(file)) throw new VaultImportError("vaultInvalid", "Give the full path of the file.");
    this.plan = undefined;
    this.file = file;
    const current = (this.generation += 1);
    this.show({ kind: "reading" });
    void this.review(file, current);
  }

  start({ settings, trashesFile = true }: StartOptions): void {
    this.refuseWhileBusy();
    const { plan, file } = this;
    if (!plan || !file || plan.added.length + plan.updates.length === 0) throw new VaultImportError("vaultImportNotReady", "There is nothing to import.");
    if (!this.options.vault.canKeepValues()) throw new VaultImportError("vaultImportNotReady", "Picky's app is not running, so the passwords cannot be kept. Open Picky and try again.");
    this.plan = undefined;
    const current = (this.generation += 1);
    void this.carryOut(plan, settings, trashesFile ? file : undefined, current);
  }

  reset(): void {
    if (this.isBusy) return;
    this.drop();
    this.show({ kind: "choose" });
  }

  /** Shows nothing more of what runs. */
  close(): void {
    this.drop();
    this.state = { kind: "choose" };
  }

  private get isBusy(): boolean {
    return this.state.kind === "reading" || this.state.kind === "writing";
  }

  private refuseWhileBusy(): void {
    if (this.isBusy) throw new VaultImportError("vaultImportBusy", "An import is already running.");
  }

  private drop(): void {
    this.generation += 1;
    this.plan = undefined;
    this.file = undefined;
  }

  private show(state: VaultImportState): void {
    this.state = state;
    this.options.send(state);
  }

  private async review(file: string, current: number): Promise<void> {
    const bytes = await (this.options.read ?? readImportFile)(file).catch(() => undefined);
    const candidates = bytes && readVaultCsv(bytes);
    if (this.generation !== current) return;
    if (!candidates) return this.show({ kind: "unreadable" });
    const sorted = sortVaultImport(candidates, this.options.vault.items());
    const held = await this.passwordsOf(sorted.kept.map(({ item }) => item.id), current);
    if (this.generation !== current) return;
    const plan = settleVaultImport(sorted, held);
    this.plan = plan;
    const { read, added, unchanged, updates, skipped } = plan;
    this.show({
      kind: "review",
      review: {
        fileName: path.basename(file),
        read,
        added: added.length,
        unchanged: unchanged.length,
        updates: { count: updates.length, logins: updates.slice(0, VAULT_IMPORT_REVIEW_NAMES).map(({ name, host, username }) => ({ name, host, username })) },
        skipped: { count: skipped.length, logins: skipped.slice(0, VAULT_IMPORT_REVIEW_NAMES) },
      },
    });
  }

  /** The passwords kept for the items the file meets. After a group of which none could be read the rest is not asked for: nobody answers. */
  private async passwordsOf(itemIds: readonly string[], current: number): Promise<Map<string, HiddenText>> {
    const { vault } = this.options;
    const held = new Map<string, HiddenText>();
    for (const group of groupsOf(itemIds, VALUES_AT_ONCE)) {
      if (this.generation !== current || !vault.canKeepValues()) break;
      const before = held.size;
      await Promise.all(group.map(async (id) => {
        const password = await vault.readPassword(id).catch(() => undefined);
        if (password) held.set(id, password);
      }));
      if (held.size === before) break;
    }
    return held;
  }

  private async carryOut(plan: VaultImportPlan, settings: StartOptions["settings"], trashed: string | undefined, current: number): Promise<void> {
    const { vault, log } = this.options;
    const total = plan.added.length + plan.updates.length;
    const outcome = { created: 0, updated: 0, failed: 0 };
    const progress = (): void => {
      if (this.generation === current) this.show({ kind: "writing", done: outcome.created + outcome.updated + outcome.failed, total });
    };
    progress();

    let left = plan.added.length;
    for (const batch of groupsOf(plan.added, VAULT_LIMITS.itemsBatchMax)) {
      if (this.generation !== current) break;
      left -= batch.length;
      const passwords = new Map(batch.map((login) => [randomUUID() as string, login]));
      let created: string[];
      try {
        ({ created } = vault.createItems([...passwords].map(([id, { name, host, username }]) => ({
          // A new login starts off: the user turns on the ones agents may use.
          id, name, kind: "login", enabled: false, ...settings, target: { hosts: [host], username }, source: { kind: "file" },
        }))));
      } catch {
        log?.("vault import batch not made", { items: batch.length });
        // The batches after it would meet the same.
        outcome.failed += batch.length + left;
        progress();
        break;
      }
      outcome.failed += batch.length - created.length;
      const isKept = await this.keep(created.map((id) => ({ id, password: passwords.get(id)!.password })), (kept, lost) => {
        // Before they are counted, so an item without its password is not left behind by whatever follows.
        if (lost.length > 0) this.removeUnkept(lost);
        outcome.created += kept.length;
        outcome.failed += lost.length;
        progress();
      });
      if (!isKept) {
        outcome.failed += left;
        progress();
        break;
      }
    }

    left = plan.updates.length;
    for (const batch of groupsOf(plan.updates, VAULT_LIMITS.itemsBatchMax)) {
      if (this.generation !== current) break;
      left -= batch.length;
      // An item removed since the review has nothing to update; its value would belong to nobody.
      const listed = new Set(vault.items().map(({ id }) => id));
      const live = batch.filter(({ itemId }) => listed.has(itemId));
      outcome.failed += batch.length - live.length;
      const isKept = await this.keep(live.map(({ itemId, password }) => ({ id: itemId, password })), (kept, lost) => {
        outcome.updated += kept.length;
        outcome.failed += lost.length;
        progress();
      });
      if (!isKept) {
        outcome.failed += left;
        progress();
        break;
      }
    }
    log?.("vault import finished", { ...outcome, stopped: this.generation === current ? 0 : 1 });
    // The dialog closed meanwhile: what was made stays, and nobody is there to be told.
    if (this.generation !== current) return;
    const isFileTrashed = trashed !== undefined && outcome.failed === 0 ? await (this.options.trash ?? intoTrash)(trashed).catch(() => false) : undefined;
    if (this.generation !== current) return;
    this.file = undefined;
    this.show({ kind: "done", outcome, source: { kind: "file" }, ...(isFileTrashed !== undefined ? { isFileTrashed } : {}) });
  }

  /** Has the values kept, a group at a time. False when nobody is left to keep them; the rest of the values then count as lost. */
  private async keep(values: ReadonlyArray<{ id: string; password: HiddenText }>, onGroup: (kept: string[], lost: string[]) => void): Promise<boolean> {
    const { vault } = this.options;
    const groups = groupsOf(values, VALUES_AT_ONCE);
    for (const [index, group] of groups.entries()) {
      const isThere = vault.canKeepValues();
      const results = await Promise.all(group.map(async ({ id, password }) => ({ id, isKept: isThere && await vault.keepPassword(id, password).then(() => true, () => false) })));
      const kept = results.filter(({ isKept }) => isKept).map(({ id }) => id);
      const lost = results.filter(({ isKept }) => !isKept).map(({ id }) => id);
      const isAnswered = kept.length > 0;
      onGroup(kept, isAnswered ? lost : [...lost, ...groups.slice(index + 1).flat().map(({ id }) => id)]);
      if (!isAnswered) {
        this.options.log?.("vault import values not kept", { items: lost.length });
        return false;
      }
    }
    return true;
  }

  private removeUnkept(itemIds: readonly string[]): void {
    try {
      this.options.vault.removeItems(itemIds);
    } catch {
      this.options.log?.("vault import items without a value stay", { items: itemIds.length });
    }
  }
}
