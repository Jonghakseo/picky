/** First-run setup. client-core decides the step from what is really there; the accounts and permissions have topics of their own. */
import type { PickyMainAgentMessage } from "@src/protocol";

export type OnboardingStage = "account" | "permissions" | "ready" | "practice" | "reply" | "completed";

/** "No account" and "could not check" stay apart. */
export type ModelCheck = { kind: "checking" | "ready" | "missing" } | { kind: "failed"; message?: string };

/** `message` is the main agent's reply or the reason a request did not leave; the codes are worded by the page. */
export type PracticeProblem = { code: "cancelled" | "interrupted" | "noReply" } | ({ message: string } & Pick<PickyMainAgentMessage, "presentation">);

export type PracticeRequest =
  | { kind: "idle" }
  /** The screen is being captured. Nothing was sent yet. */
  | { kind: "preparing" }
  | { kind: "sending" }
  | { kind: "waitingForReply" }
  | { kind: "failed"; problem: PracticeProblem };

export interface OnboardingState {
  /** Setup stands in the place of the Hub's pages. Always false for a client that is not the user's desktop. */
  isPresented: boolean;
  /** `completed` while presented: finishing could not be saved. */
  stage: OnboardingStage;
  /** Setup was finished once, and an account or a permission is missing now. */
  isRepairing: boolean;
  model: ModelCheck;
  request: PracticeRequest;
  sampleFailed: boolean;
  /** The last milestone is not saved. */
  saveFailed: boolean;
  /** `date`: seconds since 2001, as the settings keep it. `text` is absent when the conversation does not have the reply any more. */
  firstReply?: { date: number; text?: string };
}

type Plain = { args: Record<string, never>; result: null };

/** Each does nothing in a step it does not belong to. */
export interface OnboardingCommands {
  "onboarding.checkModels": Plain;
  /** "Continue" after everything was allowed. */
  "onboarding.confirmPermissions": Plain;
  /**
   * Opens the sample page in the user's browser; only then the practice begins. `isRetry` also forgets the attempts that failed. What is
   * wrong with the page is in `sampleFailed`.
   */
  "onboarding.openSample": { args: { isRetry?: boolean }; result: null };
  /** Ends setup from the ready, practice or reply step. */
  "onboarding.finish": Plain;
  "onboarding.retrySave": Plain;
  "onboarding.continueUnsaved": Plain;
  /** Leaves a repair for now. The next request that is held back opens it again. */
  "onboarding.continueLater": Plain;
}
