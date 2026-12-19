import type { MeetingAction, MeetingActionOwner, MeetingDetail } from "../domain/meeting.js";
import { MeetingError } from "./meeting-error.js";
import { toAction } from "./meeting-mappers.js";
import {
  handoffInstructions,
  handoffTitle,
  HANDOFF_CONTEXT_MAX_CHARS,
  HANDOFF_CONTEXT_WINDOW_MS,
  transcriptText,
  type HandoffAction,
} from "./meeting-policy.js";
import type { MeetingCommand } from "./meeting-protocol.js";
import type { MeetingActionRecord, MeetingPatch, MeetingRecord, MeetingStore } from "./meeting-store.js";
import { readableSegments } from "./meeting-transcript-quality.js";

type Command<T extends MeetingCommand["type"]> = Extract<MeetingCommand, { type: T }>;

/** How the Host starts a Pickle for meeting actions (`PickleCreator.create` in the real Host). */
export interface MeetingPickles {
  create(request: { title: string; instructions: string; cwd: string }): Promise<{ sessionId: string }>;
  /** The folder a Pickle starts in when the command names none. */
  defaultCwd(): string;
}

/** The meeting service's side of the actions: its line of changes, and the reads and writes the actions do not make themselves. */
export interface MeetingActionsPort {
  /** Runs work inside the service's one line of changes; whatever it changes is published after it. */
  line<T>(work: () => Promise<T> | T): Promise<T>;
  patch(record: MeetingRecord, patch: MeetingPatch): void;
  detail(record: MeetingRecord): MeetingDetail;
  resolve(reference: string): MeetingRecord;
}

export interface MeetingActionsOptions {
  store: MeetingStore;
  pickles: MeetingPickles;
  /** Whether a folder exists; a hand-off refuses one that does not (`MeetingServiceOptions.folderExists`). */
  folderExists?: ((cwd: string) => boolean) | undefined;
  now: () => number;
  port: MeetingActionsPort;
}

/** An action's owner fields: a name only for someone else. */
export function actionOwner(owner: MeetingActionOwner, ownerName: string | undefined): { owner: MeetingActionOwner; ownerName?: string } {
  const name = owner === "other" ? ownerName?.trim() : undefined;
  return name ? { owner, ownerName: name } : { owner };
}

/**
 * A meeting's action list and handing actions to Pickles, split out of `MeetingService` (the commands keep their wire shapes). Every
 * method but `handOff` runs inside the service's line of changes. An action is claimed (`handing`) at the moment it is handed off, and
 * goes back to `open` with a reason when its Pickle cannot be made or is deleted; an action a Pickle runs is done when the Pickle is.
 */
export class MeetingActions {
  /** Hand-offs still making their Pickles. */
  private handOffsUnderway = 0;
  /**
   * Pickles that finished while a hand-off was still making Pickles and had no running action yet. The Host answers a creation only
   * once every client shows the new Pickle, and a short turn can end before that; `commitGroup` then writes such a Pickle's actions
   * down as done. Emptied when no hand-off is underway.
   */
  private readonly finishedBeforeCommit = new Set<string>();

  constructor(private readonly options: MeetingActionsOptions) {}

  private get store(): MeetingStore {
    return this.options.store;
  }

  private now(): number {
    return this.options.now();
  }

  list(meetingId: string): MeetingAction[] {
    return this.store.actionsFor(meetingId).map(toAction);
  }

  add(record: MeetingRecord, command: Command<"addMeetingAction">): MeetingAction[] {
    const number = record.nextActionNumber;
    this.store.transaction(() => {
      this.store.saveAction({
        meetingId: record.id, number, title: command.title, ...actionOwner(command.owner ?? "me", command.ownerName), status: "open", updatedAt: this.now(),
        ...(command.evidenceMs !== undefined ? { evidenceMs: command.evidenceMs } : {}),
      });
      this.store.updateMeeting(record.id, { nextActionNumber: number + 1 });
    });
    this.options.port.patch(record, {});
    return this.list(record.id);
  }

  edit(record: MeetingRecord, command: Command<"editMeetingAction">): MeetingAction[] {
    const action = this.require(record.id, command.number);
    if (action.status !== "open") throw new MeetingError("meetingActionBusy", `Action ${action.number} is ${action.status}; only an open action can be edited.`);
    const { ownerName: _previousName, ...rest } = action;
    const owner = command.owner !== undefined ? actionOwner(command.owner, command.ownerName) : actionOwner(action.owner, action.ownerName);
    this.store.saveAction({ ...rest, title: command.title ?? action.title, ...owner, updatedAt: this.now() });
    this.options.port.patch(record, {});
    return this.list(record.id);
  }

  setDone(record: MeetingRecord, number: number, done: boolean): MeetingAction[] {
    const action = this.require(record.id, number);
    if (action.status === "handing") throw new MeetingError("meetingActionBusy", `Action ${action.number} is being handed off.`);
    if (done && action.status !== "done") {
      this.store.saveAction({ ...action, status: "done", updatedAt: this.now() });
    } else if (!done && action.status === "done") {
      const { pickleSessionId: _pickle, reason: _reason, ...rest } = action;
      this.store.saveAction({ ...rest, status: "open", updatedAt: this.now() });
    }
    this.options.port.patch(record, {});
    return this.list(record.id);
  }

  /** `removeMeetingAction`: the action leaves the list for good. One a Pickle has, or is about to get, stays until that ends. */
  remove(record: MeetingRecord, number: number): MeetingAction[] {
    const action = this.require(record.id, number);
    if (action.status === "handing") throw new MeetingError("meetingActionBusy", `Action ${action.number} is being handed off.`);
    if (action.status === "running") throw new MeetingError("meetingActionBusy", `A Pickle is working on action ${action.number}. Mark it done, or remove it once the Pickle has finished.`);
    this.store.removeAction(record.id, number, this.now());
    this.options.port.patch(record, {});
    return this.list(record.id);
  }

  /**
   * Claims the actions at once (`handing`), so a second click or a CLI call at the same moment finds them taken, then makes the
   * Pickles outside the line of changes, writing each one's actions down as its Pickle appears. A Pickle that cannot be made sends its
   * actions back to `open` with the reason; a Host that stops midway sends the unfinished ones back at its next start.
   */
  async handOff(command: Command<"handOffMeetingActions">): Promise<{ pickles: Array<{ numbers: number[]; sessionId: string }>; meeting?: MeetingDetail; actions?: MeetingAction[] }> {
    const { port, pickles } = this.options;
    const claim = await port.line(() => this.claim(command));
    const cwd = command.cwd ?? pickles.defaultCwd();
    const groups = command.mode === "each" ? claim.actions.map((action) => [action]) : [claim.actions];

    // The Pickles are made one after the other, outside the line of changes: each takes seconds and other commands must not wait for them.
    // Each group is written down inside the line as soon as its Pickle exists, so a completion or deletion that arrives while the later
    // Pickles are still being made already finds its actions `running` with their session.
    const outcomes: Array<{ numbers: number[]; sessionId?: string; error?: string }> = [];
    this.handOffsUnderway += 1;
    try {
      for (const group of groups) {
        const numbers = group.map((action) => action.number);
        let outcome: { numbers: number[]; sessionId?: string; error?: string };
        try {
          // The sentence the app recognizes (`PickyMeetingFailureCopy`): it shows the folder by name and offers another one.
          if (this.options.folderExists?.(cwd) === false) throw new Error(`Working folder does not exist: ${cwd}`);
          const created = await pickles.create({
            title: handoffTitle(claim.title, group),
            instructions: handoffInstructions({ id: claim.meetingId, title: claim.title, ...(claim.notes ? { summary: claim.notes.summary, decisions: claim.notes.decisions } : {}) }, group),
            cwd,
          });
          outcome = { numbers, sessionId: created.sessionId };
        } catch (error) {
          outcome = { numbers, error: error instanceof Error ? error.message : String(error) };
        }
        outcomes.push(outcome);
        await port.line(() => this.commitGroup(claim.meetingId, outcome));
      }
    } finally {
      this.handOffsUnderway -= 1;
      if (this.handOffsUnderway === 0) this.finishedBeforeCommit.clear();
    }
    const started = outcomes.filter((outcome): outcome is { numbers: number[]; sessionId: string } => outcome.sessionId !== undefined);
    if (started.length === 0) {
      throw new MeetingError("meetingWriteFailed", `The Pickle could not be created: ${outcomes[0]?.error ?? "unknown error"}`);
    }
    return port.line(() => {
      const current = this.store.getMeeting(claim.meetingId);
      return {
        pickles: started.map((outcome) => ({ numbers: outcome.numbers, sessionId: outcome.sessionId })),
        ...(current ? { meeting: port.detail(current), actions: this.list(claim.meetingId) } : {}),
      };
    });
  }

  /** A Pickle finished: the actions it was running are done. Answers whether any were. Inside the line. */
  pickleCompleted(sessionId: string): boolean {
    const running = this.store.runningActionsOfPickle(sessionId);
    if (running.length === 0) {
      if (this.handOffsUnderway > 0) this.finishedBeforeCommit.add(sessionId);
      return false;
    }
    const now = this.now();
    this.store.transaction(() => {
      for (const action of running) this.store.saveAction({ ...action, status: "done", updatedAt: now });
    });
    this.meetingsChanged(running);
    return true;
  }

  /** A Pickle was deleted: the actions it was running go back to `open`, with the reason, so they can be handed off again. Inside the line. */
  sessionDeleted(sessionId: string): boolean {
    const running = this.store.runningActionsOfPickle(sessionId);
    if (running.length === 0) return false;
    const now = this.now();
    this.store.transaction(() => {
      for (const action of running) {
        const { pickleSessionId: _pickle, ...rest } = action;
        this.store.saveAction({ ...rest, status: "open", reason: "The Pickle was deleted.", updatedAt: now });
      }
    });
    this.meetingsChanged(running);
    return true;
  }

  /**
   * The meetings of these actions changed without a command that answers with them. Their time moves, as it does when the user
   * changes an action: a client holding a meeting reads it again only when its `updatedAt` is newer than its copy's.
   */
  private meetingsChanged(actions: MeetingActionRecord[]): void {
    for (const meetingId of new Set(actions.map((action) => action.meetingId))) {
      const record = this.store.getMeeting(meetingId);
      if (record) this.options.port.patch(record, {});
    }
  }

  private require(meetingId: string, number: number): MeetingActionRecord {
    const action = this.store.getAction(meetingId, number);
    if (!action) throw new MeetingError("meetingNotFound", `Action ${number} was not found in this meeting.`);
    return action;
  }

  /**
   * One group's actions leave `handing`: `running` with the Pickle's session (`done` when that Pickle already finished), or `open` again
   * with the reason it could not be made.
   */
  private commitGroup(meetingId: string, outcome: { numbers: number[]; sessionId?: string; error?: string }): void {
    const at = this.now();
    const finished = outcome.sessionId !== undefined && this.finishedBeforeCommit.delete(outcome.sessionId);
    this.store.transaction(() => {
      for (const number of outcome.numbers) {
        const action = this.store.getAction(meetingId, number);
        if (!action || action.status !== "handing") continue;
        const { pickleSessionId: _pickle, reason: _reason, ...rest } = action;
        this.store.saveAction(outcome.sessionId !== undefined
          ? { ...rest, status: finished ? "done" : "running", pickleSessionId: outcome.sessionId, updatedAt: at }
          : { ...rest, status: "open", reason: (outcome.error ?? "The Pickle could not be created.").slice(0, 500), updatedAt: at });
      }
    });
    const current = this.store.getMeeting(meetingId);
    if (current) this.options.port.patch(current, {});
  }

  /** Takes the actions: all must be `open`, and they become `handing` together or not at all. */
  private claim(command: Command<"handOffMeetingActions">): { meetingId: string; title: string; notes: { summary: string; decisions: string[] } | undefined; actions: HandoffAction[] } {
    const record = this.options.port.resolve(command.meetingId);
    const numbers = [...new Set(command.numbers)].sort((a, b) => a - b);
    const actions = numbers.map((number) => this.require(record.id, number));
    const taken = actions.find((action) => action.status !== "open");
    if (taken) throw new MeetingError("meetingActionBusy", `Action ${taken.number} is ${taken.status}, not open. Nothing was handed off.`);
    const now = this.now();
    this.store.transaction(() => {
      for (const action of actions) this.store.saveAction({ ...action, status: "handing", updatedAt: now });
    });
    this.options.port.patch(record, {});
    const notes = this.store.getNotes(record.id);
    return {
      meetingId: record.id,
      title: this.store.getEvent(record.id)?.title ?? record.title,
      notes: notes ? { summary: notes.summary, decisions: notes.decisions } : undefined,
      actions: actions.map((action) => this.handoffAction(record, action)),
    };
  }

  private handoffAction(record: MeetingRecord, action: MeetingActionRecord): HandoffAction {
    let nearby: string | undefined;
    if (action.evidenceMs !== undefined && record.visibleRunId !== undefined) {
      const segments = this.store.segments(record.visibleRunId, { fromMs: Math.max(0, action.evidenceMs - HANDOFF_CONTEXT_WINDOW_MS), toMs: action.evidenceMs + HANDOFF_CONTEXT_WINDOW_MS });
      const text = transcriptText(readableSegments(segments));
      nearby = text.length > HANDOFF_CONTEXT_MAX_CHARS ? `${text.slice(0, HANDOFF_CONTEXT_MAX_CHARS)}…` : text;
    }
    return {
      number: action.number, title: action.title, ...actionOwner(action.owner, action.ownerName),
      ...(action.evidenceMs !== undefined ? { evidenceMs: action.evidenceMs } : {}),
      ...(action.quote !== undefined ? { quote: action.quote } : {}),
      ...(nearby ? { nearby } : {}),
    };
  }
}
