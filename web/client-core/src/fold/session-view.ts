import { sectionValue, type ProjectionSectionState } from "@src/domain/session-projection-reducer";
import type { Newest, SessionView } from "../page/protocol";
import { SESSION_SHARES } from "../topics/budget";
import { cutToFit, newest, shortText } from "../topics/newest";
import { metaOf, type HeldSession, type Presence } from "./sessions";

const META_FIELDS = [
  "id", "title", "titleOrigin", "status", "cwd", "piSessionFilePath", "createdAt", "updatedAt", "lastSummary", "thinkingPreview",
  "contextUsage", "currentAssistantRun", "notifyMainOnCompletion", "notifyMacOSOnCompletion", "muteCompletionUnread", "archived",
  "archivedAt", "pinned", "lastRequest", "asyncWorkSummary", "fastMode", "fastModeSupported", "runtimeRecovery", "promptCache",
] as const satisfies ReadonlyArray<keyof SessionView["meta"]>;

const MAX_META_TEXT_CHARS = 2_000;

/** Not shown to a page, so nobody has to know they were left out. */
const UNSHOWN_FIELDS: ReadonlySet<string> = new Set(["logs", "asyncControl", "asyncArchiveIntentId", "asyncControlJournal", "completionTickets"]);

/** The part of a Pickle an open card needs, within the budget (`topics/budget.ts`). */
export function sessionView(session: HeldSession, unread: boolean, presence: Presence): SessionView | undefined {
  const meta = metaOf(session);
  if (!meta) return undefined;
  const { sections, queueModes } = session.state;
  const queue = sectionValue(sections.queue);
  const queueShare = SESSION_SHARES.queue;
  return {
    meta: cutMeta(Object.fromEntries(META_FIELDS.flatMap((field) => (meta[field] === undefined ? [] : [[field, meta[field]]]))) as SessionView["meta"]),
    unread,
    ...(meta.finalAnswer === undefined ? {} : { finalAnswer: cutToFit({ text: meta.finalAnswer }) }),
    messages: list(sections.messages, SESSION_SHARES.messages),
    tools: list(sections.tools, SESSION_SHARES.tools),
    subagentRuns: list(sections.subagentRuns, SESSION_SHARES.subagentRuns),
    artifacts: list(sections.artifacts, SESSION_SHARES.artifacts),
    changedFiles: list(sections.changedFiles, SESSION_SHARES.changedFiles),
    backgroundTasks: sections.asyncTaskDetail.state === "loaded" ? newest(sections.asyncTaskDetail.value.tasks, SESSION_SHARES.backgroundTasks) : null,
    todo: sectionValue(sections.todo) ?? null,
    queue: queue
      ? {
        steers: newest(queue.steers, queueShare),
        followUps: newest(queue.followUps, queueShare),
        scheduled: newest(queue.scheduled, queueShare),
        held: newest(queue.held, queueShare),
      }
      : null,
    steeringMode: queueModes.steeringMode,
    followUpMode: queueModes.followUpMode,
    activity: sectionValue(sections.activity) ?? null,
    question: sectionValue(sections.extensionUiRequest) ?? null,
    incomplete: [...session.incomplete].filter((field) => !UNSHOWN_FIELDS.has(field)).sort(),
    presence,
  };
}

function list<T extends object>(section: ProjectionSectionState<readonly T[]>, share: { bytes: number; count: number }): Newest<T> | null {
  return section.state === "loaded" ? newest(section.value, share) : null;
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
