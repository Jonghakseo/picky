import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { renameWithRetry } from "../../platform/atomic-file.js";
import { logAgentd } from "../../local-log.js";
import { AlarmSchema, ALARM_LABEL_MAX_CHARS, ALARM_MESSAGE_MAX_CHARS, type Alarm } from "./schema.js";

const AlarmsFileSchema = z.object({
  schemaVersion: z.literal(1),
  alarms: z.array(z.unknown()),
});

export interface AlarmServiceOptions {
  now?: () => number;
  /** An alarm that fires later than this after its time was missed (the Mac slept, Picky was closed). */
  missedAfterMs?: number;
  /**
   * Longest wait before the next clock check. Node timers stop while the Mac sleeps, so a single
   * long timeout would ring late by the time slept; short checks against the wall clock do not.
   */
  checkIntervalMs?: number;
  maxAlarms?: number;
  maxLeadMs?: number;
  idFactory?: () => string;
}

export interface AddAlarmRequest {
  fireAt: string;
  message: string;
  label?: string;
}

export class AlarmError extends Error {}

/** Where the alarm list lives. The Host keeps it in `picky.db`; a file path keeps the original JSON file. */
export interface AlarmStorage {
  /** The stored entries, unvalidated; undefined when nothing was stored yet. */
  read(): Promise<unknown[] | undefined>;
  write(alarms: Alarm[]): Promise<void>;
}

/** What `readAlarmsFile` found: no file, a file that could not be understood, or the entries it holds (unvalidated). */
export type AlarmsFileContents = { status: "missing" } | { status: "unreadable" } | { status: "ok"; alarms: unknown[] };

/** Reads `{ schemaVersion: 1, alarms }` from a JSON file. Never throws: a file that is not there and one that cannot be read are told apart. */
export async function readAlarmsFile(file: string): Promise<AlarmsFileContents> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    logAgentd("alarms file read failed", { error: error instanceof Error ? error.message : String(error) });
    return { status: "unreadable" };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    logAgentd("alarms file is not valid JSON", { file });
    return { status: "unreadable" };
  }
  const parsed = AlarmsFileSchema.safeParse(json);
  if (!parsed.success) {
    logAgentd("alarms file unreadable", { file });
    return { status: "unreadable" };
  }
  return { status: "ok", alarms: parsed.data.alarms };
}

/** `{ schemaVersion: 1, alarms }` in one JSON file, written through a temporary file and a rename. */
export function alarmFileStorage(file: string): AlarmStorage {
  return {
    async read() {
      const contents = await readAlarmsFile(file);
      return contents.status === "ok" ? contents.alarms : undefined;
    },
    async write(alarms) {
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, alarms }, null, 2)}\n`, "utf8");
      await renameWithRetry(temporary, file);
    },
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The alarms: the Host keeps them in `picky.db` (docs/inbox-plan.md, step 0), and only the Host constructs the service, so there
 * is one writer. Every change is applied in memory first and then written, one write at a time.
 *
 * An alarm rings on the daemon's clock without a model turn. It stays `ringing` until a client
 * removes or snoozes it, and turns `missed` instead when its time passed long before the daemon
 * could check (the Mac slept or Picky was not running).
 */
export class AlarmService {
  readonly ready: Promise<void>;
  private alarms: Alarm[] = [];
  private listeners = new Set<(alarms: Alarm[]) => void>();
  private timer: NodeJS.Timeout | undefined;
  private writes: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly now: () => number;
  private readonly missedAfterMs: number;
  private readonly checkIntervalMs: number;
  private readonly maxAlarms: number;
  private readonly maxLeadMs: number;
  private readonly idFactory: () => string;

  private readonly storage: AlarmStorage;

  constructor(storage: AlarmStorage | string, options: AlarmServiceOptions = {}) {
    this.storage = typeof storage === "string" ? alarmFileStorage(storage) : storage;
    this.now = options.now ?? Date.now;
    this.missedAfterMs = options.missedAfterMs ?? 60_000;
    this.checkIntervalMs = options.checkIntervalMs ?? 15_000;
    this.maxAlarms = options.maxAlarms ?? 50;
    this.maxLeadMs = options.maxLeadMs ?? 30 * DAY_MS;
    this.idFactory = options.idFactory ?? (() => `alarm-${randomUUID().slice(0, 8)}`);
    this.ready = this.load();
  }

  snapshot(): Alarm[] {
    return this.alarms.map((alarm) => ({ ...alarm }));
  }

  onChange(listener: (alarms: Alarm[]) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async add(request: AddAlarmRequest): Promise<Alarm> {
    await this.ready;
    const fireAtMs = Date.parse(request.fireAt);
    const now = this.now();
    if (!Number.isFinite(fireAtMs)) throw new AlarmError(`Invalid alarm time: ${request.fireAt}`);
    if (fireAtMs <= now) throw new AlarmError("The alarm time has already passed");
    if (fireAtMs - now > this.maxLeadMs) throw new AlarmError(`Alarms can be set at most ${Math.round(this.maxLeadMs / DAY_MS)} days ahead`);
    if (this.alarms.length >= this.maxAlarms) throw new AlarmError(`At most ${this.maxAlarms} alarms can be set; remove one first`);
    const message = request.message.trim().slice(0, ALARM_MESSAGE_MAX_CHARS);
    if (!message) throw new AlarmError("The alarm message is empty");
    const label = request.label?.trim().slice(0, ALARM_LABEL_MAX_CHARS);
    const alarm: Alarm = {
      id: this.idFactory(),
      message,
      ...(label ? { label } : {}),
      fireAt: new Date(fireAtMs).toISOString(),
      state: "scheduled",
      createdAt: new Date(now).toISOString(),
    };
    this.alarms.push(alarm);
    await this.commit();
    logAgentd("alarm added", { alarmId: alarm.id, fireAt: alarm.fireAt });
    return { ...alarm };
  }

  async remove(alarmId: string): Promise<Alarm> {
    await this.ready;
    const index = this.alarms.findIndex((alarm) => alarm.id === alarmId);
    if (index < 0) throw new AlarmError(`Alarm not found: ${alarmId}`);
    const [removed] = this.alarms.splice(index, 1);
    await this.commit();
    logAgentd("alarm removed", { alarmId, state: removed!.state });
    return { ...removed! };
  }

  async snooze(alarmId: string, minutes: number): Promise<Alarm> {
    await this.ready;
    const alarm = this.alarms.find((candidate) => candidate.id === alarmId);
    if (!alarm) throw new AlarmError(`Alarm not found: ${alarmId}`);
    alarm.fireAt = new Date(this.now() + minutes * 60_000).toISOString();
    alarm.state = "scheduled";
    delete alarm.firedAt;
    await this.commit();
    logAgentd("alarm snoozed", { alarmId, minutes });
    return { ...alarm };
  }

  /** Resolves once every change so far is stored. */
  async flush(): Promise<void> {
    await this.writes;
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async load(): Promise<void> {
    try {
      const entries = await this.storage.read();
      this.alarms = (entries ?? []).flatMap((entry) => {
        const alarm = AlarmSchema.safeParse(entry);
        return alarm.success ? [alarm.data] : [];
      });
    } catch (error) {
      logAgentd("alarms read failed; starting empty", { error: error instanceof Error ? error.message : String(error) });
    }
    if (this.fireDue()) await this.commit();
    else { this.sort(); this.schedule(); }
  }

  /** Marks every due scheduled alarm as ringing, or missed when it is long overdue. True when any changed. */
  private fireDue(): boolean {
    const now = this.now();
    let changed = false;
    for (const alarm of this.alarms) {
      if (alarm.state !== "scheduled") continue;
      const fireAtMs = Date.parse(alarm.fireAt);
      if (fireAtMs > now) continue;
      alarm.state = now - fireAtMs > this.missedAfterMs ? "missed" : "ringing";
      alarm.firedAt = new Date(now).toISOString();
      logAgentd("alarm fired", { alarmId: alarm.id, state: alarm.state, lateMs: now - fireAtMs });
      changed = true;
    }
    return changed;
  }

  private sort(): void {
    this.alarms.sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt));
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.closed) return;
    const next = this.alarms
      .filter((alarm) => alarm.state === "scheduled")
      .reduce<number | undefined>((soonest, alarm) => {
        const at = Date.parse(alarm.fireAt);
        return soonest === undefined || at < soonest ? at : soonest;
      }, undefined);
    if (next === undefined) return;
    const delay = Math.min(Math.max(0, next - this.now()), this.checkIntervalMs);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.fireDue()) void this.commit();
      else this.schedule();
    }, delay);
    this.timer.unref?.();
  }

  private async commit(): Promise<void> {
    this.sort();
    this.schedule();
    const alarms = this.snapshot();
    for (const listener of this.listeners) listener(alarms);
    const write = this.writes.then(() => this.storage.write(alarms));
    this.writes = write.catch((error) => {
      logAgentd("alarms write failed", { error: error instanceof Error ? error.message : String(error) });
    });
    await this.writes;
  }
}
