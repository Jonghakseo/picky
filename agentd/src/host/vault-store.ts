import type { LogField } from "../local-log.js";
import type { PickyDatabase } from "./picky-db.js";
import {
  VaultLoginTargetSchema,
  VaultOtpSettingsSchema,
  VaultSourceSchema,
  VaultPromptSecretsSchema,
  VaultTargetSchema,
  vaultNameKey,
  type VaultApprovalBasis,
  type VaultItem,
  type VaultRequester,
  type VaultRoute,
  type VaultUse,
  type VaultUseOutcome,
} from "../domain/vault.js";

/** How many use records are kept for one item and in all; the oldest go first when a new one is written. */
export const VAULT_USE_LIMITS = { perItem: 200, total: 1_000 } as const;

type SqlRow = Record<string, unknown>;

const text = (row: SqlRow, column: string): string => {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`vault row column ${column} is not text`);
  return value;
};
const optionalText = (row: SqlRow, column: string): string | undefined => {
  const value = row[column];
  return typeof value === "string" ? value : undefined;
};
const integer = (row: SqlRow, column: string): number => {
  const value = row[column];
  if (typeof value !== "number") throw new Error(`vault row column ${column} is not a number`);
  return value;
};
const optionalInteger = (row: SqlRow, column: string): number | undefined => {
  const value = row[column];
  return typeof value === "number" ? value : undefined;
};
const iso = (ms: number): string => new Date(ms).toISOString();

/** Where the item was imported from. A column that no longer parses is read as no source, so the item itself is not lost. */
function sourceFromRow(row: SqlRow): VaultItem["source"] {
  const stored = optionalText(row, "source");
  if (stored === undefined) return undefined;
  try {
    const parsed = VaultSourceSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Reads one row of `vault_items`. The table is the Host's own, so a column of the wrong shape is a bug, not input to tolerate. */
function itemFromRow(row: SqlRow): VaultItem {
  const askTimeoutSeconds = optionalInteger(row, "ask_timeout_seconds");
  const lastUsedAt = optionalInteger(row, "last_used_at");
  const source = sourceFromRow(row);
  const note = optionalText(row, "note");
  const common = {
    id: text(row, "id"),
    name: text(row, "name"),
    enabled: integer(row, "enabled") === 1,
    subject: text(row, "subject") as VaultItem["subject"],
    approval: text(row, "approval") as VaultItem["approval"],
    notifySeconds: integer(row, "notify_seconds"),
    ...(askTimeoutSeconds !== undefined ? { askTimeoutSeconds } : {}),
    createdAt: iso(integer(row, "created_at")),
    updatedAt: iso(integer(row, "updated_at")),
    ...(lastUsedAt !== undefined ? { lastUsedAt: iso(lastUsedAt) } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(note ? { note } : {}),
  };
  const target: unknown = JSON.parse(text(row, "target"));
  if (text(row, "kind") === "login") {
    const otp = optionalText(row, "otp");
    return { ...common, kind: "login", target: VaultLoginTargetSchema.parse(target), ...(otp !== undefined ? { otp: VaultOtpSettingsSchema.parse(JSON.parse(otp)) } : {}) };
  }
  return { ...common, kind: "token", target: VaultTargetSchema.parse(target) };
}

/** The secrets a use put in. A record from before they were kept has none, and one that no longer parses is read as having none. */
function secretsFromRow(row: SqlRow): VaultUse["secrets"] {
  const stored = optionalText(row, "secrets");
  if (stored === undefined) return undefined;
  try {
    const parsed = VaultPromptSecretsSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function useFromRow(row: SqlRow): VaultUse {
  const secrets = secretsFromRow(row);
  const label = optionalText(row, "requester_label");
  const task = optionalText(row, "requester_task");
  const detail = optionalText(row, "detail");
  return {
    id: integer(row, "id"),
    itemId: text(row, "item_id"),
    itemName: text(row, "item_name"),
    requester: {
      kind: text(row, "requester_kind") as VaultRequester["kind"],
      sessionId: text(row, "requester_session_id"),
      ...(label !== undefined ? { label } : {}),
      ...(task !== undefined ? { task } : {}),
    },
    route: text(row, "route") as VaultRoute,
    target: text(row, "target"),
    ...(secrets !== undefined ? { secrets } : {}),
    approval: text(row, "approval") as VaultApprovalBasis,
    outcome: text(row, "outcome") as VaultUseOutcome,
    ...(detail !== undefined ? { detail } : {}),
    at: iso(integer(row, "at")),
  };
}

/** What a use record is written from; the store gives it an id and the time. */
export interface NewVaultUse {
  /** Absent: a request (`http`). */
  route?: VaultRoute;
  itemId: string;
  itemName: string;
  requester: VaultRequester;
  target: string;
  /** A browser fill's secrets (`password`, `otp`; none for a user name alone). Absent for the other routes. */
  secrets?: VaultUse["secrets"];
  approval: VaultApprovalBasis;
  outcome: VaultUseOutcome;
  detail?: string;
}

/** `picky.db`'s Vault tables: the items (no value) and their use records. The service is the only writer. */
export class VaultStore {
  constructor(private readonly database: PickyDatabase, private readonly log?: (event: string, fields?: Record<string, LogField>) => void) {}

  private readonly reported = new Set<string>();

  /** A row that cannot be read (a column's JSON that no longer parses) is skipped, so one bad row does not take the whole list down. Only its id is logged. */
  list(): VaultItem[] {
    // Oldest first. An import creates hundreds of items in one instant; those go by name, not by their random ids.
    const rows = this.database.db.prepare("SELECT * FROM vault_items ORDER BY created_at, name_key, id").all() as SqlRow[];
    const items: VaultItem[] = [];
    for (const row of rows) {
      const item = this.readRow(row);
      if (item) items.push(item);
    }
    return items;
  }

  /** An item that cannot be read is as good as none. */
  get(id: string): VaultItem | undefined {
    const row = this.database.db.prepare("SELECT * FROM vault_items WHERE id = ?").get(id) as SqlRow | undefined;
    return row ? this.readRow(row) : undefined;
  }

  getByName(name: string): VaultItem | undefined {
    const row = this.database.db.prepare("SELECT * FROM vault_items WHERE name_key = ?").get(vaultNameKey(name)) as SqlRow | undefined;
    return row ? this.readRow(row) : undefined;
  }

  private readRow(row: SqlRow): VaultItem | undefined {
    try {
      return itemFromRow(row);
    } catch {
      // Lists are read on every change, so one bad row is logged once.
      const id = typeof row.id === "string" ? row.id : "";
      if (!this.reported.has(id)) {
        this.reported.add(id);
        this.log?.("vault item unreadable, skipped", { itemId: id });
      }
      return undefined;
    }
  }

  insert(item: VaultItem): void {
    this.database.db.prepare(`INSERT INTO vault_items
      (id, name, name_key, kind, target, enabled, subject, approval, notify_seconds, ask_timeout_seconds, created_at, updated_at, last_used_at, otp, source, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      item.id, item.name, vaultNameKey(item.name), item.kind, JSON.stringify(item.target), item.enabled ? 1 : 0, item.subject, item.approval,
      item.notifySeconds, item.askTimeoutSeconds ?? null, Date.parse(item.createdAt), Date.parse(item.updatedAt), item.lastUsedAt ? Date.parse(item.lastUsedAt) : null,
      item.kind === "login" && item.otp ? JSON.stringify(item.otp) : null, item.source ? JSON.stringify(item.source) : null, item.note ?? null,
    );
  }

  /** Inserts every item in one transaction: if one write fails, none stays. */
  insertAll(items: readonly VaultItem[]): void {
    this.database.transaction(() => {
      for (const item of items) this.insert(item);
    });
  }

  /** Writes the item's changeable fields. `lastUsedAt` has its own call (`touchUsed`). */
  update(item: VaultItem): void {
    this.database.db.prepare(`UPDATE vault_items SET name = ?, name_key = ?, target = ?, enabled = ?, subject = ?, approval = ?,
      notify_seconds = ?, ask_timeout_seconds = ?, updated_at = ?, otp = ?, note = ? WHERE id = ?`).run(
      item.name, vaultNameKey(item.name), JSON.stringify(item.target), item.enabled ? 1 : 0, item.subject, item.approval,
      item.notifySeconds, item.askTimeoutSeconds ?? null, Date.parse(item.updatedAt), item.kind === "login" && item.otp ? JSON.stringify(item.otp) : null, item.note ?? null, item.id,
    );
  }

  /** Writes each item's changeable fields in one transaction: if one write fails, none is kept. */
  updateAll(items: readonly VaultItem[]): void {
    this.database.transaction(() => {
      for (const item of items) this.update(item);
    });
  }

  /** Removes the item. Its use records stay. */
  remove(id: string): boolean {
    return Number(this.database.db.prepare("DELETE FROM vault_items WHERE id = ?").run(id).changes) > 0;
  }

  /** Removes each existing item in one transaction (if one delete fails, none goes). Returns the ids that existed, in the order given. */
  removeAll(ids: readonly string[]): string[] {
    return this.database.transaction(() => ids.filter((id) => this.remove(id)));
  }

  touchUsed(id: string, atMs: number): void {
    this.database.db.prepare("UPDATE vault_items SET last_used_at = ? WHERE id = ?").run(atMs, id);
  }

  /** Writes one use record, then drops the oldest ones past the limits. */
  recordUse(use: NewVaultUse, atMs: number): VaultUse {
    const { db } = this.database;
    const result = db.prepare(`INSERT INTO vault_uses
      (item_id, item_name, requester_kind, requester_session_id, requester_label, requester_task, route, target, secrets, approval, outcome, detail, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      use.itemId, use.itemName, use.requester.kind, use.requester.sessionId, use.requester.label ?? null, use.requester.task ?? null, use.route ?? "http", use.target, use.secrets ? JSON.stringify(use.secrets) : null, use.approval, use.outcome, use.detail ?? null, atMs,
    );
    db.prepare("DELETE FROM vault_uses WHERE item_id = ? AND id NOT IN (SELECT id FROM vault_uses WHERE item_id = ? ORDER BY id DESC LIMIT ?)")
      .run(use.itemId, use.itemId, VAULT_USE_LIMITS.perItem);
    db.prepare("DELETE FROM vault_uses WHERE id NOT IN (SELECT id FROM vault_uses ORDER BY id DESC LIMIT ?)").run(VAULT_USE_LIMITS.total);
    return {
      id: Number(result.lastInsertRowid),
      itemId: use.itemId,
      itemName: use.itemName,
      requester: use.requester,
      route: use.route ?? "http",
      target: use.target,
      ...(use.secrets ? { secrets: use.secrets } : {}),
      approval: use.approval,
      outcome: use.outcome,
      ...(use.detail !== undefined ? { detail: use.detail } : {}),
      at: iso(atMs),
    };
  }

  /** Newest first. */
  listUses(query: { itemId?: string; limit: number }): VaultUse[] {
    const { db } = this.database;
    const rows = query.itemId !== undefined
      ? db.prepare("SELECT * FROM vault_uses WHERE item_id = ? ORDER BY id DESC LIMIT ?").all(query.itemId, query.limit)
      : db.prepare("SELECT * FROM vault_uses ORDER BY id DESC LIMIT ?").all(query.limit);
    return (rows as SqlRow[]).map(useFromRow);
  }
}
