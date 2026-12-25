import "@ui/hub/calendar/calendar.css";
import type { JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import { CalendarPage } from "@ui/hub/calendar/CalendarPage";
import type { Span } from "@ui/hub/calendar/model/days";
import { askListing, emptyListing, takeListing, type Listing } from "@ui/hub/calendar/model/listing";
import { deletionFailureText } from "@ui/hub/calendar/model/recovery";
import type { CalendarActions, CalendarData, CalendarEvent, CalendarMeeting, RecoveryState } from "@ui/hub/calendar/model/types";
import { meetingEvent } from "@ui/hub/meetings/model/editing";
import { errorMessage } from "@ui/hub/meetings/model/failure";
import type { HubPageProps } from "@ui/hub/shell/registry";
import type { MeetingSummary } from "@src/domain/meeting";
import type { CommandArgs, CommandValue } from "../../../../client-core/src/page/protocol";
import type { HubHost, HubPageModule } from "../host";
import { calendarJobs, createJobFolder, readInstructions, readRuns, type PeriodRuns } from "../shared/cron-jobs";
import { copyText, failureText, useWhole, valueOf } from "../shared/home";
import { useTopic } from "../topics";
import { postMeeting } from "./inbox";

type HostEvent = CommandValue<"calendar.events">["events"][number];
const ms = (text: string): number => Date.parse(text);

export function calendarMeeting(meeting: MeetingSummary): CalendarMeeting {
  const { id, source, startedAt, endedAt, durationMs, attendees, actionCounts } = meeting;
  return {
    ...postMeeting(meeting), id, source, people: attendees.map(({ name }) => name), actionCounts,
    ...(startedAt === undefined ? {} : { startedAt: ms(startedAt) }), ...(endedAt === undefined ? {} : { endedAt: ms(endedAt) }), ...(durationMs === undefined ? {} : { durationMs }),
  };
}
export function calendarEvent({ ref, title, start, end, allDay, status, attendees, location, conferenceUrl, seriesRef, seriesExcluded }: HostEvent): CalendarEvent {
  return {
    ref, title: title || t("hub.calendar.event.untitled"), start: ms(start), allDay, status, attendees,
    ...(end === undefined ? {} : { end: ms(end) }), ...(location === undefined ? {} : { location }), ...(conferenceUrl === undefined ? {} : { conferenceUrl }),
    ...(seriesRef === undefined ? {} : { seriesRef }), ...(seriesExcluded === undefined ? {} : { seriesExcluded }),
  };
}

const without = <Value,>(record: Readonly<Record<string, Value>>, key: string): Record<string, Value> => {
  const { [key]: _, ...rest } = record;
  return rest;
};

function useCalendar(host: HubHost): { events: Pick<CalendarData, "events" | "google" | "busy" | "failures" | "recovery">; runs: PeriodRuns; reloadRuns: () => void; actions: CalendarActions; setRecording: (isRecording: boolean) => void } {
  const [listing, setListing] = useState<Listing>(() => emptyListing({ start: 0, end: 0 }));
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [recovery, setRecovery] = useState<Readonly<Record<string, RecoveryState>>>({});
  const [runs, setRuns] = useState<PeriodRuns>(new Map());
  const isRecording = useRef(false);
  const actions = useMemo((): CalendarActions & { reloadRuns(): void } => {
    const { source } = host;
    let now = listing;
    /** As the Host sent them: a plan and a recording take the whole event. */
    let sent = new Map<string, HostEvent>();
    const running = new Set<string>();
    const set = (next: Listing): void => setListing(now = next);
    let runsAsked = 0;
    const loadRuns = async (period: Span): Promise<void> => {
      const number = (runsAsked += 1);
      const read = await readRuns(host, period);
      if (read && number === runsAsked) setRuns(read);
    };
    const load = async (period: Span, isForced: boolean): Promise<void> => {
      if (isForced) void source.command("cron.refresh", {});
      void loadRuns(period);
      set(askListing(now, period, isForced));
      const request = { number: now.asked, period };
      const outcome = await source.command("calendar.events", { from: new Date(period.start).toISOString(), to: new Date(period.end).toISOString() });
      const before = now;
      const next = takeListing(now, request, !outcome.ok ? "failed" : outcome.value.state === "listed" ? { isConnected: true, events: outcome.value.events.map(calendarEvent) } : { isConnected: false });
      if (next === before) return;
      if (outcome.ok) sent = new Map(outcome.value.events.map((event) => [event.ref, event]));
      set(next);
    };
    /** One request at a time for an item, with its failure beside it. */
    const run = async (itemId: string, work: () => Promise<unknown>): Promise<void> => {
      if (running.has(itemId)) return;
      running.add(itemId);
      setBusy(new Set(running));
      setFailures((held) => without(held, itemId));
      try {
        await work();
      } catch (error) {
        setFailures((held) => ({ ...held, [itemId]: errorMessage(error) }));
      }
      running.delete(itemId);
      setBusy(new Set(running));
    };
    const hostEvent = ({ ref }: CalendarEvent): CommandArgs<"meeting.plan">["event"] => {
      const event = sent.get(ref);
      if (!event) throw { code: "meetingNotFound" };
      return meetingEvent(event) as CommandArgs<"meeting.plan">["event"];
    };
    const recover = (jobId: string, state: RecoveryState | undefined): void => setRecovery((held) => (state ? { ...held, [jobId]: state } : without(held, jobId)));
    const onMeeting = (id: string, work: () => Promise<unknown>): void => void run(`meeting:${id}`, work);
    const onEvent = (event: CalendarEvent, work: () => Promise<unknown>): void => void run(`event:${event.ref}`, work);
    const pending = (): void => host.say(t("desktop.hub.pagePending"));
    return {
      load: (period, isForced) => void load(period, isForced),
      reloadRuns: () => { if (now.period.end > now.period.start) void loadRuns(now.period); },
      installCron: pending, removeCronConflicts: pending,
      startRecording(target, switchRecording) {
        const switching = switchRecording || isRecording.current ? { switchRecording: true } : {};
        if ("meetingId" in target) onMeeting(target.meetingId, () => valueOf(source.command("meeting.startRecording", { meetingId: target.meetingId, ...switching })));
        else onEvent(target.event, async () => valueOf(source.command("meeting.startRecording", { event: hostEvent(target.event), ...switching })));
      },
      setAutoRecord: (meetingId, on) => onMeeting(meetingId, () => valueOf(source.command("meeting.setAutoRecord", { meetingId, on }))),
      planMeeting: (event) => onEvent(event, async () => valueOf(source.command("meeting.plan", { event: hostEvent(event) }))),
      openMeeting: (meetingId) => host.navigator.send({ type: "open", link: { kind: "meeting", target: { meetingId } } }),
      linkMeeting: (meetingId, event) => onMeeting(meetingId, async () => valueOf(source.command("meeting.linkEvent", { meetingId, event: hostEvent(event) }))),
      setSeriesExcluded: (itemId, seriesRef, excluded, title) => void run(itemId, async () => {
        await valueOf(source.command("meeting.setSeriesExcluded", { seriesRef, excluded, ...(excluded ? { title } : {}) }));
        await load(now.period, true);
      }),
      openLink: host.openLink,
      readInstructions: (jobId, ranAt) => readInstructions(host, jobId, ranAt),
      async askAboutJob(jobId, text) {
        recover(jobId, undefined);
        const outcome = await source.command("main.send", { text });
        if (!outcome.ok) recover(jobId, { kind: "failed", message: t("hub.calendar.blocked.askFailed", failureText(outcome.error)) });
        return outcome.ok;
      },
      createJobFolder: (jobId) => {
        recover(jobId, { kind: "working" });
        void createJobFolder(host, jobId).then((state) => recover(jobId, state));
      },
      async deleteJob(jobId) {
        recover(jobId, { kind: "working" });
        const outcome = await source.command("cron.remove", { jobId });
        if (outcome.ok) return recover(jobId, undefined);
        const { code, message, uncertain } = outcome.error;
        recover(jobId, { kind: "failed", message: deletionFailureText(uncertain || code === "notConnected" ? { kind: "noAnswer" } : { kind: "refused", code, detail: message }) });
      },
      copy: (text) => void copyText(host, text),
    };
  }, []);
  return { events: { events: listing.events, google: listing.google, busy, failures, recovery }, runs, reloadRuns: actions.reloadRuns, actions, setRecording: (value) => { isRecording.current = value; } };
}

function Calendar({ host, ...props }: HubPageProps & { host: HubHost }): JSX.Element {
  const { events, runs, reloadRuns, actions, setRecording } = useCalendar(host);
  const hosted = useWhole(host, "meetings")?.items;
  const meetings = useMemo(() => (hosted ?? []).map(calendarMeeting), [hosted]);
  const recording = meetings.find(({ status }) => status === "recording" || status === "paused");
  setRecording(recording !== undefined);
  const cron = useTopic(host, "cronJobs")?.snapshot;
  // A job that ran since has another entry in the past.
  useEffect(reloadRuns, [cron]);
  const jobs = useMemo(() => cron && calendarJobs(cron, runs), [cron, runs]);
  const data: CalendarData = {
    ...events, meetings, ...(recording ? { recording } : {}), cronFolder: cron?.folder ?? "",
    // Whether Cron is installed, busy or in conflict is the plugin list's to say. A Host that names its jobs has it.
    ...(jobs ? { cron: { isInstalled: true, isBusy: false, conflicts: [], canRemoveConflicts: false }, jobs } : {}),
  };
  return <CalendarPage {...props} data={data} actions={actions} />;
}

export const page: HubPageModule = (host) => ({ component: (props) => <Calendar {...props} host={host} /> });
