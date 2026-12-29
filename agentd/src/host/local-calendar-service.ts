import { randomUUID } from "node:crypto";
import { LOCAL_CALENDAR_ID_PREFIX, type LocalCalendarChanges, type LocalCalendarDraft, type LocalCalendarEvent, type LocalCalendarTime } from "../domain/local-calendar.js";
import type { LocalCalendarErrorCode } from "./local-calendar-protocol.js";
import type { LocalCalendarRange, LocalCalendarStore } from "./local-calendar-store.js";

export class LocalCalendarError extends Error {
  constructor(readonly code: LocalCalendarErrorCode, message: string) {
    super(message);
  }
}

/** One session connection that registered `localCalendar`. */
export interface LocalCalendarClient {
  sendLocalCalendarChanged(): void;
}

export interface LocalCalendarServiceOptions {
  store: LocalCalendarStore;
  now?: () => number;
  idFactory?: () => string;
}

/**
 * The calendar events the user keeps in Picky: their one writer. Every step is one short synchronous statement, so commands cannot
 * interleave and need no queue. It sends nothing anywhere but to the clients of this Mac's Host.
 */
export class LocalCalendarService {
  private readonly clients = new Set<LocalCalendarClient>();
  private readonly now: () => number;
  private readonly idFactory: () => string;

  constructor(private readonly options: LocalCalendarServiceOptions) {
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? (() => `${LOCAL_CALENDAR_ID_PREFIX}${randomUUID()}`);
  }

  attach(client: LocalCalendarClient): void {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    client.sendLocalCalendarChanged();
  }

  detach(client: LocalCalendarClient): void {
    this.clients.delete(client);
  }

  list(range: LocalCalendarRange): LocalCalendarEvent[] {
    if (!(range.to > range.from) || range.lastDay < range.firstDay) throw new LocalCalendarError("localCalendarInvalid", "The range must end after it starts.");
    return this.options.store.list(range);
  }

  get(id: string): LocalCalendarEvent {
    const event = this.options.store.get(id);
    if (!event) throw new LocalCalendarError("localCalendarNotFound", `Picky has no calendar event ${id}.`);
    return event;
  }

  /** With the id of an event that is there already, the add was sent before: that event becomes what the draft says now. */
  add(draft: LocalCalendarDraft, id: string = this.idFactory()): LocalCalendarEvent {
    const now = new Date(this.now()).toISOString();
    return this.save({ id, title: draft.title, time: draft.time, ...texts(draft), createdAt: this.options.store.get(id)?.createdAt ?? now, updatedAt: now });
  }

  update(id: string, changes: LocalCalendarChanges): LocalCalendarEvent {
    const { location, notes, ...current } = this.get(id);
    return this.save({
      ...current,
      ...(changes.title !== undefined ? { title: changes.title } : {}),
      ...(changes.time !== undefined ? { time: changes.time } : {}),
      ...texts({ location: changes.location ?? location, notes: changes.notes ?? notes }),
      updatedAt: new Date(this.now()).toISOString(),
    });
  }

  remove(id: string): void {
    if (!this.options.store.remove(id)) throw new LocalCalendarError("localCalendarNotFound", `Picky has no calendar event ${id}.`);
    this.changed();
  }

  private save(event: LocalCalendarEvent): LocalCalendarEvent {
    checkTime(event.time);
    this.options.store.save(event);
    this.changed();
    return this.get(event.id);
  }

  private changed(): void {
    for (const client of this.clients) client.sendLocalCalendarChanged();
  }
}

/** The place and note without surrounding space; an empty one is none. */
function texts(from: { location?: string | undefined; notes?: string | undefined }): { location?: string; notes?: string } {
  const location = from.location?.trim();
  const notes = from.notes?.trim();
  return { ...(location ? { location } : {}), ...(notes ? { notes } : {}) };
}

function checkTime(time: LocalCalendarTime): void {
  if (time.allDay ? time.lastDay < time.firstDay : Date.parse(time.end) <= Date.parse(time.start)) {
    throw new LocalCalendarError("localCalendarInvalid", time.allDay ? "The last day must not be before the first day." : "The event must end after it starts.");
  }
}
