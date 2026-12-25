/**
 * First-run setup as a part of client-core (`PickyOnboardingCoordinator`, `PickyOnboardingRequestTracker`): it feeds the steps with what is
 * there, holds requests back while something is missing, and follows the practice request. It exists for the user's desktop alone: a phone,
 * the CLI and a client without a presenter never meet it, and neither does anybody while the Mac app keeps the settings.
 */
import { join } from "node:path";
import type { PickyMainAgentMessage } from "@src/protocol";
import type { HostClient, HostFrame } from "../host/host-client";
import { errorMessage, type Log } from "../log";
import type { SettingsState } from "../page/protocol";
import type { OnboardingState, PracticeProblem } from "../page/protocol-onboarding";
import type { Language } from "../settings";
import type { Accounts } from "./accounts";
import { ModelList } from "./model-list";
import { allGranted, canStartRequests, OnboardingSteps, type OnboardingProgress, type Readiness } from "./onboarding-steps";
import type { Permissions } from "./permissions";

/** Seconds from 1970 to 2001, where Swift begins to count. */
const SWIFT_EPOCH_S = 978_307_200;
const swiftDate = (iso: string): number => Date.parse(iso) / 1_000 - SWIFT_EPOCH_S;

/** `onboarding.input.finishSetup` of the app's catalog (a test compares them). */
export const FINISH_SETUP: Record<Language, string> = {
  en: "Finish connecting an AI account and granting permissions before sending.",
  ko: "요청을 보내려면 AI 연결과 권한 설정을 먼저 마쳐 주세요.",
};

/** The way of a typed request for the main agent. */
export interface TypedRequests {
  began(id: string): void;
  captured(id: string, contextId: string): void;
  accepted(id: string): void;
  failed(id: string, message: string): void;
  /** The user stopped the turn. */
  stopped(): void;
}

export interface OnboardingOptions {
  /** Nobody is sent through setup and nothing is held back. */
  isSkipped?: boolean;
  host: Pick<HostClient, "request" | "send">;
  accounts: Pick<Accounts, "refreshAll">;
  permissions: Pick<Permissions, "list" | "setWatching">;
  messages(): readonly PickyMainAgentMessage[];
  /** Absent without a shell. */
  openHub?(): void;
  openFile?(path: string): Promise<void>;
  /** The folder with the two sample pages. */
  samplePages?: string;
  language(): Language;
  onChanged(): void;
  log: Log;
}

type QuickReply = HostFrame & Pick<PickyMainAgentMessage, "presentation"> & { contextId: string; text: string; replyKind?: string; isError?: boolean; isFinal?: boolean };
/** Replies that say why there is none. */
const NO_REPLY_CODES: ReadonlySet<string | undefined> = new Set(["providerAuthRequired", "agentFailedWithoutDetail", "sessionCancelledByUser", "sessionInterruptedByRestart"]);
const REPLY_KINDS: ReadonlySet<string | undefined> = new Set([undefined, "main", "taskCompletion"]);

export class Onboarding {
  readonly steps: OnboardingSteps;
  readonly typed: TypedRequests;
  private readonly models: ModelList;
  private isLoaded = false;
  private isPresenting = false;
  private isConnected = false;
  private hasReadAccounts = false;
  private hasShownAtLaunch = false;
  /** The practice request that is followed: the last one that began. */
  private current?: { id: string; contextId?: string };

  constructor(private readonly options: OnboardingOptions) {
    this.models = new ModelList({ host: options.host, onChanged: () => this.refresh() });
    this.steps = new OnboardingSteps({
      save: (value) => options.host.send({ type: "changeAppSettings", changes: [{ path: ["onboardingProgress"], value }] }),
      onChanged: options.onChanged,
      onRequestPresentation: () => options.openHub?.(),
    });
    this.typed = {
      began: (id) => {
        if (!this.steps.isPracticing) return;
        this.current = { id };
        this.steps.began(id);
      },
      captured: (id, contextId) => {
        if (this.current?.id !== id) return;
        this.current = { id, contextId };
        this.steps.captured(id, contextId);
      },
      accepted: (id) => this.steps.accepted(id),
      failed: (id, message) => this.steps.failed(id, { message }),
      stopped: () => this.giveUp({ code: "cancelled" }),
    };
  }

  private get isActive(): boolean {
    return this.isPresenting && this.isLoaded && this.options.isSkipped !== true;
  }

  state(): OnboardingState {
    const { steps, isActive } = this;
    const { firstReplyDate } = steps.progress;
    return {
      isPresented: isActive && steps.isPresented,
      stage: steps.stage,
      isRepairing: steps.isRepairing,
      model: this.models.check,
      request: steps.request,
      sampleFailed: steps.sampleFailed,
      saveFailed: steps.saveFailed,
      ...(firstReplyDate === undefined ? {} : { firstReply: { date: firstReplyDate, ...(steps.firstReplyText === undefined ? {} : { text: steps.firstReplyText }) } }),
    };
  }

  // MARK: What client-core tells it

  setPresenting(isPresenting: boolean): void {
    if (this.isPresenting === isPresenting) return;
    this.isPresenting = isPresenting;
    this.options.permissions.setWatching(isPresenting);
    if (isPresenting && this.isConnected) this.models.refresh();
    this.began();
  }

  /** The milestones are read once: from then on this client is the one that writes them. */
  settingsChanged({ app }: SettingsState): void {
    if (this.isLoaded || !app) return;
    this.isLoaded = true;
    // An unreadable file reads as a fresh install's, but somebody has used Picky here. So has whoever has settings without milestones.
    const saved = app.file === "unreadable" ? undefined : app.values.onboardingProgress as OnboardingProgress | undefined;
    this.steps.load(saved ?? { practiceStarted: false, completion: "legacy" });
    this.restoreReply(this.options.messages());
    this.began();
  }

  connected(): void {
    this.isConnected = true;
    if (this.isPresenting) this.models.refresh();
  }

  disconnected(): void {
    this.isConnected = false;
    this.models.disconnected();
    this.giveUp({ code: "interrupted" });
  }

  permissionsChanged(): void {
    this.refresh();
  }

  receive(frame: HostFrame): void {
    this.models.receive(frame);
    if (frame.type === "mainMessagesSnapshot") this.restoreReply(frame.messages as PickyMainAgentMessage[]);
    else if (frame.type === "quickReply") this.replied(frame as QuickReply);
    else if (frame.type === "mainTurnSettled" && frame.isFinal === true && this.current?.contextId === frame.contextId) {
      // It stays followed: a real reply that still comes counts.
      if (this.current) this.steps.failed(this.current.id, { code: "noReply" });
    }
  }

  // MARK: What asks it

  /** Whether a request may start now. If not, setup comes to the front. */
  admit(): boolean {
    if (!this.isActive) return true;
    this.refresh();
    const readiness = this.readiness();
    // Whoever has used Picky does not wait for the first list of models; only a real "no" holds a request back.
    const isStillChecking = this.steps.progress.completion !== undefined && readiness.model.kind === "checking";
    if (allGranted(readiness) && (canStartRequests(readiness) || isStillChecking)) return true;
    this.steps.requestPresentation();
    return false;
  }

  checkModels(): void {
    this.models.refresh();
  }

  async openSample(isRetry: boolean): Promise<void> {
    const { openFile, samplePages, language, log } = this.options;
    if (!this.isActive || !this.admit() || !["ready", "practice"].includes(this.steps.stage)) return;
    try {
      if (!openFile || samplePages === undefined) throw new Error("there is no page or nobody to open it");
      await openFile(join(samplePages, language() === "ko" ? "onboarding-sample-ko.html" : "onboarding-sample.html"));
    } catch (error) {
      log("the sample page did not open", { error: errorMessage(error) });
      return this.steps.sampleNotOpened();
    }
    this.steps.sampleOpened(isRetry);
  }

  // MARK: Private

  /** Once per run, when it is known whether there is something to set up. */
  private began(): void {
    this.refresh();
    if (!this.isActive || this.hasShownAtLaunch) return;
    this.hasShownAtLaunch = true;
    if (this.steps.isPresented) this.options.openHub?.();
  }

  private readiness(): Readiness {
    const { list } = this.options.permissions;
    // Not asked yet is not missing.
    return list === null ? { model: { kind: "checking" }, permissions: [] } : { model: this.models.check, permissions: list };
  }

  private refresh(): void {
    if (!this.isActive) return this.options.onChanged();
    this.steps.updateReadiness(this.readiness());
    // The list proves that the daemon answers, so a slow start does not read as a failed account.
    if (this.models.check.kind !== "ready" || this.hasReadAccounts) return;
    this.hasReadAccounts = true;
    void this.options.accounts.refreshAll();
  }

  private giveUp(problem: PracticeProblem): void {
    if (this.current) this.steps.failed(this.current.id, problem);
    this.current = undefined;
  }

  private replied({ contextId, text, presentation, replyKind, isError, isFinal }: QuickReply): void {
    if (isFinal === false || !this.current || this.current.contextId !== contextId) return;
    if (isError === true || replyKind === "error" || NO_REPLY_CODES.has(presentation?.code)) return this.steps.failed(this.current.id, { message: text, ...(presentation ? { presentation } : {}) });
    if (!REPLY_KINDS.has(replyKind)) return;
    // The daemon wrote it into the conversation first. Its time there is how it is found again.
    const message = this.options.messages().filter((candidate) => candidate.role === "assistant" && candidate.text === text).at(-1);
    if (message) this.steps.replied(contextId, message.text, swiftDate(message.createdAt));
  }

  private restoreReply(messages: readonly PickyMainAgentMessage[]): void {
    this.steps.restoreReply(messages.filter(({ role }) => role === "assistant").map(({ text, createdAt }) => ({ text, date: swiftDate(createdAt) })));
  }
}
