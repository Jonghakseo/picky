/**
 * Which system notices this client makes and what they say (`PickySessionNotificationPolicy`, `PickySessionNotificationController`,
 * `PickyInboxArrivalNoticePresenter`, `PickyCompletionNotificationRoutingPolicy`). The Host announces only finished Pickles; that one failed
 * or asks something is read from its state here. The shell shows what it is given.
 */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { PickyExtensionUiRequest } from "@src/protocol";
import { inlineMarkdownText } from "../interaction/inline-markdown";
import type { CompletionNotice, InboxItemSummary, SessionStatus } from "../page/protocol";
import type { Language } from "../settings";
import type { NoticeTarget, ShellNotice } from "../shell/port";

/** In the words of the app's catalog; a test compares them. */
export const BANNER_TEXTS = {
  "notif.session.completed.title": { en: "Task completed", ko: "작업이 끝났어요" },
  "notif.session.failed.title": { en: "Pickle task failed", ko: "피클 작업이 실패했어요" },
  "notif.session.failed.fallbackBody": { en: "Open logs for details.", ko: "자세한 내용은 로그에서 확인해 주세요." },
  "notif.session.waiting.title": { en: "Input needed", ko: "입력이 필요해요" },
  "hud.question.gmail.search.title": { en: "Let Picky search your Gmail?", ko: "Picky가 Gmail을 검색할까요?" },
  "hud.question.gmail.readThread.title": { en: "Let Picky read this Gmail thread?", ko: "Picky가 이 Gmail 대화를 읽을까요?" },
  "hud.question.gmail.createDraft.title": { en: "Let Picky save a Gmail draft?", ko: "Picky가 Gmail 초안을 저장할까요?" },
  "vault.approval.card.title": { en: "Use the “%@” token?", ko: "‘%@’ 토큰을 써도 될까요?" },
  "vault.approval.browser.title": { en: "Use the “%@” login?", ko: "‘%@’ 로그인을 써도 될까요?" },
  "vault.approval.enroll.title": { en: "Register an OTP for “%@”?", ko: "‘%@’에 OTP를 등록할까요?" },
  "vault.approval.command.title": { en: "Use the “%@” token in a command?", ko: "‘%@’ 토큰을 명령에 써도 될까요?" },
  "hub.nav.inbox": { en: "Inbox", ko: "수신함" },
  "hub.inbox.banner.subtitleMore": { en: "Inbox · and %1$lld more", ko: "수신함 · 외 %1$lld개" },
  "hub.inbox.source.task": { en: "%@ task", ko: "%@ 작업" },
  "hub.inbox.source.pickle": { en: "Pickle", ko: "피클" },
  "hub.inbox.source.cron": { en: "Scheduled job", ko: "예약 작업" },
  "hub.inbox.source.cli": { en: "Command line", ko: "명령줄" },
  "hub.inbox.source.remote": { en: "Remote access", ko: "원격 접속" },
  "hub.inbox.source.meeting": { en: "Meeting", ko: "회의" },
} as const;
/** The questions of Picky's own tools (`PickyExtensionUiPresentationCopy.swift`). The daemon's words are English, for the CLI and older clients. */
const VAULT_TITLES = { http: "vault.approval.card.title", browser: "vault.approval.browser.title", otpEnroll: "vault.approval.enroll.title", command: "vault.approval.command.title" } as const;
const GMAIL_TITLES = { connectorGmailSearch: "hud.question.gmail.search.title", connectorGmailReadThread: "hud.question.gmail.readThread.title", connectorGmailCreateDraft: "hud.question.gmail.createDraft.title" } as const;
/** What the daemon writes when the runtime gave no reason (`pi-event-normalizer.ts`). */
const NO_REASON = "Agent error";
/** Mail that arrives this soon after the last notice replaces it. */
const ARRIVAL_BURST_MS = 5_000;
const MAX_TARGETS = 200;

export interface BannerSession {
  id: string;
  title: string;
  status: SessionStatus;
  lastSummary?: string;
  question?: Pick<PickyExtensionUiRequest, "id" | "title" | "prompt" | "presentation">;
}

export interface BannerOptions {
  show(notice: ShellNotice): void;
  isCardVisible(sessionId: string): boolean;
  settings(): Pick<AppSettings, "notifications" | "inbox">;
  language(): Language;
  agentName(): string;
}

export class Banners {
  /** Told already, or known before this client could tell. By Pickle: `failed`, or the question's id. */
  private readonly told = new Map<string, Set<string>>();
  private readonly targets = new Map<string, NoticeTarget>();
  private lastArrival?: { id: string; at: number; others: number };

  constructor(private readonly options: BannerOptions, private readonly now: () => number = Date.now) {}

  completed(notice: CompletionNotice): void {
    const body = plainBlocks(notice.summary ?? "") || plainBlocks(notice.title);
    this.options.show({ id: notice.completionId, title: this.text("notif.session.completed.title"), body, about: { kind: "session", sessionId: notice.sessionId } });
  }

  /** `isNews` is false while the Host still lists its Pickles: what is so already is not told (P22-076). */
  sessionChanged(session: BannerSession, isNews: boolean): void {
    const told = this.told.get(session.id) ?? new Set<string>();
    if (session.status !== "failed" && session.status !== "completed" && session.status !== "cancelled") told.delete("failed");
    const banner = this.sessionBanner(session);
    if (banner && !told.has(banner.key)) {
      told.add(banner.key);
      // Seen on its card is told, also after the card closes.
      if (isNews && !this.options.isCardVisible(session.id)) this.show({ id: `${session.id}:${banner.key}`, title: banner.title, body: banner.body, about: { kind: "session", sessionId: session.id } });
    }
    if (told.size > 0) this.told.set(session.id, told);
    else this.told.delete(session.id);
  }

  forget(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) this.told.delete(sessionId);
  }

  /** Mail while no dock is on screen that could show it. */
  arrived(item: InboxItemSummary): void {
    const id = `inbox:${item.id}`;
    const last = this.lastArrival && this.now() - this.lastArrival.at < ARRIVAL_BURST_MS ? this.lastArrival : undefined;
    const others = last ? last.others + 1 : 0;
    this.lastArrival = { id, at: this.now(), others };
    const subtitle = others === 0 ? this.text("hub.nav.inbox") : this.text("hub.inbox.banner.subtitleMore", others);
    this.show({ id, title: item.title, subtitle, body: this.sourceLabel(item.source), silent: true, ...(last && last.id !== id ? { replaces: last.id } : {}), about: { kind: "inbox", itemId: item.id } });
  }

  /** The dock showed the newest one: the next notice stands for itself. */
  arrivalShownInDock(): void {
    this.lastArrival = undefined;
  }

  target(noticeId: string): NoticeTarget | undefined {
    return this.targets.get(noticeId);
  }

  /** Also one that is worded elsewhere. */
  show(notice: ShellNotice): void {
    this.targets.delete(notice.id);
    this.targets.set(notice.id, notice.about);
    if (this.targets.size > MAX_TARGETS) this.targets.delete(this.targets.keys().next().value!);
    this.options.show(notice);
  }

  private sessionBanner({ status, title, lastSummary = "", question }: BannerSession): { key: string; title: string; body: string } | undefined {
    const { notifyOnFailed, notifyOnWaitingForInput } = this.options.settings().notifications;
    if (status === "failed" && notifyOnFailed) {
      const hasReason = !["", NO_REASON].includes(lastSummary.trim());
      return { key: "failed", title: this.text("notif.session.failed.title"), body: hasReason ? lastSummary : this.text("notif.session.failed.fallbackBody") };
    }
    if (status === "waiting_for_input" && notifyOnWaitingForInput && question) {
      return { key: `waiting:${question.id}`, title: this.text("notif.session.waiting.title"), body: question.prompt ?? this.questionTitle(question.presentation) ?? question.title ?? title };
    }
    return undefined;
  }

  /** `PickyHubInboxPresentation.sourceLabel`. */
  private sourceLabel({ kind, label }: InboxItemSummary["source"]): string {
    const name = label?.trim();
    const agentName = this.options.agentName();
    switch (kind) {
      case "meeting": return this.text("hub.inbox.source.meeting");
      case "task": case "pickle": case "cron": case "cli": case "remote": {
        const kindName = this.text(`hub.inbox.source.${kind}`, agentName);
        return name ? `${kindName} · ${name}` : kindName;
      }
      case "main":
      default: return name || agentName;
    }
  }

  private questionTitle(presentation: PickyExtensionUiRequest["presentation"]): string | undefined {
    if (!presentation) return undefined;
    if (presentation.code !== "vaultUseApproval") return this.text(GMAIL_TITLES[presentation.code]);
    return this.text(VAULT_TITLES[presentation.params.route ?? "http"], presentation.params.item);
  }

  private text(key: keyof typeof BANNER_TEXTS, argument: string | number = ""): string {
    return BANNER_TEXTS[key][this.options.language()].replace(/%(?:1\$)?(?:@|lld)/, () => String(argument));
  }
}

/** Markdown as a notice can show it: no syntax, each block on a line of its own, no rules. */
export function plainBlocks(markdown: string): string {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let fence: string | undefined;
  const endParagraph = (): void => {
    if (paragraph.length > 0) blocks.push(inlineMarkdownText(paragraph.join(" ")));
    paragraph = [];
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = undefined;
      else blocks.push(line);
      continue;
    }
    if (mark) {
      endParagraph();
      fence = mark;
      continue;
    }
    if (line.trim() === "" || /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) {
      endParagraph();
      continue;
    }
    const text = line.replace(/^(?:\s*(?:>|#{1,6}(?=\s)|[-*+](?=\s)|\d{1,9}[.)](?=\s)))+\s*/, "");
    if (text !== line) endParagraph();
    paragraph.push(text.trim());
    if (/^ {0,3}#{1,6}\s/.test(line)) endParagraph();
  }
  endParagraph();
  return blocks.filter((block) => block.trim() !== "").join("\n").trim();
}
