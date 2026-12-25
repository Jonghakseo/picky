/**
 * What client-core does because it is the desktop app and not one more client: notices, `picky open`, links that open a window, and
 * ending the processes of archived Pickles. Without a presenter all of it belongs to somebody else, and this does nothing.
 */
import { sectionValue } from "@src/domain/session-projection-reducer";
import type { PickyExtensionUiRequest, PickyMainAgentMessage } from "@src/protocol";
import { runCommand } from "../commands";
import { CommandRefusal, type CommandContext } from "../commands/context";
import { metaOf, type HeldSession } from "../fold/sessions";
import type { HostControl } from "../host/host-control";
import type { HostFrame } from "../host/host-client";
import { errorMessage } from "../log";
import type { CompletionNotice, InboxItemSummary, ShellWindow } from "../page/protocol";
import type { ShellPort, VisibleCard } from "../shell/port";
import { AppControl } from "./app-control";
import type { MeetingSummary } from "@src/domain/meeting";
import { ArchiveRelease } from "./archive-release";
import { Banners } from "./banners";
import { MEETING_BANNER_TEXTS, notesNotice, problemNotice } from "./meeting-banners";
import { remoteBanner, type RemoteAttention } from "./remote-banners";
import { briefedInDock } from "./told-by-dock";
import { firstPickyLink, parsePickyLink } from "./deep-link";

export interface DesktopOptions {
  shell: ShellPort;
  hostControl: HostControl;
  context(): CommandContext;
  isPresenting(): boolean;
  /** The Host listed its Pickles on this connection: what changes from here on is news. */
  isListed(): boolean;
  openCard(sessionId: string): void;
  /** Meetings whose row in the dock the user closed. */
  dismissedMeetings(): readonly string[];
  archiveUndoMs?: number;
}

export class Desktop {
  visibleCards: readonly VisibleCard[] = [];
  /** Some display shows its dock. Until the shell says otherwise it is taken to. */
  dockShown = true;
  private isHubFront = false;
  private readonly remoteNotices = new Set<string>();
  private readonly banners: Banners;
  private readonly appControl: AppControl;
  private readonly releases: ArchiveRelease;
  /** Whether each Pickle was archived when last seen. */
  private readonly archived = new Map<string, boolean>();

  constructor(private readonly options: DesktopOptions) {
    const { shell } = options;
    const context = () => options.context();
    this.banners = new Banners({
      show: (notice) => shell.showNotice(notice),
      isCardVisible: (sessionId) => this.isCardVisible(sessionId),
      settings: () => context().settings.values,
      language: () => context().settings.language,
      agentName: () => context().settings.agentName,
    });
    this.appControl = new AppControl({
      send: (command) => void context().host.send(command).catch((error: unknown) => context().log("CLI answer not sent", { error: errorMessage(error) })),
      run: (name) => runCommand(context(), name, {}, new AbortController().signal),
      openWindow: (window) => shell.openWindow(window),
      pickle: (sessionId) => {
        const session = context().sessions.get(sessionId);
        return session ? (metaOf(session)?.archived === true ? "archived" : "open") : "missing";
      },
      openCard: (sessionId) => options.openCard(sessionId),
    });
    this.releases = new ArchiveRelease({
      state: (sessionId) => {
        const session = context().sessions.get(sessionId);
        return session && metaOf(session);
      },
      send: async (command) => { await context().host.send(command, { timeoutMs: context().sessionCommandMs }); },
      request: (command) => context().host.request(command, { timeoutMs: context().sessionCommandMs }),
      sendForOutcome: (command, id, matches) => context().host.sendForOutcome(command, { id, timeoutMs: context().sessionCommandMs, matches }),
      releaseProcess: (sessionId) => options.hostControl.releasePickle(sessionId),
      ...(options.archiveUndoMs === undefined ? {} : { undoMs: options.archiveUndoMs }),
      log: (event, fields) => context().log(event, fields),
    });
  }

  isCardVisible(sessionId: string): boolean {
    return this.visibleCards.some((card) => card.sessionId === sessionId);
  }

  completed(notice: CompletionNotice): void {
    this.banners.completed(notice);
  }

  sessionChanged(sessionId: string, session: HeldSession): void {
    const meta = metaOf(session);
    if (!meta) return;
    const wasArchived = this.archived.get(sessionId);
    const archived = meta.archived === true;
    this.archived.set(sessionId, archived);
    const isActing = this.options.isPresenting();
    if (!archived) {
      this.releases.drop(sessionId);
      const question = sectionValue(session.state.sections.extensionUiRequest) as PickyExtensionUiRequest | null | undefined;
      this.banners.sessionChanged({ id: sessionId, title: meta.title, status: meta.status, ...(meta.lastSummary === undefined ? {} : { lastSummary: meta.lastSummary }), ...(question ? { question } : {}) }, isActing && this.options.isListed());
    } else if (wasArchived === false && isActing) this.releases.archived(sessionId);
    else this.releases.changed(sessionId);
  }

  sessionsRemoved(sessionIds: readonly string[]): void {
    this.banners.forget(sessionIds);
    for (const sessionId of sessionIds) {
      this.releases.drop(sessionId);
      this.archived.delete(sessionId);
    }
  }

  presenterLeft(): void {
    this.releases.stop();
  }

  /** Whether the dock gets the row, a notice takes its place, or nothing does. */
  arrived(item: InboxItemSummary): "dock" | "notice" | "nobody" {
    const { settings, hubHome: { meetings } } = this.options.context();
    if (!settings.values.inbox.arrivalNotices) return "nobody";
    if (!this.dockShown && this.options.isPresenting()) {
      this.banners.arrived(item);
      return "notice";
    }
    // The meeting's own row says that its briefing is there, with a button that opens it.
    if (item.source.meetingId !== undefined && briefedInDock(meetings.all, this.options.dismissedMeetings(), meetings.hostSettings, Date.now()) === item.source.meetingId) return "nobody";
    this.banners.arrivalShownInDock();
    return "dock";
  }

  noteHubFront(isFront: boolean): void {
    this.isHubFront = isFront;
  }

  /** A device waits, or remote access was locked: a notice says where to look and the Hub's taskbar button flashes, unless the page is what the user looks at. */
  remoteAttention(attention: RemoteAttention): void {
    if (!this.options.isPresenting()) return;
    const banner = remoteBanner(attention, this.options.context().settings.language);
    if ("withdraw" in banner) {
      if (!this.remoteNotices.delete(banner.withdraw)) return;
      this.options.shell.withdrawNotice(banner.withdraw);
      this.options.shell.requestAttention?.(false);
      return;
    }
    if (this.isHubFront) return;
    this.remoteNotices.add(banner.show.id);
    this.banners.show(banner.show);
    this.options.shell.requestAttention?.(true);
  }

  /** Takes a request of the CLI. The agent's own link opens as the reply that carries it lands, without a click. */
  receive(frame: HostFrame): boolean {
    if (!this.options.isPresenting()) return false;
    if (frame.type === "mainMessageAppended") {
      const { role, text } = frame.message as PickyMainAgentMessage;
      const link = role === "assistant" ? firstPickyLink(text) : undefined;
      if (link) this.openLink(link).catch((error: unknown) => this.options.context().log("the agent's link did not open", { error: errorMessage(error) }));
      return false;
    }
    return this.appControl.receive(frame);
  }

  /** A clicked link in what somebody wrote. It opens windows of the Hub, never a Pickle: only the user's own CLI may name one. */
  async openLink(url: string): Promise<void> {
    const link = parsePickyLink(url);
    if (link?.kind !== "window") throw new CommandRefusal("notFound", "Picky does not know this link.");
    await this.options.shell.openWindow(link.window);
  }

  /** The user clicked a notice that is not about a finished Pickle. */
  noticeClicked(noticeId: string): void {
    const target = this.banners.target(noticeId);
    if (target?.kind === "session") return this.options.openCard(target.sessionId);
    if (target?.kind === "remote") return this.openWindow({ kind: "hub", page: "remote" });
    if (target) this.openWindow({ kind: "hub", ...(target.kind === "meeting" ? { page: "meetings", itemId: target.meetingId } : { page: "inbox", itemId: target.itemId }) });
  }

  /** The dock's row says it; without a dock on screen a notice does. */
  meetingNotesReady(meeting: MeetingSummary): void {
    if (!this.dockShown && this.options.isPresenting()) this.banners.show(notesNotice(meeting, this.options.context().settings.language));
  }

  /** Outside the card, which may not be on screen. */
  meetingProblem(meetingId: string, text: string): void {
    this.banners.show(problemNotice(meetingId, text, this.options.context().settings.language));
  }

  talkFailed(meetingId: string, failure: "listening" | "audio"): void {
    this.meetingProblem(meetingId, MEETING_BANNER_TEXTS[`meeting.virtual.failure.${failure}`][this.options.context().settings.language]);
  }

  openWindow(window: ShellWindow): void {
    this.options.shell.openWindow(window).catch((error: unknown) => this.options.context().log("a window did not open", { kind: window.kind, error: errorMessage(error) }));
  }

  stop(): void {
    this.releases.stop();
  }
}
