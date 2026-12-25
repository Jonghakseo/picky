/** First-run setup in each of its states. `&stage=` and the rest go in the address; `onboarding.set` changes it from a check. */
import { signal } from "@preact/signals";
import type { OnboardingActions, OnboardingData } from "../../src/hub/onboarding/model";
import type { AppSettings } from "../../src/hub/settings/model/types";
import type { ProviderState } from "../../src/hub/settings/model/accounts";
import { calls } from "./fixture";

const query = new URLSearchParams(location.search);
const connected = (more = {}): ProviderState => ({ status: { kind: "configured" }, accounts: [{ id: "a", label: "a@example.com", isActive: true, ...more }] });
const none: ProviderState = { status: { kind: "notConfigured" }, accounts: [] };

const START: OnboardingData = {
  stage: "account", isRepairing: false, saveFailed: false, model: { kind: "missing" }, accounts: { "openai-codex": none, anthropic: none, "google-ai-ultra": none },
  permissions: [{ target: "microphone", isGranted: false }], request: { kind: "idle" }, sampleFailed: false, shortcut: "",
};
const LATER: Partial<OnboardingData> = { model: { kind: "ready" }, accounts: { ...START.accounts, anthropic: connected() }, permissions: [{ target: "microphone", isGranted: true }] };
const REPLY = "Day 1 is Seongsu, for cafes and pop-up stores.\nDay 2 is Gyeongbokgung and Bukchon.\nDays 3 and 4 are the Han River, lunch, and the airport.";
export const STAGES: Record<string, Partial<OnboardingData>> = {
  account: {},
  permissions: { ...LATER, stage: "permissions", permissions: START.permissions },
  ready: { ...LATER, stage: "ready" },
  practice: { ...LATER, stage: "practice" },
  failed: { ...LATER, stage: "practice", request: { kind: "failed", message: "Sign in to Claude again." } },
  reply: { ...LATER, stage: "reply", firstReply: REPLY },
  unsaved: { ...LATER, stage: "completed", saveFailed: true },
};

export const onboardingData = signal<OnboardingData>({ ...START, ...STAGES[query.get("stage") ?? "account"] });
/** Null leaves setup. */
export const isOnboarding = signal(query.has("stage"));

const record = <Name extends keyof OnboardingActions>(name: Name): OnboardingActions[Name] => ((...values: unknown[]) => void calls.push([name, ...values])) as OnboardingActions[Name];
const NAMES = ["signIn", "reopenSignIn", "cancelSignIn", "copyCode", "openUrl", "checkModels", "requestPermission", "confirmPermissions", "openSample", "copyExample", "finish", "openConversation", "retrySave", "continueUnsaved", "continueLater", "openSettings", "openHelp", "setLoginItem", "openLoginItems"] as const satisfies readonly (keyof OnboardingActions)[];
export const onboardingActions = Object.fromEntries(NAMES.map((name) => [name, record(name)])) as unknown as OnboardingActions;

/** The user's Quick Input shortcut, control twice at first. */
export const quickInput = signal<AppSettings["quickInputShortcut"]>({ kind: "doubleTapModifier", modifiers: 262_144 });

export const setup = {
  quickInput,
  set: (part: Partial<OnboardingData>): void => { onboardingData.value = { ...onboardingData.value, ...part }; },
  account: (id: keyof OnboardingData["accounts"], state: Partial<ProviderState>): void => {
    const { accounts } = onboardingData.value;
    setup.set({ accounts: { ...accounts, [id]: { ...none, ...state } } });
  },
  stages: STAGES,
};
