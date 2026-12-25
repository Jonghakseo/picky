/** The words and marks of first-run setup (`PickyOnboardingView`, `PickyOnboardingReadyStep`, `PickyOnboardingActions`). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderState } from "../settings/model/accounts";
import { connectedText, listedWhile, shortcutLabel, signingIn, stepStates } from "./model";

vi.mock("../../i18n", () => ({ t: (key: string, ...args: unknown[]) => [key, ...args].join("|") }));

const CONTROL = 262_144;
const SHIFT = 131_072;
const COMMAND = 1_048_576;
const configured = (more = {}): ProviderState => ({ status: { kind: "configured" }, accounts: [{ id: "a", isActive: true, ...more }] });

beforeEach(() => vi.clearAllMocks());

describe("the marks at the top", () => {
  // parity: P26-058
  it("follow the step, and a repair keeps the first request as done", () => {
    const idle = { kind: "idle" } as const;
    const states = (stage: Parameters<typeof stepStates>[0]["stage"], isRepairing = false) => stepStates({ stage, isRepairing, request: idle });
    expect([states("account"), states("permissions"), states("ready"), states("practice"), states("reply")]).toEqual([
      ["active", "pending", "pending"], ["done", "active", "pending"], ["done", "done", "active"], ["done", "done", "active"], ["done", "done", "done"],
    ]);
    expect([states("account", true), states("permissions", true)]).toEqual([["active", "pending", "done"], ["done", "active", "done"]]);
    expect(stepStates({ stage: "practice", isRepairing: false, request: { kind: "failed", message: "" } })).toEqual(["done", "done", "attention"]);
  });
});

describe("the words", () => {
  // parity: P26-078
  it("name each connected account and the one that came from the Pi CLI", () => {
    expect(connectedText({})).toBe("onboarding.ready.account.noName");
    expect(connectedText({ "openai-codex": configured(), anthropic: configured({ isImportedFromPi: true }) })).toBe("onboarding.ready.account|onboarding.account.chatgpt.name, onboarding.ready.account.fromPi|onboarding.account.claude.name");
  });

  // parity: P26-082
  it("name the shortcut by the keys of the keyboard", () => {
    const twice = { kind: "doubleTapModifier", modifiers: CONTROL } as const;
    const combination = { kind: "modifierCombo", modifiers: CONTROL + SHIFT, keyCode: 49 } as const;
    expect([shortcutLabel(twice, true), shortcutLabel(twice, false)]).toEqual(["onboarding.shortcut.twice|Ctrl", "onboarding.shortcut.twice|Control"]);
    expect([shortcutLabel(combination, true), shortcutLabel(combination, false)]).toEqual(["Ctrl + Shift + Space", "Control + Shift + Space"]);
    expect(shortcutLabel({ kind: "modifierCombo", modifiers: COMMAND, keyCode: 40 }, true)).toBe("Windows + K");
  });
});

// parity: P26-069, P19-102
it("a sign-in from the settings joins the two that setup offers", () => {
  expect(listedWhile("anthropic")).toEqual(["openai-codex", "anthropic"]);
  expect(listedWhile("google-ai-ultra")).toEqual(["openai-codex", "anthropic", "google-ai-ultra"]);
  expect(signingIn({ "google-ai-ultra": { status: { kind: "signingIn", method: "browser" }, accounts: [] } })).toBe("google-ai-ultra");
});
