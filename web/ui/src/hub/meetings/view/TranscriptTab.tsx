/** The Transcript tab: find, the player, the lines with who said them, and which transcript is shown (`PickyHubMeetingTranscriptView`). */
import { computed } from "@preact/signals";
import type { JSX } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { hubTokens } from "../../../desktop/tokens/hub";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { px } from "../../components/environment";
import { HubFramedField } from "../../components/fields";
import { HubMenuPicker } from "../../components/menus";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { MENU_WIDTH } from "../../constants";
import { transcriberName } from "../../settings/model/meetings";
import { useMeetings, useSelected } from "../context";
import { canSummarizeAgain, hasAudio, isCapturing } from "../model/detail";
import { clockSample, timeOfDay } from "../model/format";
import { actionTags, finishedRuns, hasUnnamedVoice, hitMarks, lineAt, listedSegments, longestPosition, matchCount, namingRewritesNotes, openRun, shownRun, unclearCount, voiceNameChoices, voiceNameOf } from "../model/transcript";
import { isVirtual } from "../model/virtual";
import type { MeetingSegment, MeetingTranscriptRun } from "../types";
import { Line, scrollToLine } from "./Line";
import { RewritingLine } from "./NotesTab";
import { PlayerBar } from "./Player";

type Loaded = { state: "loading" | "failed" } | { state: "loaded"; runId: string | undefined; segments: readonly MeetingSegment[] };

/** Asks for the shown run's lines, again whenever the meeting changed. Lines of the same run stay meanwhile. */
function useLines(run: MeetingTranscriptRun | undefined): [Loaded, retry: () => void] {
  const { actions } = useMeetings();
  const { meeting } = useSelected();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (meeting.status === "planned" || isCapturing(meeting)) return setLoaded({ state: "loaded", runId: run?.id, segments: [] });
    let isCurrent = true;
    setLoaded((before) => (before.state === "loaded" && before.runId === run?.id ? before : { state: "loading" }));
    actions.transcript(meeting.id, run?.id).then(
      (segments) => { if (isCurrent) setLoaded({ state: "loaded", runId: run?.id, segments }); },
      () => { if (isCurrent) setLoaded({ state: "failed" }); },
    );
    return () => { isCurrent = false; };
  }, [run?.id, meeting.updatedAt, tries]);
  return [loaded, () => setTries((count) => count + 1)];
}

function RunStatus({ runs }: { runs: readonly MeetingTranscriptRun[] }): JSX.Element | null {
  const run = openRun(runs);
  if (!run) return null;
  const name = transcriberName(run.transcriber);
  if (run.state === "failed") return <HubInlineStatus tone="warning" message={t("hub.meetings.transcript.failed", name)} />;
  return <p class="hm-working" role="status"><Spinner size={14} />{t("hub.meetings.transcript.running", name)}</p>;
}

/** Which finished transcript is on screen, and making it the meeting's. */
function Footer({ run, runs, onPick }: { run: MeetingTranscriptRun | undefined; runs: readonly MeetingTranscriptRun[]; onPick: (id: string) => void }): JSX.Element {
  const { actions, attempt, busy, isCompact } = useMeetings();
  const { meeting, summarizeAgain } = useSelected();
  const finished = finishedRuns(runs);
  const label = t("hub.meetings.transcript.shown");
  const title = (one: MeetingTranscriptRun): string => [transcriberName(one.transcriber), timeOfDay(one.finishedAt ?? one.createdAt), one.id === meeting.visibleRunId && t("hub.meetings.transcript.inUse")].filter(Boolean).join(" \u00b7 ");
  const isSummarizing = meeting.status === "summarizing";
  return (
    <footer class="hm-transcript-footer">
      {finished.length > 1 && <div class="hm-run"><span>{label}</span><HubMenuPicker label={label} width={isCompact ? 170 : MENU_WIDTH.model} value={run?.id} options={finished.map((one) => ({ value: one.id as string | undefined, title: title(one) }))} onChange={(id) => onPick(id!)} /></div>}
      {run && run.id !== meeting.visibleRunId ? <HubButton title={t("hub.meetings.transcript.use")} role="secondary" icon="checkmark" isBusy={busy.has("useTranscript")} onPress={() => void attempt("useTranscript", () => actions.useTranscript(meeting.id, run.id))} />
        // The notes are written from the transcript in use, so only that one offers it.
        : (canSummarizeAgain(meeting) || isSummarizing) && <HubButton title={t("hub.meetings.context.resummarize")} role="secondary" icon="text.badge.checkmark" isBusy={busy.has("retry") || isSummarizing} onPress={summarizeAgain} />}
    </footer>
  );
}

export function TranscriptTab(): JSX.Element {
  const { playback, isCompact, actions } = useMeetings();
  const { meeting, detail, focus, focusTaken, isRewriting, nameVoice, leftTranscript } = useSelected();
  const runs = detail?.runs ?? [];
  const [picked, setPicked] = useState<string>();
  const run = shownRun(runs, picked, meeting.visibleRunId);
  const [loaded, retry] = useLines(run);
  const [query, setQuery] = useState("");
  const [showsUnclear, setShowsUnclear] = useState(false);
  /** The time a link or a hit points at, until its lines are here. */
  const [pending, setPending] = useState<{ startMs: number; runId?: string }>();
  const [target, setTarget] = useState<number>();
  const lines = useRef<HTMLDivElement>(null);
  const didName = useRef(false);

  const all = loaded.state === "loaded" ? loaded.segments : [];
  const segments = useMemo(() => listedSegments(all, showsUnclear), [all, showsUnclear]);
  const tags = useMemo(() => actionTags(segments, detail?.actions ?? []), [segments, detail?.actions]);
  const unclear = unclearCount(all);
  const longest = longestPosition(meeting.durationMs, segments);

  // Only what the lines need of the player, so a tick of its clock draws the bar alone.
  const isReady = useMemo(() => computed(() => playback.state.value.isReady), [playback]).value;
  const length = useMemo(() => computed(() => playback.state.value.durationMs), [playback]).value;
  const marks = useMemo(() => hitMarks(segments, query, length), [segments, query, length]);
  const paths = hasAudio(meeting, detail) ? detail!.audio.map(({ path }) => path) : [];
  useEffect(() => playback.load(paths), [paths.join("\n")]);
  const leave = useRef(leftTranscript);
  leave.current = leftTranscript;
  useEffect(() => () => {
    playback.stop();
    if (didName.current) leave.current();
  }, []);

  useEffect(() => {
    if (!focus) return;
    if (focus.runId !== undefined && runs.some(({ id }) => id === focus.runId)) setPicked(focus.runId);
    setQuery(focus.query);
    setPending({ startMs: focus.startMs, ...(focus.runId === undefined ? {} : { runId: focus.runId }) });
    focusTaken();
  }, [focus]);
  useEffect(() => {
    if (!pending || loaded.state !== "loaded" || loaded.segments.length === 0) return;
    if (pending.runId !== undefined && loaded.runId !== pending.runId && runs.some(({ id }) => id === pending.runId)) return;
    setPending(undefined);
    setTarget(lineAt(segments, pending.startMs));
  }, [pending, loaded]);
  useEffect(() => { if (target !== undefined) return scrollToLine(lines.current!, target); }, [target]);
  useEffect(() => setTarget(undefined), [showsUnclear]);

  // Two voices of a conversation have their names from the start. Voices are named on the lines of a finished run only.
  const namingRun = !isVirtual(meeting) && run?.state === "done" && loaded.state === "loaded" && loaded.runId === run.id ? run : undefined;
  const choices = useMemo(() => voiceNameChoices(meeting.attendees), [meeting.attendees]);
  const name = useRef<(voice: number, given: string | undefined, isMe: boolean) => void>(undefined);
  name.current = (voice, given, isMe) => {
    didName.current = true;
    nameVoice(namingRun!.id, voice, given, isMe);
  };
  const onName = useCallback((voice: number, given: string | undefined, isMe: boolean) => name.current!(voice, given, isMe), []);
  const notice = isRewriting && meeting.status !== "summarizing" ? "hub.meetings.speaker.pending" : !isRewriting && namingRun && hasUnnamedVoice(all, namingRun) ? "hub.meetings.speaker.hint" : undefined;
  return (
    <div class="hm-transcript">
      <div class="hm-find">
        <HubFramedField label={t("hub.meetings.transcript.find")} placeholder={t("hub.meetings.transcript.find")} icon="magnifyingglass" iconSize={11} value={query} onInput={setQuery}>
          {loaded.state === "loaded" && query.trim() !== "" && <span class="hm-matches" role="status">{t("hub.meetings.transcript.matches", matchCount(segments, query))}</span>}
        </HubFramedField>
        {unclear > 0 && (
          <span class="hm-unclear" title={t("hub.meetings.transcript.unclear.help")}>
            <Icon name="questionmark.circle" size={11} /><strong>{t("hub.meetings.transcript.unclear.toggle")}</strong><span>{t("hub.meetings.transcript.unclear.count", unclear)}</span>
            <HubSwitch size="mini" label={t("hub.meetings.transcript.unclear.toggle")} hint={t("hub.meetings.transcript.unclear.count", unclear)} isOn={showsUnclear} onChange={setShowsUnclear} />
          </span>
        )}
      </div>
      {paths.length > 0 && <PlayerBar playback={playback} marks={marks} />}
      <RunStatus runs={runs} />
      {isRewriting && meeting.status === "summarizing" && <RewritingLine />}
      {notice && <p class="hm-speaker-notice"><Icon name="info.circle" size={11} />{t(notice)}</p>}
      <div class="hm-lines" ref={lines} data-stacked={isCompact || isVirtual(meeting) || undefined} style={{ "--hm-clock": JSON.stringify(clockSample(longest)), "--hm-find-least": px(hubTokens.meetingTranscript.narrowestFindField) }}>
        {loaded.state === "loading" && <p class="hm-working hb-tone-tertiary" role="status"><Spinner size={14} />{t("hub.meetings.transcript.loading")}</p>}
        {loaded.state === "failed" && <HubInlineStatus tone="error" message={t("hub.meetings.transcript.loadFailed")} action={{ title: t("hub.meetings.transcript.retry"), onPress: retry }} />}
        {/* Lines that are all unclear are lines: the switch above has them. */}
        {loaded.state === "loaded" && all.length === 0 && <p class="hm-empty-note">{t("hub.meetings.transcript.none")}</p>}
        {segments.map((segment, index) => (
          <Line
            key={index} segment={segment} meetingId={meeting.id} query={query} longest={longest} tags={tags.get(index)} isTarget={index === target} voiceName={voiceNameOf(run, segment.voice)} choices={choices}
            canName={namingRun !== undefined} rewritesNotes={namingRun !== undefined && namingRewritesNotes(meeting, namingRun.id)} canSeek={isReady} playback={playback} actions={actions} onName={onName}
          />
        ))}
      </div>
      <Footer run={run} runs={runs} onPick={setPicked} />
    </div>
  );
}
