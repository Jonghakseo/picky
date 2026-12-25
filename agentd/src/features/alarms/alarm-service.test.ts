import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlarmService } from "./alarm-service.js";
import type { Alarm } from "./schema.js";

const START = Date.parse("2026-10-23T09:00:00.000Z");
const MINUTE = 60_000;

let file: string;
const services: AlarmService[] = [];

function makeService(): AlarmService {
  let sequence = 0;
  const service = new AlarmService(file, { idFactory: () => `alarm-${++sequence}` });
  services.push(service);
  return service;
}

function at(offsetMs: number): string {
  return new Date(START + offsetMs).toISOString();
}

async function stored(): Promise<Alarm[]> {
  return JSON.parse(await readFile(file, "utf8")).alarms;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(START);
  file = join(await mkdtemp(join(tmpdir(), "picky-alarms-")), "Core", "alarms.json");
});

afterEach(() => {
  for (const service of services.splice(0)) service.close();
  vi.useRealTimers();
});

describe("AlarmService", () => {
  // parity: P16-180
  it("rings at its time, tells listeners, and keeps ringing in the file until removed", async () => {
    const service = makeService();
    await service.ready;
    const updates: Alarm[][] = [];
    service.onChange((alarms) => updates.push(alarms));

    const alarm = await service.add({ fireAt: at(20 * MINUTE), message: "퇴근 10분 전이에요", label: "퇴근" });
    await vi.advanceTimersByTimeAsync(20 * MINUTE - 1_000);
    expect(service.snapshot()[0]?.state).toBe("scheduled");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(service.snapshot()).toMatchObject([{ id: alarm.id, state: "ringing", message: "퇴근 10분 전이에요", label: "퇴근" }]);
    expect(updates.at(-1)?.[0]?.state).toBe("ringing");
    await service.flush();
    expect(await stored()).toMatchObject([{ id: alarm.id, state: "ringing" }]);

    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(service.snapshot()[0]?.state).toBe("ringing");

    await service.remove(alarm.id);
    expect(service.snapshot()).toEqual([]);
    expect(await stored()).toEqual([]);
  });

  it("marks an alarm missed when the clock jumps past it, as after the Mac sleeps", async () => {
    const service = makeService();
    await service.ready;
    await service.add({ fireAt: at(10 * MINUTE), message: "회의" });

    // Timers do not run while the Mac sleeps; on wake the wall clock is far ahead.
    vi.setSystemTime(START + 2 * 60 * MINUTE);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(service.snapshot()[0]?.state).toBe("missed");
  });

  it("marks alarms whose time passed while Picky was closed as missed on the next start", async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({
      schemaVersion: 1,
      alarms: [
        { id: "alarm-old", message: "점심", fireAt: at(-30 * MINUTE), state: "scheduled", createdAt: at(-90 * MINUTE) },
        { id: "alarm-later", message: "퇴근", fireAt: at(30 * MINUTE), state: "scheduled", createdAt: at(-90 * MINUTE) },
        { id: "alarm-ringing", message: "약", fireAt: at(-5 * MINUTE), state: "ringing", createdAt: at(-90 * MINUTE), firedAt: at(-5 * MINUTE) },
        { broken: true },
      ],
    }));

    const service = makeService();
    await service.ready;

    expect(service.snapshot().map((alarm) => [alarm.id, alarm.state])).toEqual([
      ["alarm-old", "missed"],
      ["alarm-ringing", "ringing"],
      ["alarm-later", "scheduled"],
    ]);
    expect((await stored()).map((alarm) => alarm.state)).toEqual(["missed", "ringing", "scheduled"]);
  });

  // parity: P16-181
  it("snoozes a ringing alarm so it rings again after the given minutes", async () => {
    const service = makeService();
    await service.ready;
    const alarm = await service.add({ fireAt: at(MINUTE), message: "퇴근" });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(service.snapshot()[0]?.state).toBe("ringing");

    const snoozed = await service.snooze(alarm.id, 5);
    expect(snoozed).toMatchObject({ state: "scheduled", fireAt: at(6 * MINUTE) });
    expect(snoozed.firedAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(service.snapshot()[0]?.state).toBe("ringing");
  });

  it("refuses times that passed or are too far ahead, and unknown ids", async () => {
    const service = makeService();
    await service.ready;

    await expect(service.add({ fireAt: at(-MINUTE), message: "늦음" })).rejects.toThrow("already passed");
    await expect(service.add({ fireAt: at(31 * 24 * 60 * MINUTE), message: "너무 멀다" })).rejects.toThrow("at most 30 days");
    await expect(service.add({ fireAt: at(MINUTE), message: "   " })).rejects.toThrow("empty");
    await expect(service.remove("alarm-none")).rejects.toThrow("Alarm not found");
    await expect(service.snooze("alarm-none", 5)).rejects.toThrow("Alarm not found");
    expect(service.snapshot()).toEqual([]);
  });

  it("lists alarms soonest first", async () => {
    const service = makeService();
    await service.ready;
    await service.add({ fireAt: at(30 * MINUTE), message: "둘째" });
    await service.add({ fireAt: at(10 * MINUTE), message: "첫째" });

    expect(service.snapshot().map((alarm) => alarm.message)).toEqual(["첫째", "둘째"]);
  });
});
