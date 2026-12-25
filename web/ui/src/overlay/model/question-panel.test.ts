/** `PickyMainQuestionPanelPolicyTests`, `PickyAskUserQuestionFormTests`. */
import { beforeAll, describe, expect, it } from "vitest";
import type { PickyExtensionUiRequest } from "@src/protocol";
import { reviewStrings } from "../../../tools/review-harness/strings.mjs";
import { setLocale, type StringTables } from "../../i18n";
import { formAnswerPayload } from "../../room/policy/question";
import { acceptsVoiceAnswer, canGoOn, isLastStep, panelKey, panelRequest, reducePanel, secondsLeft, vaultApproval, type PanelEvent, type PanelState } from "./question-panel";

beforeAll(() => {
  (globalThis as { __STRINGS__?: StringTables }).__STRINGS__ = reviewStrings() as StringTables;
  setLocale("en");
});

const AT = "2026-12-01T00:00:00.000Z";
const request = (id: string, questions: PickyExtensionUiRequest["questions"], more: Partial<PickyExtensionUiRequest> = {}): PickyExtensionUiRequest => ({ id, sessionId: "main", method: "askUserQuestion", title: "T", questions, createdAt: AT, ...more });
const text = (id: string) => ({ id, type: "text", prompt: id }) as const;
const choice = { id: "c", type: "radio", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] } as const;
const after = (state: PanelState | undefined, ...events: PanelEvent[]): PanelState => events.reduce(reducePanel, state)!;
const opened = (asked: PickyExtensionUiRequest): PanelState => after(undefined, { type: "asked", request: asked });
const typed = (state: PanelState, id: string, value: string): PanelEvent => ({ type: "changed", form: { ...state.form, text: { ...state.form.text, [id]: value } } });

describe("a panel with several questions", () => {
  // parity: P14-182
  it("goes on only from an answered one, keeps answers on the way back, and starts a new question at step 1", () => {
    const first = opened(request("r", [text("one"), text("two")]));
    expect(after(first, { type: "next" }).step).toBe(0);
    const second = after(first, typed(first, "one", "yes"), { type: "next" });
    expect([second.step, isLastStep(second), canGoOn(second)]).toEqual([1, true, false]);
    const back = after(second, { type: "back" }, { type: "back" });
    expect([back.step, back.form.text.one]).toEqual([0, "yes"]);
    expect(after(second, { type: "asked", request: second.request }).step).toBe(1);
    expect(after(second, { type: "asked", request: request("other", [text("one"), text("two")]) })).toMatchObject({ step: 0, form: { text: {} } });
  });

  // parity: P21-161
  it("jumps back to an earlier answer and never ahead", () => {
    const third = { ...opened(request("r", [text("1"), text("2"), text("3")])), step: 1 };
    expect([after(third, { type: "jumped", step: 2 }).step, after(third, { type: "jumped", step: 1 }).step, after(third, { type: "jumped", step: 0 }).step]).toEqual([1, 1, 0]);
  });
});

describe("an answer on its way", () => {
  // parity: P14-186, P13-111
  it("holds everything still, and a refusal of this very question brings it back with its answers", () => {
    const answered = after(opened(request("r", [choice])), { type: "picked", number: 2 });
    const sending = after(answered, { type: "sent" });
    expect(after(sending, { type: "picked", number: 1 }, { type: "back" })).toBe(sending);
    expect(canGoOn(sending)).toBe(false);
    expect(after(sending, { type: "refused", requestId: "older", reason: "no" })).toBe(sending);
    const returned = after(sending, { type: "refused", requestId: "r", reason: "offline" });
    expect(returned).toEqual({ ...answered, error: "offline" });
    expect(after(returned, { type: "sent" }).error).toBeUndefined();
    expect(reducePanel(sending, { type: "asked", request: null })).toBeUndefined();
  });
});

describe("the keyboard", () => {
  const press = (key: string, more: Partial<KeyboardEvent> = {}) => ({ key, code: /\d/.test(key) ? `Digit${key}` : key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, keyCode: 0, ...more });

  // parity: P14-183
  it("picks with 1 to 9 and goes on with Return, unless a field has it or a modifier is held", () => {
    expect([press("1"), press("9"), press("0"), press("Enter"), press("x")].map((key) => panelKey(key, false))).toEqual([{ pick: 1 }, { pick: 9 }, undefined, "goOn", undefined]);
    expect([press("1"), press("Enter")].map((key) => panelKey(key, true))).toEqual([undefined, undefined]);
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) expect([press("1"), press("Enter")].map((key) => panelKey({ ...key, [modifier]: true }, false)), modifier).toEqual([undefined, undefined]);
  });

  // parity: P14-184
  it("skips with Escape, also from a field, but not while an input method composes", () => {
    expect([panelKey(press("Escape"), false), panelKey(press("Escape"), true), panelKey(press("Escape", { isComposing: true }), true), panelKey(press("Escape", { keyCode: 229 }), true)]).toEqual(["skip", "skip", undefined, undefined]);
  });

  // parity: P14-183, P21-160, P23-064
  it("takes the number after the last option for \"Type your own\" where there is one", () => {
    const answer = (number: number, allowOther?: boolean) => after(opened(request("r", [{ ...choice, options: [...choice.options], ...(allowOther === undefined ? {} : { allowOther }) }])), { type: "picked", number }).form.radio.c;
    expect([answer(2), answer(3), answer(3, false), answer(4)]).toEqual(["b", "__picky_other__", undefined, undefined]);
  });
});

describe("what Picky asks for itself", () => {
  const use = (params: object, scopes: string[] = ["once", "session"]) => request("v", [{ id: "scope", type: "radio", options: scopes.map((value) => ({ value, label: value })) }], {
    presentation: { code: "vaultUseApproval", params: { item: "a_b", requesterKind: "main", target: "GET x.io", scopes, ...params } } as PickyExtensionUiRequest["presentation"],
  });

  // parity: P14-187
  it("is no question for the voice", () => {
    expect([acceptsVoiceAnswer(request("r", [choice])), acceptsVoiceAnswer(use({}))]).toEqual([true, false]);
  });

  // parity: P14-188
  it("starts with the shortest choice, hides a lone one, and counts down only with a limit", () => {
    const state = opened(use({ timeoutSeconds: 45 }));
    expect(formAnswerPayload(state.form, state.request.questions!)).toEqual({ value: { scope: "once" } });
    expect(vaultApproval(state.request)).toEqual({ allowTitle: "Allow", showsChoice: true, deadline: Date.parse(AT) + 45_000 });
    const lone = opened(use({ route: "otpEnroll" }, ["once"]));
    expect([vaultApproval(lone.request), canGoOn(lone)]).toEqual([{ allowTitle: "Register", showsChoice: false }, true]);
    expect([secondsLeft(10_000, 0), secondsLeft(10_000, 9_001), secondsLeft(10_000, 10_001)]).toEqual([10, 1, 0]);
    expect(vaultApproval(request("r", [choice]))).toBeUndefined();
  });

  // parity: P23-068
  it("reads in the daemon's English when this build cannot read what it is about, and is still a permission", () => {
    const asked = (presentation: object) => request("n", [choice as never], { title: "Allow it?", description: "In English.", presentation: presentation as never });
    for (const unreadable of [asked({ code: "somethingNew", params: {} }), asked({ code: "connectorGmailSearch" })]) {
      expect(panelRequest(unreadable)).toBe(unreadable);
      expect(acceptsVoiceAnswer(unreadable)).toBe(false);
    }
  });

  it("names the command and the Task that ask, with their marks as typed", () => {
    expect(panelRequest(use({ route: "command", target: "KEY=\u2026 run" }))).toMatchObject({ title: "Use the \u201ca\\_b\u201d token in a command?", description: expect.stringContaining("KEY=\u2026 run") });
    expect(panelRequest(use({ requesterTask: "Night *job*" })).description).toContain("\u201cNight \\*job\\*\u201d Task");
    expect(panelRequest(use({ route: "command", requesterKind: "pickle", requesterLabel: "Fix" })).description).toContain("\u201cFix\u201d");
  });
});
