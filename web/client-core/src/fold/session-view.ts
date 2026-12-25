import { sectionValue } from "@src/domain/session-projection-reducer";
import type { Newest, PresenceLine, SessionListItem, SessionListName, SessionView } from "../page/protocol";
import { FINAL_ANSWER_BYTES, SESSION_SHARES } from "../topics/budget";
import { cutToFit, newest, shortText } from "../topics/newest";
import { metaOf, type HeldSession, type Presence } from "./sessions";

const META_FIELDS = [
  "id", "title", "titleOrigin", "status", "cwd", "piSessionFilePath", "createdAt", "updatedAt", "lastSummary", "thinkingPreview",
  "contextUsage", "currentAssistantRun", "notifyMainOnCompletion", "notifyMacOSOnCompletion", "muteCompletionUnread", "archived",
  "archivedAt", "pinned", "lastRequest", "asyncWorkSummary", "fastMode", "fastModeSupported", "runtimeRecovery", "promptCache", "agentCycle",
] as const satisfies ReadonlyArray<keyof SessionView["meta"]>;

const MAX_META_TEXT_CHARS = 2_000;

/** Not shown to a page, so nobody has to know they were left out. */
const UNSHOWN_FIELDS: ReadonlySet<string> = new Set(["logs", "asyncControl", "asyncArchiveIntentId", "asyncControlJournal", "completionTickets"]);

type SessionLists = { [L in SessionListName]: readonly SessionListItem<L>[] };

/** One of a Pickle's lists in full, or undefined when the Host left it out. */
export function sessionList<L extends SessionListName>(session: HeldSession, name: L): readonly SessionListItem<L>[] | undefined {
  const { sections } = session.state;
  const queue = sectionValue(sections.queue);
  const lists: { [K in SessionListName]: () => SessionLists[K] | undefined } = {
    messages: () => sectionValue(sections.messages),
    tools: () => sectionValue(sections.tools),
    subagentRuns: () => sectionValue(sections.subagentRuns),
    artifacts: () => sectionValue(sections.artifacts),
    changedFiles: () => sectionValue(sections.changedFiles),
    backgroundTasks: () => sectionValue(sections.asyncTaskDetail)?.tasks,
    steers: () => queue?.steers,
    followUps: () => queue?.followUps,
    scheduled: () => queue?.scheduled,
    held: () => queue?.held,
  };
  return lists[name]();
}

/** The newest items of a list, or the ones before position `end`. */
export function sessionListPage<L extends SessionListName>(session: HeldSession, name: L, end?: number): Newest<SessionListItem<L>> | null {
  const items = sessionList(session, name);
  return items ? newest(items, SESSION_SHARES[name], end) : null;
}

/** The part of a Pickle an open card needs, within the budget (`topics/budget.ts`). */
export function sessionView(session: HeldSession, unread: boolean, presence: Presence, line: PresenceLine | null): SessionView | undefined {
  const meta = metaOf(session);
  if (!meta) return undefined;
  const { sections, queueModes } = session.state;
  const steers = sessionListPage(session, "steers");
  const followUps = sessionListPage(session, "followUps");
  const scheduled = sessionListPage(session, "scheduled");
  const held = sessionListPage(session, "held");
  return {
    meta: cutMeta(Object.fromEntries(META_FIELDS.flatMap((field) => (meta[field] === undefined ? [] : [[field, meta[field]]]))) as SessionView["meta"]),
    unread,
    ...(meta.finalAnswer === undefined ? {} : { finalAnswer: cutToFit({ text: meta.finalAnswer }, FINAL_ANSWER_BYTES) }),
    messages: sessionListPage(session, "messages"),
    tools: sessionListPage(session, "tools"),
    subagentRuns: sessionListPage(session, "subagentRuns"),
    artifacts: sessionListPage(session, "artifacts"),
    changedFiles: sessionListPage(session, "changedFiles"),
    backgroundTasks: sessionListPage(session, "backgroundTasks"),
    todo: sectionValue(sections.todo) ?? null,
    queue: steers && followUps && scheduled && held ? { steers, followUps, scheduled, held } : null,
    steeringMode: queueModes.steeringMode,
    followUpMode: queueModes.followUpMode,
    activity: sectionValue(sections.activity) ?? null,
    question: sectionValue(sections.extensionUiRequest) ?? null,
    incomplete: [...session.incomplete].filter((field) => !UNSHOWN_FIELDS.has(field)).sort(),
    presence: { ...presence, line },
  };
}

/** These two repeat what the conversation has in full, and can be long. Nothing else in the metadata is cut: paths must stay exact. */
function cutMeta(meta: SessionView["meta"]): SessionView["meta"] {
  const { lastRequest, thinkingPreview } = meta;
  return {
    ...meta,
    ...(lastRequest ? { lastRequest: { ...lastRequest, text: shortText(lastRequest.text, MAX_META_TEXT_CHARS) } } : {}),
    ...(thinkingPreview ? { thinkingPreview: shortText(thinkingPreview, MAX_META_TEXT_CHARS) } : {}),
  };
}
