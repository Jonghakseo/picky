/** The `session/<id>` topic as the conversation room draws it (web/ui/src/room/contract.ts). */
import type { PickyAgentSession } from "@src/protocol";
import type { RemoteRoom } from "@src/remote/protocol";
import { shownPickleTitle } from "@src/domain/pickle-placeholder-title";
import { roomAutoRetry, type RoomAutoRetry, type RoomViewModel } from "@ui/room/contract";
import type { ConnectionState, DockRow, Newest, SessionState, SessionView } from "../../../client-core/src/page/protocol";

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
  const autoRetry = view ? retryOf(view) : undefined;
  return {
    room: roomOf(input, view),
    ...(view ? { session: agentSession(view, input.revision) } : {}),
    ...(autoRetry ? { autoRetry } : {}),
    ...(view ? { streaming: { writing: view.presence.writing, preparingTool: view.presence.preparingTool } } : {}),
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
    queuedSteers: items(queue?.steers ?? null),
    queuedFollowUps: items(queue?.followUps ?? null),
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
    pendingQuestion: view ? view.question !== null : row?.pendingQuestion === true,
    backgroundTasks: view?.meta.asyncWorkSummary?.activeRootCount ?? 0,
  };
}

function retryOf(view: SessionView): RoomAutoRetry | undefined {
  const { retry } = view.presence;
  if (!retry) return undefined;
  const { retryAt, ...rest } = retry;
  const at = retryAt ? Date.parse(retryAt) : Number.NaN;
  // The Host runs on this machine, so its clock is the page's.
  return Number.isFinite(at) ? { ...rest, retryAt: at } : roomAutoRetry(rest, 0);
}
