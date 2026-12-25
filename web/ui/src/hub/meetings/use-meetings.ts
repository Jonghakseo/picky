/** What the page itself holds: which meeting and tab, the search, what runs, and the line above the list. */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ModalHost } from "../model/modal-host";
import type { HubNavigator } from "../model/navigator";
import { takeRequest } from "../shell/registry";
import { t } from "../../i18n";
import { SEARCH_PAUSE_MS } from "./constants";
import type { BusyKey, DetailTab, MeetingsContext, Search, TranscriptFocus } from "./context";
import { errorMessage } from "./model/failure";
import { documentSaved, materialsChanged, meetingSelected, NO_FOLLOW_UP, settled, type FollowUp } from "./model/follow-up";
import { briefingOf, hasUnreadNotes, sections } from "./model/list";
import type { MeetingDetail, MeetingsActions, MeetingsData, MeetingSummary, PlaybackPort } from "./types";

export interface Notice {
  tone: "error" | "neutral";
  message: string;
}

export interface PageOptions {
  isActive: boolean;
  isCompact: boolean;
  navigator: HubNavigator;
  modals: ModalHost;
  data: MeetingsData;
  actions: MeetingsActions;
  playback: PlaybackPort;
}

/** Results of the newest query only, asked for after a pause in the typing. */
function useSearch(actions: MeetingsActions): Search {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Pick<Search, "phase" | "hits">>({ phase: "idle", hits: [] });
  const query = text.trim();
  useEffect(() => {
    if (query === "") return setResult({ phase: "idle", hits: [] });
    setResult({ phase: "loading", hits: [] });
    let isCurrent = true;
    const timer = setTimeout(() => {
      actions.search(query).then((hits) => { if (isCurrent) setResult({ phase: "done", hits }); }, () => { if (isCurrent) setResult({ phase: "failed", hits: [] }); });
    }, SEARCH_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [query]);
  // Between a key and its effect the last query's results are not this one's.
  return { text, setText, ...result, ...(query !== "" && result.phase === "idle" ? { phase: "loading" as const } : {}) };
}

export function useMeetingsPage({ isActive, isCompact, navigator, modals, data, actions, playback }: PageOptions) {
  const [selectedId, setSelectedId] = useState<string>();
  const [tab, setTab] = useState<DetailTab>("notes");
  const [focus, setFocus] = useState<TranscriptFocus>();
  const [renamingId, setRenamingId] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState<ReadonlySet<BusyKey>>(new Set());
  const [followUp, setFollowUp] = useState<FollowUp>(NO_FOLLOW_UP);
  const search = useSearch(actions);
  const { meetings } = data;
  const selected = meetings?.find(({ id }) => id === selectedId);
  const detail = data.detail?.id === selectedId ? data.detail : undefined;
  /** What a command finds when it is answered. */
  const latest = useRef(data);
  latest.current = data;

  /** A meeting opens on its notes, not on the tab the last one was left on. */
  const select = (id: string | undefined, next: DetailTab = "notes", line?: TranscriptFocus): void => {
    if (id !== selectedId) {
      setFollowUp(meetingSelected);
      actions.select(id);
    }
    if (id !== renamingId) setRenamingId(undefined);
    setSelectedId(id);
    setTab(next);
    setFocus(line);
  };

  const attempt = async (key: BusyKey | undefined, work: () => Promise<unknown>): Promise<boolean> => {
    if (key) setBusy((held) => new Set([...held, key]));
    setNotice(undefined);
    try {
      await work();
      return true;
    } catch (error) {
      setNotice({ tone: "error", message: errorMessage(error) });
      return false;
    } finally {
      if (key) setBusy((held) => new Set([...held].filter((one) => one !== key)));
    }
  };

  // Only a page on screen selects by itself. A link comes first, and waits for the first list.
  const { requests: { meetings: request } } = navigator.state.value;
  useEffect(() => {
    if (!isActive) return;
    const target = request?.target;
    if (request && (!target || meetings)) {
      takeRequest(navigator, "meetings");
      if (target && meetings!.some(({ id }) => id === target.meetingId)) {
        const { meetingId, atMs } = target;
        return atMs === undefined ? select(meetingId) : select(meetingId, "transcript", { startMs: atMs, query: "" });
      }
      if (target) setNotice({ tone: "error", message: t("hub.meetings.error.notFound") });
    }
    if (meetings && !selected) select(sections(meetings, Date.now())[0]?.meetings[0]?.id);
  }, [isActive, request, meetings]);

  const unread = isActive && selected && hasUnreadNotes(selected) ? selected.id : undefined;
  useEffect(() => { if (unread !== undefined) actions.markNotesRead(unread); }, [unread]);
  // Notes written again keep their read state, so the dock is told apart from it.
  const conversation = isActive && selected?.source === "virtual" && selected.status === "ready" ? selected.id : undefined;
  useEffect(() => { if (conversation !== undefined) actions.conversationNotesSeen(conversation); }, [conversation]);

  useEffect(() => { if (selected) setFollowUp((state) => settled(state, selected, detail?.notes)); }, [selected, detail?.notes]);
  const seen = useRef<MeetingDetail | undefined>(undefined);
  useEffect(() => {
    if (selected && detail && materialsChanged(seen.current, detail)) setFollowUp((state) => documentSaved(state, "materials", selected, detail.notes));
    seen.current = detail;
  }, [detail]);

  const context: MeetingsContext = {
    data, actions, playback, isActive, isCompact, busy, attempt, selected, detail, search,
    briefingFor: (meeting: MeetingSummary) => briefingOf(meeting, meeting.briefingItemId === undefined ? undefined : data.briefingPosts[meeting.briefingItemId], data.settings),
    select: (id) => select(id),
    openHit: ({ meetingId, runId, segment }) => { if (meetings?.some(({ id }) => id === meetingId)) select(meetingId, "transcript", { runId, startMs: segment.startMs, query: search.text.trim() }); },
    rename: (id) => {
      select(id);
      setRenamingId(id);
    },
  };
  return { context, latest, navigator, modals, notice, setNotice, select, tab, setTab, focus, setFocus, renamingId, setRenamingId, followUp, setFollowUp };
}
