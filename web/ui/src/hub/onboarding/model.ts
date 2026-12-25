/** What the first-run setup is given and what it asks for (`PickyOnboardingStore`, `PickyOnboardingActions`). Whoever hosts it decides the step. */
import { currentPlatform } from "picky:platform";
import type { SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import { LOGIN_PROVIDERS, NO_PROVIDER_STATE, type AccountsState, type LoginMethod, type LoginProvider, type ProviderState } from "../settings/model/accounts";
import type { PermissionRow, PermissionTarget } from "../settings/model/permissions";
import { keyCaps } from "../settings/model/shortcuts";
import type { LoginItemState } from "../settings/model/types";

export type OnboardingStage = "account" | "permissions" | "ready" | "practice" | "reply" | "completed";
export type StepState = "done" | "active" | "pending" | "attention";

export interface OnboardingData {
  stage: OnboardingStage;
  /** Setup was finished once and something is missing now. */
  isRepairing: boolean;
  /** The last milestone is not saved. */
  saveFailed: boolean;
  /** "No account" and "could not check" are told apart. */
  model: { kind: "checking" | "ready" | "missing" } | { kind: "failed"; message: string };
  accounts: AccountsState["providers"];
  /** What this system asks for, in its order. */
  permissions: readonly PermissionRow[];
  /** `message` is empty when the cause is not known. */
  request: { kind: "idle" | "preparing" | "sending" | "waitingForReply" } | { kind: "failed"; message: string };
  sampleFailed: boolean;
  /** Absent when the conversation does not have the reply any more. */
  firstReply?: string;
  /** The user's Quick Input shortcut in words (`shortcutLabel`). */
  shortcut: string;
  /** Absent where the shell has no such switch. */
  loginItem?: LoginItemState;
}

/** Each is one press of the user. Setup starts none of them itself. */
export interface OnboardingActions {
  signIn(provider: LoginProvider, method: LoginMethod): void;
  reopenSignIn(provider: LoginProvider): void;
  cancelSignIn(provider: LoginProvider): void;
  copyCode(code: string): void;
  openUrl(url: string): void;
  checkModels(): void;
  requestPermission(target: PermissionTarget): void;
  confirmPermissions(): void;
  openSample(isRetry: boolean): void;
  /** To the clipboard only: it is never sent for the user. */
  copyExample(text: string): void;
  /** Ends setup where it is. */
  finish(): void;
  /** Ends setup and shows the first reply in the conversation. */
  openConversation(): void;
  retrySave(): void;
  continueUnsaved(): void;
  /** Leaves setup for now and closes the window. */
  continueLater(): void;
  openSettings(): void;
  openHelp(): void;
  setLoginItem(isOn: boolean): void;
  openLoginItems(): void;
}

/** The ones setup offers. Google AI Ultra has terms of its own to read, in the settings. */
export const OFFERED: readonly LoginProvider[] = ["openai-codex", "anthropic"];
export const PROVIDER_TEXT: Record<LoginProvider, { titleKey: string; detailKey: string; nameKey: string }> = {
  "openai-codex": { titleKey: "onboarding.account.chatgpt.title", detailKey: "onboarding.account.chatgpt.detail", nameKey: "onboarding.account.chatgpt.name" },
  anthropic: { titleKey: "onboarding.account.claude.title", detailKey: "onboarding.account.claude.detail", nameKey: "onboarding.account.claude.name" },
  "google-ai-ultra": { titleKey: "settings.oauth.provider.googleAiUltra.title", detailKey: "settings.oauth.provider.googleAiUltra.subtitle", nameKey: "settings.oauth.provider.googleAiUltra.title" },
};
export const PERMISSION_ICON: Record<PermissionTarget, SymbolName> = { microphone: "mic", accessibility: "keyboard", screenRecording: "record.circle", browserContent: "macwindow" };

export const stateOf = (accounts: OnboardingData["accounts"], provider: LoginProvider): ProviderState => accounts[provider] ?? NO_PROVIDER_STATE;
export const isConnected = (accounts: OnboardingData["accounts"], provider: LoginProvider): boolean => stateOf(accounts, provider).status.kind === "configured";
export const signingIn = (accounts: OnboardingData["accounts"]): LoginProvider | undefined => LOGIN_PROVIDERS.find((provider) => stateOf(accounts, provider).status.kind === "signingIn");
/** A sign-in that was started in the settings joins the ones offered here, so it is not hidden. */
export const listedWhile = (provider: LoginProvider): readonly LoginProvider[] => (OFFERED.includes(provider) ? OFFERED : [...OFFERED, provider]);

/** The three marks at the top. */
export function stepStates({ stage, isRepairing, request }: Pick<OnboardingData, "stage" | "isRepairing" | "request">): [StepState, StepState, StepState] {
  // Whoever repairs an account made a first request long ago.
  const third = isRepairing ? "done" : "pending";
  switch (stage) {
    case "account": return ["active", "pending", third];
    case "permissions": return ["done", "active", third];
    case "ready": return ["done", "done", "active"];
    case "practice": return ["done", "done", request.kind === "failed" ? "attention" : "active"];
    case "reply":
    case "completed": return ["done", "done", "done"];
  }
}

/** Which account is connected, and where its sign-in came from when setup never asked for one. */
export function connectedText(accounts: OnboardingData["accounts"]): string {
  const names = LOGIN_PROVIDERS.filter((provider) => isConnected(accounts, provider)).map((provider) => {
    const name = t(PROVIDER_TEXT[provider].nameKey);
    return stateOf(accounts, provider).accounts.find(({ isActive }) => isActive)?.isImportedFromPi ? t("onboarding.ready.account.fromPi", name) : name;
  });
  return names.length === 0 ? t("onboarding.ready.account.noName") : t("onboarding.ready.account", names.join(", "));
}

const WINDOWS_KEYS: Readonly<Record<string, string>> = { control: "Ctrl", option: "Alt", command: "Windows" };

/** The keys as words: "Ctrl twice", "Ctrl + Shift + Space". */
export function shortcutLabel(shortcut: AppSettings["quickInputShortcut"], isWindows = currentPlatform().windows): string {
  const names = keyCaps(shortcut).map(({ label, spoken = label }) => (isWindows ? WINDOWS_KEYS[spoken] : undefined) ?? spoken.replace(/(^|\s)\S/g, (first) => first.toUpperCase()));
  return shortcut.kind === "doubleTapModifier" && names[0] !== undefined ? t("onboarding.shortcut.twice", names[0]) : names.join(" + ");
}
