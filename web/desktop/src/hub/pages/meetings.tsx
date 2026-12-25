import "@ui/hub/meetings/meetings.css";
import type { JSX } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import { MeetingsPage } from "@ui/hub/meetings/MeetingsPage";
import type { BriefingPostState, MeetingFailure, MeetingsActions, MeetingsData, RememberedTalk } from "@ui/hub/meetings/types";
import { isDockVisible } from "@ui/hub/model/dock-control";
import type { HubPageProps } from "@ui/hub/shell/registry";
import type { CommandArgs, CommandName, MeetingChanges } from "../../../../client-core/src/page/protocol";
import type { HubHost, HubPageModule } from "../host";
import { changeSetting, copyText, sayFailure, useWhole, valueOf } from "../shared/home";
import { dockVisibility } from "../sidebar";
import { meetingPlayback } from "../shared/meeting-playback";
import { personaSeeds } from "../shared/persona-seeds";
import { useTopic } from "../topics";

/**
 * The display a meeting's card opens on while none is open (`PickyMeetingCardAnchor.openingDisplay`): the one the Hub is on, where the pointer just pressed,
 * if its dock shows, else the first with a dock that shows. Undefined while no dock does.
 */
function cardDisplay({ shell, settings }: HubHost): string | undefined {
  const visibility = dockVisibility(settings.peek());
  const shown = shell.displays.peek().map(({ id }) => id).filter((id) => isDockVisible(visibility, id)).sort((one, other) => Number(one) - Number(other));
  const own = shell.display.peek();
  return own !== undefined && shown.includes(own) ? own : shown[0];
}

type Selected = { id: string | undefined; set: (id: string | undefined) => void };

function actionsOf(host: HubHost, select: Selected["set"], isLive: (sessionId: string) => boolean, elapsedMs: (id: string) => number | undefined): MeetingsActions {
  const { source } = host;
  const change = async <N extends keyof MeetingChanges & CommandName>(name: N, args: CommandArgs<N>): Promise<void> => void await valueOf(source.command(name, args));
  const quietly = <N extends CommandName>(name: N, args: CommandArgs<N>): void => void sayFailure(host, source.command(name, args));
  const needsApp = (): void => host.say(t("desktop.hub.needsApp"));
  return {
    select,
    // One that fails leaves the meeting unread, and the next look at it asks again.
    markNotesRead: (meetingId) => void source.command("meeting.markNotesRead", { meetingId }),
    conversationNotesSeen: (meetingId) => void source.command("meetingDesk.notesSeen", { meetingId }),
    openMeetingCard: (meetingId) => {
      const opensOn = cardDisplay(host);
      void source.command("meetingDesk.openCard", { meetingId, ...(opensOn === undefined ? {} : { opensOn }) });
    },
    liveElapsedMs: elapsedMs,
    search: async (query) => (await valueOf(source.command("meeting.search", { query }))).hits,
    transcript: async (meetingId, runId) => (await valueOf(source.command("meeting.transcript", { meetingId, ...(runId === undefined ? {} : { runId }) }))).segments,
    calendarEvents: (from, to) => valueOf(source.command("calendar.events", { from, to })),
    changeSettings: (part) => quietly("meeting.changeSettings", part),

    chooseFiles: async () => {
      const outcome = await source.command("meeting.chooseFiles", {});
      if (!outcome.ok) needsApp();
      return outcome.ok ? outcome.value.paths : [];
    },
    droppedPaths: (files) => {
      const paths = files.map((file) => host.shell.pathOf?.(file)).filter((path) => path !== undefined);
      if (paths.length === files.length) return paths;
      needsApp();
      return undefined;
    },
    inspectFile: (path) => valueOf(source.command("meeting.inspectFile", { path })),
    importFile: async (path, options) => {
      const { meetingId, duplicate } = await valueOf(source.command("meeting.importFile", { path, ...options } as CommandArgs<"meeting.importFile">));
      return { meetingId, isDuplicate: duplicate };
    },

    edit: (meetingId, part) => change("meeting.edit", { meetingId, ...part }),
    retranscribe: (meetingId, transcriber) => change("meeting.retranscribe", { meetingId, transcriber }),
    useTranscript: (meetingId, runId) => change("meeting.useTranscript", { meetingId, runId }),
    summarize: (meetingId) => change("meeting.summarize", { meetingId }),
    summarizeScheduled: async (meetingId) => {
      const { meeting } = await valueOf(source.command("meeting.summarize", { meetingId, scheduledOnly: true }));
      if (!meeting) throw { code: "meetingNotFound" } satisfies MeetingFailure;
      return meeting.status;
    },
    nameVoice: (meetingId, { isMe, ...voice }) => change("meeting.nameVoice", { meetingId, ...voice, me: isMe }),
    setContext: (meetingId, text) => change("meeting.setContext", { meetingId, text }),
    setMemo: (meetingId, text, base) => change("meeting.setMemo", { meetingId, text, base: base ?? "" }),
    addMaterial: (meetingId, content) => change("meeting.addMaterial", { meetingId, content }),
    removeMaterial: (meetingId, materialId) => change("meeting.removeMaterial", { meetingId, materialId }),
    rereadMaterial: (meetingId, materialId) => change("meeting.rereadMaterial", { meetingId, materialId }),
    setMaterialText: (meetingId, materialId, text) => change("meeting.setMaterialText", { meetingId, materialId, text }),
    setActionDone: (meetingId, number, done) => change("meeting.setActionDone", { meetingId, number, done }),
    removeAction: (meetingId, number) => change("meeting.removeAction", { meetingId, number }),
    handOff: (meetingId, numbers, cwd) => change("meeting.handOff", { meetingId, numbers, mode: "group", ...(cwd === undefined ? {} : { cwd }) }),
    linkEvent: (meetingId, event) => change("meeting.linkEvent", { meetingId, event } as CommandArgs<"meeting.linkEvent">),
    unlinkEvent: (meetingId) => change("meeting.unlinkEvent", { meetingId }),
    startRecording: (meetingId) => change("meeting.startRecording", { meetingId }),
    setAutoRecord: (meetingId, on) => change("meeting.setAutoRecord", { meetingId, on }),
    // "Prepare now": it arrives as soon as it is written.
    prepareBriefing: (meetingId) => change("meeting.writeBriefing", { meetingId, deliverAt: new Date().toISOString() }),
    delete: (meetingId) => change("meeting.delete", { meetingId }),
    deleteAudio: (meetingId) => change("meeting.deleteAudio", { meetingId }),
    excludeSeries: (seriesRef, title) => change("meeting.setSeriesExcluded", { seriesRef, excluded: true, title }),
    startVirtual: async ({ context, persona, ...options }) => {
      const started = await valueOf(source.command("meeting.startVirtual", {
        ...options, ...(context === undefined ? {} : { contextText: context }), ...(persona ? { persona: { opens: "persona", feedback: "", ...persona } } : {}),
      }));
      return { meetingId: started.meeting!.meetingId };
    },
    continueVirtual: (meetingId) => change("meeting.continueVirtual", { meetingId }),
    savePersona: (persona, personaId) => change("meeting.savePersona", { persona: { opens: "persona", feedback: "", ...persona }, ...(personaId === undefined ? {} : { personaId }) }),
    deletePersona: (personaId) => change("meeting.deletePersona", { personaId }),
    remember: ({ personaId, mode }) => void changeSetting(host, ["virtualMeeting"], { ...(personaId === undefined ? {} : { personaID: personaId }), mode }),
    ask: async (meeting, text) => void await valueOf(source.command("main.send", { text, meeting })),

    openPickle: (id) => void host.openPickle(id),
    canOpenPickle: isLive,
    copyText: (text) => void copyText(host, text),
    openLink: host.openLink,
    chooseFolder: async () => {
      const outcome = await source.command("shell.chooseFolder", {});
      if (!outcome.ok) needsApp();
      return outcome.ok ? outcome.value.path ?? undefined : undefined;
    },
    folders: {
      exist: async (cwds) => {
        const outcome = await source.command("folders.exist", { cwds });
        return outcome.ok ? outcome.value.exist : {};
      },
      pin: (cwd) => quietly("folders.pin", { cwd }), unpin: (cwd) => quietly("folders.unpin", { cwd }), reorder: (cwds) => quietly("folders.reorderPinned", { cwds }),
      removeRecent: (cwd) => quietly("folders.removeRecent", { cwd }), forgetFrequent: (cwd) => quietly("folders.forgetFrequent", { cwd }),
    },
  };
}

function rememberedTalk(value: unknown): RememberedTalk {
  const { personaID, mode = "pushToTalk" } = (value ?? {}) as { personaID?: string; mode?: RememberedTalk["mode"] };
  return { mode, ...(personaID === undefined ? {} : { personaId: personaID }) };
}

function Meetings({ host, ...props }: HubPageProps & { host: HubHost }): JSX.Element {
  const [selected, setSelected] = useState<string>();
  const whole = useWhole(host, "meetings");
  const isLoaded = whole?.state.loaded === true;
  const opened = useTopic(host, `meeting/${selected ?? "none"}`);
  const dock = useTopic(host, "dock");
  const posts = useWhole(host, "mailbox")?.items;
  // A card is asked at the press, so the actions stay the same object.
  const rows = useMemo(() => ({ current: dock?.rows }), []);
  rows.current = dock?.rows;
  const recorder = useTopic(host, "meetingLive");
  const live = useMemo(() => ({ current: recorder?.live }), []);
  live.current = recorder?.live;
  const chosen = useMemo(() => ({ current: selected }), []);
  chosen.current = selected;
  const playback = useMemo(() => meetingPlayback(host.source, () => chosen.current), []);
  useEffect(() => playback.follow(), []);
  const actions = useMemo(() => actionsOf(host, setSelected, (id) => rows.current?.[id] !== undefined, (id) => (live.current?.meetingId === id ? live.current.elapsed * 1_000 : undefined)), []);
  const briefingPosts = useMemo(() => Object.fromEntries((posts ?? []).filter(({ source }) => source.kind === "meeting").map(({ id, state }): [string, BriefingPostState] => [id, state])), [posts]);
  useEffect(() => {
    const personas = isLoaded ? personaSeeds() : [];
    if (personas.length > 0) void host.source.command("meeting.seedPersonas", { personas });
  }, [isLoaded]);
  const data: MeetingsData = {
    meetings: isLoaded ? whole.items : undefined,
    ...(whole?.state.settings ? { settings: whole.state.settings } : {}),
    personas: whole?.state.personas ?? [],
    ...(selected !== undefined && opened?.availability === "ready" ? { detail: opened.meeting } : {}),
    briefingPosts,
    ...(dock ? { folders: dock.folders } : {}),
    remembered: rememberedTalk(host.settings.value?.values.virtualMeeting),
    // The helper hears the end of speech by itself.
    hasHandsFree: recorder?.canRecord === true,
  };
  return <MeetingsPage {...props} data={data} actions={actions} playback={playback.port} />;
}

export const page: HubPageModule = (host) => ({ component: (props) => <Meetings {...props} host={host} />, ownsScrolling: true });
