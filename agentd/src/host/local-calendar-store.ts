import type { LocalCalendarEvent, LocalCalendarTime } from "../domain/local-calendar.js";
import type { PickyDatabase } from "./picky-db.js";

type SqlRow = Record<string, unknown>;

export interface LocalCalendarRange {
  /** Epoch milliseconds, for timed events; `to` is excluded. */
  from: number;
  to: number;
  /** `YYYY-MM-DD`, both included, for all-day events. */
  firstDay: string;
  lastDay: string;
}

const iso = (value: unknown): string => new Date(Number(value)).toISOString();

function fromRow(row: SqlRow): LocalCalendarEvent {
  const time: LocalCalendarTime = row.all_day === 1
    ? { allDay: true, firstDay: String(row.first_day), lastDay: String(row.last_day) }
    : { allDay: false, start: iso(row.start_at), end: iso(row.end_at) };
  return {
    id: String(row.id),
    title: String(row.title),
    time,
    ...(typeof row.location === "string" ? { location: row.location } : {}),
    ...(typeof row.notes === "string" ? { notes: row.notes } : {}),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** The rows of `local_calendar_events` in `picky.db`. `LocalCalendarService` is their one writer and checks what it writes. */
export class LocalCalendarStore {
  constructor(private readonly database: PickyDatabase) {}

  get(id: string): LocalCalendarEvent | undefined {
    const row = this.database.db.prepare("SELECT * FROM local_calendar_events WHERE id = ?").get(id);
    return row ? fromRow(row) : undefined;
  }

  list(range: LocalCalendarRange): LocalCalendarEvent[] {
    return this.database.db.prepare(`
      SELECT * FROM local_calendar_events
      WHERE (all_day = 0 AND start_at < ? AND end_at > ?) OR (all_day = 1 AND first_day <= ? AND last_day >= ?)
      ORDER BY all_day DESC, first_day, start_at, title, id
    `).all(range.to, range.from, range.lastDay, range.firstDay).map(fromRow);
  }

  save(event: LocalCalendarEvent): void {
    const { time } = event;
    this.database.db.prepare(`
      INSERT OR REPLACE INTO local_calendar_events (id, title, all_day, start_at, end_at, first_day, last_day, location, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id, event.title, time.allDay ? 1 : 0,
      time.allDay ? null : Date.parse(time.start), time.allDay ? null : Date.parse(time.end),
      time.allDay ? time.firstDay : null, time.allDay ? time.lastDay : null,
      event.location ?? null, event.notes ?? null, Date.parse(event.createdAt), Date.parse(event.updatedAt),
    );
  }

  /** Whether there was such an event. */
  remove(id: string): boolean {
    return Number(this.database.db.prepare("DELETE FROM local_calendar_events WHERE id = ?").run(id).changes) > 0;
  }
}
