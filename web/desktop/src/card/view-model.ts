/** The `session/<id>` topic as the conversation room draws it (web/ui/src/room/contract.ts). */
import type { PickyAgentSession } from "@src/protocol";
import type { RemoteRoom } from "@src/remote/protocol";
import { shownPickleTitle } from "@src/domain/pickle-placeholder-title";
import type { RoomAutoRetry, RoomViewModel } from "@ui/room/contract";
import type { ConnectionState, DockRow, Newest, SessionRetry, SessionState, SessionView } from "../../../client-core/src/page/protocol";
import { presenceAt } from "./presence";
import { visibleQueue } from "./queue";

export interface CardInput {
  sessionId: string;
  state: SessionState | undefined;
  /** The dock's row: what the header can show before the conversation arrived. */
  row: DockRow | undefined;
  connection: ConnectionState | undefined;
  linked: boolean;
  locale: "ko" | "en";
  /** "New Pickle" in the page's language. */
  untitled: string;
  /** Counts the states received: the room follows the conversation by it. */
  revision: number;
}

export function roomViewModel(input: CardInput): RoomViewModel {
  const view = input.state?.availability === "ready" ? input.state.session : undefined;
  return {
    room: roomOf(input, view),
    ...(view ? { session: agentSession(view, input.revision), presence: (now: number) => presenceAt(view.presence.line ?? null, now) } : {}),
    // For the room's clock: a countdown changes on the second.
    ...(view?.presence.retry ? { autoRetry: retryOf(view.presence.retry) } : {}),
    markdown: "mac",
    loading: view === undefined && input.state?.availability !== "missing",
    // "The Mac" of the room is the Host here.
    macConnected: input.connection?.status === "connected",
    online: input.linked,
    dictation: { available: false, reason: "macUnavailable" },
    locale: input.locale,
    layout: "wide",
    toolHistory: true,
  };
}

const items = <T>(list: Newest<T> | null): T[] => (list ? (list.items as T[]) : []);

export function agentSession(view: SessionView, revision: number): PickyAgentSession {
  const { meta, queue } = view;
  return {
    ...meta,
    revision,
    logs: [],
    messages: items(view.messages),
    tools: items(view.tools),
    subagentRuns: items(view.subagentRuns),
    artifacts: items(view.artifacts),
    changedFiles: items(view.changedFiles),
    // Null means the Host left the list out. The footer then says details are missing instead of showing no work.
    ...(view.backgroundTasks ? { asyncTasks: items(view.backgroundTasks) } : {}),
    ...(view.todo ? { todoState: view.todo } : {}),
    queuedSteers: visibleQueue(items(queue?.steers ?? null), items(view.messages)),
    queuedFollowUps: visibleQueue(items(queue?.followUps ?? null), items(view.messages)),
    scheduledMessages: items(queue?.scheduled ?? null),
    heldInputs: items(queue?.held ?? null),
    steeringMode: view.steeringMode,
    followUpMode: view.followUpMode,
    ...(view.activity ? { activitySummary: view.activity } : {}),
    ...(view.finalAnswer ? { finalAnswer: view.finalAnswer.text } : {}),
    ...(view.question ? { pendingExtensionUiRequest: view.question } : {}),
    unread: view.unread,
  };
}

function roomOf({ sessionId, row, untitled }: CardInput, view: SessionView | undefined): RemoteRoom {
  const { title = "", titleOrigin, status = "queued", updatedAt, cwd } = view?.meta ?? row ?? {};
  return {
    id: sessionId,
    kind: "pickle",
    title: titleOrigin === "user" ? title : shownPickleTitle(title, untitled),
    status,
    ...(updatedAt ? { updatedAt } : {}),
    ...(cwd ? { cwd } : {}),
    unread: view?.unread ?? row?.unread ?? false,
    pinned: false,
    archived: view?.meta.archived === true,
    groupIds: [],
    ...(row?.cronRuns ? { cronRuns: row.cronRuns } : {}),
    pendingQuestion: view ? view.question !== null : row?.pendingQuestion === true,
    backgroundTasks: view?.meta.asyncWorkSummary?.activeRootCount ?? 0,
  };
}

function retryOf({ retryAt, ...retry }: SessionRetry): RoomAutoRetry {
  const at = Date.parse(retryAt ?? "");
  // The Host runs on this machine, so its clock is the page's.
  return Number.isNaN(at) ? retry : { ...retry, retryAt: at };
}
