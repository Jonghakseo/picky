import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AlarmService } from "../features/alarms/alarm-service.js";
import { SqliteAlarmStorage, legacyAlarmsPath } from "./alarm-storage.js";
import { PickyDatabase, pickyDatabasePath } from "./picky-db.js";

let root: string;
const open: PickyDatabase[] = [];
const services: AlarmService[] = [];

function start(): AlarmService {
  const database = new PickyDatabase(pickyDatabasePath(root));
  open.push(database);
  const service = new AlarmService(new SqliteAlarmStorage(database, legacyAlarmsPath(root)));
  services.push(service);
  return service;
}

beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "picky-alarm-storage-")); });
afterEach(async () => {
  for (const service of services.splice(0)) service.close();
  for (const database of open.splice(0)) database.close();
  await rm(root, { recursive: true, force: true });
});

const future = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

describe("alarms in picky.db", () => {
  it("takes over the primary's old alarms file once, then sets it aside", async () => {
    const legacy = legacyAlarmsPath(root);
    await mkdir(path.dirname(legacy), { recursive: true });
    await writeFile(legacy, JSON.stringify({ schemaVersion: 1, alarms: [
      { id: "alarm-old", message: "퇴근 10분 전", fireAt: future(30), state: "scheduled", createdAt: new Date().toISOString() },
    ] }));

    const first = start();
    await first.ready;
    expect(first.snapshot().map((alarm) => alarm.id)).toEqual(["alarm-old"]);
    expect(existsSync(legacy)).toBe(false);
    expect(existsSync(`${legacy}.migrated`)).toBe(true);

    // A file that shows up again later (an older app wrote it) is not imported a second time.
    await writeFile(legacy, JSON.stringify({ schemaVersion: 1, alarms: [
      { id: "alarm-stray", message: "x", fireAt: future(40), state: "scheduled", createdAt: new Date().toISOString() },
    ] }));
    first.close();
    open.pop()!.close();
    const second = start();
    await second.ready;
    expect(second.snapshot().map((alarm) => alarm.id)).toEqual(["alarm-old"]);
  });

  it("keeps added, snoozed, and removed alarms across a restart", async () => {
    const first = start();
    const keep = await first.add({ fireAt: future(60), message: "약 먹기", label: "medicine" });
    const gone = await first.add({ fireAt: future(10), message: "스탠드업 준비" });
    await first.snooze(keep.id, 15);
    await first.remove(gone.id);
    await first.flush();
    first.close();
    open.pop()!.close();

    const second = start();
    await second.ready;
    expect(second.snapshot()).toMatchObject([{ id: keep.id, message: "약 먹기", label: "medicine", state: "scheduled" }]);
  });
});
