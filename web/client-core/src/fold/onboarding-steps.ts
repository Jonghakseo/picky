/**
 * The steps of first-run setup: a port of `Picky/Onboarding/PickyOnboardingStore.swift`. The step follows from what is there now (accounts,
 * permissions) and from three stored milestones; it recognizes the one reply that finishes the practice. It captures, sends and asks for
 * nothing itself.
 */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { ModelCheck, OnboardingStage, PracticeProblem, PracticeRequest } from "../page/protocol-onboarding";

export type OnboardingProgress = AppSettings["onboardingProgress"];

export interface Readiness {
  model: ModelCheck;
  permissions: ReadonlyArray<{ isGranted: boolean }>;
}

export const allGranted = ({ permissions }: Readiness): boolean => permissions.every(({ isGranted }) => isGranted);
/** What every way in checks before it captures or sends. */
export const canStartRequests = (readiness: Readiness): boolean => readiness.model.kind === "ready" && allGranted(readiness);

interface Tracked {
  phase: Exclude<PracticeRequest, { kind: "idle" }>;
  contextId?: string;
}

export interface OnboardingStepsOptions {
  /** Saves the milestones and no other setting. */
  save(progress: OnboardingProgress): Promise<void>;
  onChanged(): void;
  /** A way in was held back: setup should come to the front. Nothing else calls it. */
  onRequestPresentation(): void;
}

export class OnboardingSteps {
  /** Nobody is sent through setup before `load`. */
  progress: OnboardingProgress = { practiceStarted: false, completion: "legacy" };
  isPresented = false;
  isRepairing = false;
  sampleFailed = false;
  saveFailed = false;
  /** Kept in memory only: the conversation has the reply. */
  firstReplyText?: string;
  private readiness: Readiness = { model: { kind: "checking" }, permissions: [] };
  /** In the order they began; the newest decides what is shown. */
  private readonly requests = new Map<string, Tracked>();
  private hasReachedReady = false;
  private sawMissingPermission = false;
  private permissionsConfirmed = false;
  private hasAcknowledgedSaveFailure = false;
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly options: OnboardingStepsOptions) {}

  /** The milestones as they were saved. */
  load(progress: OnboardingProgress): void {
    this.progress = progress;
    this.isPresented = progress.completion === undefined;
    this.permissionsConfirmed = progress.practiceStarted || progress.completion !== undefined || progress.firstReplyDate !== undefined;
  }

  get isPracticing(): boolean {
    const { completion, practiceStarted, firstReplyDate } = this.progress;
    return completion === undefined && practiceStarted && firstReplyDate === undefined;
  }

  get stage(): OnboardingStage {
    const { progress, readiness } = this;
    if (progress.completion !== undefined) {
      if (!this.isRepairing) return "completed";
      if (readiness.model.kind !== "ready") return "account";
      return allGranted(readiness) ? "completed" : "permissions";
    }
    if (progress.firstReplyDate !== undefined) return "reply";
    // A short look at the models again does not throw the user back.
    if (readiness.model.kind !== "ready" && !(readiness.model.kind === "checking" && this.hasReachedReady)) return "account";
    if (!allGranted(readiness) || (this.sawMissingPermission && !this.permissionsConfirmed)) return "permissions";
    return progress.practiceStarted ? "practice" : "ready";
  }

  get request(): PracticeRequest {
    return [...this.requests.values()].at(-1)?.phase ?? { kind: "idle" };
  }

  // MARK: Readiness

  updateReadiness(readiness: Readiness): void {
    this.readiness = readiness;
    if (!allGranted(readiness)) this.sawMissingPermission = true;
    if (canStartRequests(readiness)) {
      this.hasReachedReady = true;
      if (this.isRepairing) this.endRepair();
    }
    this.options.onChanged();
  }

  confirmPermissions(): void {
    if (!allGranted(this.readiness)) return;
    this.permissionsConfirmed = true;
    this.options.onChanged();
  }

  // MARK: Presentation

  requestPresentation(): void {
    if (this.progress.completion !== undefined && !this.isRepairing && !canStartRequests(this.readiness)) {
      this.isRepairing = true;
      this.updatePresentation();
    }
    if (this.isPresented) this.options.onRequestPresentation();
  }

  endRepair(): void {
    this.isRepairing = false;
    this.updatePresentation();
  }

  /** Setup closes for this run; the milestone stays unsaved. */
  acknowledgeSaveFailure(): void {
    this.hasAcknowledgedSaveFailure = true;
    this.updatePresentation();
  }

  retrySave(): void {
    this.write(this.progress);
  }

  /** Ignored until everything is there, so skipping cannot get around the gate. */
  finish(): void {
    if (!["ready", "practice", "reply"].includes(this.stage)) return;
    this.requests.clear();
    this.commit({ ...this.progress, completion: this.progress.firstReplyDate === undefined ? "skipped" : "firstReply" });
  }

  // MARK: Practice

  /** The sample page really opened. Only that arms the practice. */
  sampleOpened(isRetry: boolean): void {
    this.sampleFailed = false;
    if (this.stage === "ready") this.commit({ ...this.progress, practiceStarted: true });
    // A request still under way keeps its place; a late reply to a failed one ends nothing.
    if (isRetry) for (const [id, { phase }] of this.requests) if (phase.kind === "failed") this.requests.delete(id);
    this.options.onChanged();
  }

  sampleNotOpened(): void {
    this.sampleFailed = true;
    this.options.onChanged();
  }

  /** A typed request begins, also one sent again under its id. Without an armed practice it is nobody's business here. */
  began(id: string): void {
    if (!this.isPracticing) return;
    const { contextId } = this.requests.get(id) ?? {};
    this.requests.delete(id);
    this.requests.set(id, { phase: { kind: "preparing" }, ...(contextId === undefined ? {} : { contextId }) });
    this.options.onChanged();
  }

  /** Before it is sent, so that a reply cannot be faster. */
  captured(id: string, contextId: string): void {
    this.change(id, ({ phase }) => ({ contextId, phase: phase.kind === "waitingForReply" ? phase : { kind: "sending" } }));
  }

  accepted(id: string): void {
    this.change(id, (request) => ({ ...request, phase: { kind: "waitingForReply" } }));
  }

  failed(id: string, problem: PracticeProblem): void {
    this.change(id, (request) => ({ ...request, phase: { kind: "failed", problem } }));
  }

  replied(contextId: string, text: string, date: number): void {
    if (!this.isPracticing || text.trim() === "" || ![...this.requests.values()].some((request) => request.contextId === contextId)) return;
    this.requests.clear();
    this.firstReplyText = text;
    this.commit({ ...this.progress, firstReplyDate: date });
  }

  /** After a restart the reply is found by its time. `date` as in the settings. */
  restoreReply(replies: ReadonlyArray<{ text: string; date: number }>): void {
    const { firstReplyDate } = this.progress;
    if (firstReplyDate === undefined || this.firstReplyText !== undefined) return;
    this.firstReplyText = replies.filter(({ date }) => Math.abs(date - firstReplyDate) < 0.001).at(-1)?.text;
    this.options.onChanged();
  }

  // MARK: Private

  private change(id: string, next: (request: Tracked) => Tracked): void {
    const request = this.requests.get(id);
    if (!request) return;
    this.requests.set(id, next(request));
    this.options.onChanged();
  }

  /** The screen moves on at once; the write follows. */
  private commit(progress: OnboardingProgress): void {
    this.progress = progress;
    this.updatePresentation();
    this.write(progress);
  }

  private write(progress: OnboardingProgress): void {
    this.writes = this.writes.then(() => this.options.save(progress)).then(
      () => { this.saveFailed = false; },
      () => {
        this.saveFailed = true;
        this.hasAcknowledgedSaveFailure = false;
      },
    ).then(() => this.updatePresentation());
  }

  /** An end that was not saved is not hidden. */
  private updatePresentation(): void {
    this.isPresented = this.progress.completion === undefined || this.isRepairing || (this.saveFailed && !this.hasAcknowledgedSaveFailure);
    this.options.onChanged();
  }
}
