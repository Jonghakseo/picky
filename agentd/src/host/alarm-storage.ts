import { rename } from "node:fs/promises";
import path from "node:path";
import { alarmFileStorage, type AlarmStorage } from "../features/alarms/alarm-service.js";
import type { Alarm } from "../features/alarms/schema.js";
import type { PickyDatabase } from "./picky-db.js";

/** The file the primary kept alarms in before the Host did. */
export function legacyAlarmsPath(appSupportDir: string): string {
  return path.join(appSupportDir, "Core", "alarms.json");
}

const IMPORTED_KEY = "alarmsImported";

/**
 * The alarms in `picky.db`. The first read takes over the primary's old `Core/alarms.json` once: its alarms are written to the
 * table, the import is recorded, and the file is renamed to `alarms.json.migrated` so nothing reads it as current again.
 */
export class SqliteAlarmStorage implements AlarmStorage {
  constructor(private readonly database: PickyDatabase, private readonly legacyFile?: string) {}

  async read(): Promise<unknown[] | undefined> {
    await this.importLegacyFile();
    const rows = this.database.db.prepare("SELECT data FROM alarms ORDER BY position").all();
    return rows.map((row) => JSON.parse(String(row.data)) as unknown);
  }

  async write(alarms: Alarm[]): Promise<void> {
    this.database.transaction(() => {
      const db = this.database.db;
      db.prepare("DELETE FROM alarms").run();
      const insert = db.prepare("INSERT INTO alarms (id, position, data) VALUES (?, ?, ?)");
      alarms.forEach((alarm, position) => insert.run(alarm.id, position, JSON.stringify(alarm)));
    });
  }

  private async importLegacyFile(): Promise<void> {
    const db = this.database.db;
    if (!this.legacyFile || db.prepare("SELECT 1 FROM host_meta WHERE key = ?").get(IMPORTED_KEY)) return;
    const entries = await alarmFileStorage(this.legacyFile).read();
    this.database.transaction(() => {
      if (entries) {
        const insert = db.prepare("INSERT OR IGNORE INTO alarms (id, position, data) VALUES (?, ?, ?)");
        entries.forEach((entry, position) => {
          const id = (entry as { id?: unknown }).id;
          if (typeof id === "string") insert.run(id, position, JSON.stringify(entry));
        });
      }
      db.prepare("INSERT INTO host_meta (key, value) VALUES (?, 1)").run(IMPORTED_KEY);
    });
    if (entries) await rename(this.legacyFile, `${this.legacyFile}.migrated`).catch(() => undefined);
  }
}
