import type { CalendarEvent, MeetingExcludedSeries } from "../domain/meeting.js";
import { MeetingError } from "./meeting-error.js";
import type { CalendarListing } from "./meeting-planning.js";
import type { MeetingCommand } from "./meeting-protocol.js";
import type { MeetingRecord, MeetingStore } from "./meeting-store.js";

/** A calendar listing with the occurrences of excluded series marked. */
export interface MarkedCalendarListing {
  state: CalendarListing["state"];
  events: Array<CalendarEvent & { seriesExcluded?: boolean }>;
}

export interface MeetingSeriesPort {
  now(): number;
  /** The meeting a command names, or a `meetingNotFound` rejection. */
  resolve(reference: string): MeetingRecord;
  /** Deletes a planned meeting with its briefing, without dismissing its event. */
  remove(record: MeetingRecord): Promise<void>;
  /** Reads the calendar at the next clock check. */
  syncSoon(): void;
  log(event: string, fields: Record<string, string | number>): void;
}

/**
 * The recurring events the user took out of meeting mode (2026-11-17, docs/meeting-mode-plan.md 4.1.3). The calendar sync asks the
 * store before it plans an occurrence; this is what the commands do. It runs inside the meeting service's line of changes.
 */
export class MeetingSeriesExclusions {
  constructor(private readonly store: MeetingStore, private readonly port: MeetingSeriesPort) {}

  list(): MeetingExcludedSeries[] {
    return this.store.excludedSeries().map((series) => ({ ref: series.ref, title: series.title, excludedAt: new Date(series.excludedAt).toISOString() }));
  }

  /** The listing is answered from memory for a minute, so the marks are put on when it is answered: an exclusion shows at once. */
  mark(listing: CalendarListing): MarkedCalendarListing {
    const excluded = new Set(this.store.excludedSeries().map((series) => series.ref));
    if (excluded.size === 0) return listing;
    return { state: listing.state, events: listing.events.map((event) => (event.seriesRef !== undefined && excluded.has(event.seriesRef) ? { ...event, seriesExcluded: true } : event)) };
  }

  /**
   * `setMeetingSeriesExcluded`. Excluding removes the series' planned meetings with their briefings (not dismissed: the exclusion itself
   * keeps the sync from planning them); a meeting that was recorded keeps its record. Taking it back reads the calendar at the next check.
   */
  async set(command: Extract<MeetingCommand, { type: "setMeetingSeriesExcluded" }>): Promise<MeetingExcludedSeries[]> {
    const named = command.meetingId !== undefined ? this.store.getEvent(this.port.resolve(command.meetingId).id) : undefined;
    const ref = command.seriesRef ?? named?.seriesRef;
    if (ref === undefined) {
      throw new MeetingError("meetingInvalid", command.meetingId !== undefined ? "The meeting's event does not repeat, so there is no series to exclude." : "Name the series with seriesRef or meetingId.");
    }
    if (command.excluded) {
      const planned = this.store.plannedInSeries(ref);
      const title = (command.title ?? named?.title ?? (planned[0] ? this.store.getEvent(planned[0].id)?.title : undefined) ?? "").replace(/\s+/g, " ").trim();
      this.store.excludeSeries(ref, title, this.port.now());
      for (const record of planned) await this.port.remove(record);
      this.port.log("meeting series excluded", { seriesRef: ref, removed: planned.length });
    } else {
      this.store.includeSeries(ref);
      this.port.syncSoon();
      this.port.log("meeting series included", { seriesRef: ref });
    }
    return this.list();
  }
}
