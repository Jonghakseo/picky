/**
 * The main conversation, folded from the primary daemon's events. The gateway keeps the same state for phones
 * (`agentd/src/gateway/main-conversation.ts`) and trims it; here Tasks stay whole.
 *
 * A turn ends on a `quickReply` that is not a Pickle's own report, or on `mainTurnSettled` for a turn without a reply. Both are
 * also sent for a step in the middle of a turn, marked by `isFinal` (P23-083): such a step does not end it.
 */
import type { MainDelegationDecision, MainTask } from "@src/features/main-tasks/schema";
import { quickReplyEndsMainTurn } from "@src/gateway/main-conversation";
import type { PickyExtensionUiRequest, PickyMainActivity, PickyMainAgentMessage } from "@src/protocol";
import type { Conversation } from "../files";
import type { HostFrame } from "../host/host-client";
import type { MainMessage, MainState } from "../page/protocol";
import { MAIN_MESSAGES_SHARE, MAX_MAIN_MESSAGES } from "../topics/budget";
import { newest } from "../topics/newest";

export class MainConversation {
  private messages: MainMessage[] = [];
  /** Messages seen since the last whole list, for ids that stay the same while old messages leave. */
  private count = 0;
  private loaded = false;
  private activity?: PickyMainActivity;
  /** Of the images the conversation showed since client-core started. */
  private imagePaths: readonly string[] = [];
  private turnInFlight = false;
  private turnStarts = 0;
  private question?: PickyExtensionUiRequest;
  private tasks: MainTask[] = [];
  private decisions: MainDelegationDecision[] = [];
  private piSession: MainState["piSession"] = null;

  state(): MainState {
    return {
      loaded: this.loaded,
      messages: newest(this.messages, MAIN_MESSAGES_SHARE),
      activity: this.activity ?? null,
      busy: this.turnInFlight || this.activity !== undefined,
      question: this.question ?? null,
      tasks: this.tasks,
      decisions: this.decisions,
      piSession: this.piSession,
    };
  }

  /** One kept message in full. */
  message(id: string): MainMessage | undefined {
    return this.messages.find((message) => message.id === id);
  }

  /** The ones right before `before`, or undefined when that one is gone. */
  olderThan(before: string): MainState["messages"] | undefined {
    const end = this.messages.findIndex(({ id }) => id === before);
    return end < 0 ? undefined : newest(this.messages, MAIN_MESSAGES_SHARE, end);
  }

  /** What names files: the messages, and the images its tools read (`gateway/main-conversation.ts`). */
  conversation(): Conversation {
    const { messages, imagePaths } = this;
    return { parts: [messages, imagePaths], source: () => ({ messages, artifacts: imagePaths.map((path) => ({ path })) }) };
  }

  /**
   * A message is on its way; the daemon says when its turn ends. The result takes this start back when the message was refused:
   * not a turn that ran before it, nor one that started after it.
   */
  turnStarted(): () => void {
    const wasInFlight = this.turnInFlight;
    const start = (this.turnStarts += 1);
    this.turnInFlight = true;
    return () => {
      if (!wasInFlight && start === this.turnStarts) this.turnInFlight = false;
    };
  }

  /** The turn is over without an event saying so: it was stopped. */
  turnEnded(): void {
    this.turnInFlight = false;
    this.activity = undefined;
  }

  /** What the agent was doing is not shown any more; the turn's own events still end it. */
  activityCleared(): void {
    this.activity = undefined;
  }

  /** A new conversation starts empty at once. Tasks belong to the daemon and stay until it says otherwise. */
  cleared(): void {
    this.replaceMessages([]);
    this.imagePaths = [];
    this.turnEnded();
    this.question = undefined;
  }

  /** What was live is unknown now. The daemon sends an open question and a running activity again to a client that connects. */
  disconnected(): void {
    this.turnEnded();
    this.question = undefined;
  }

  /** Takes a frame about the main conversation; returns false for any other. */
  receive(frame: HostFrame): boolean {
    switch (frame.type) {
      case "mainMessagesSnapshot":
        this.replaceMessages(frame.messages as PickyMainAgentMessage[]);
        return true;
      case "mainMessageAppended":
        this.messages = [...this.messages, this.identified(frame.message as PickyMainAgentMessage)].slice(-MAX_MAIN_MESSAGES);
        return true;
      case "mainActivityUpdated":
        this.showActivity(frame.activity as PickyMainActivity | undefined);
        return true;
      case "mainExtensionUiRequested":
        this.question = frame.request as PickyExtensionUiRequest;
        return true;
      case "mainExtensionUiCancelled":
        // A cancel for an older question must not close a newer one.
        if (this.question?.id === frame.requestId) this.question = undefined;
        return true;
      case "mainTurnSettled":
        if (frame.isFinal === true) this.turnEnded();
        return true;
      case "quickReply":
        if (quickReplyEndsMainTurn(frame) && frame.isFinal !== false) this.turnEnded();
        return true;
      case "mainTasksUpdated":
        this.tasks = frame.tasks as MainTask[];
        this.decisions = frame.decisions as MainDelegationDecision[];
        return true;
      case "mainAgentSessionInfoUpdated":
        this.piSession = {
          ...(typeof frame.sessionFilePath === "string" ? { sessionFilePath: frame.sessionFilePath } : {}),
          ...(typeof frame.cwd === "string" ? { cwd: frame.cwd } : {}),
        };
        return true;
      default:
        return false;
    }
  }

  private showActivity(activity: PickyMainActivity | undefined): void {
    this.activity = activity;
    if (activity?.imagePath) this.imagePaths = [...this.imagePaths, activity.imagePath].slice(-MAX_MAIN_MESSAGES);
  }

  private replaceMessages(messages: readonly PickyMainAgentMessage[]): void {
    this.count = 0;
    this.loaded = true;
    this.messages = messages.map((message) => this.identified(message)).slice(-MAX_MAIN_MESSAGES);
  }

  private identified(message: PickyMainAgentMessage): MainMessage {
    return { ...message, id: `${message.createdAt}#${this.count++}` };
  }
}
