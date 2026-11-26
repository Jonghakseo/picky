import { describe, expect, it } from "vitest";
import type { PickyExtensionUiRequest } from "../protocol.js";
import { AnswerInputError, buildAnswerValue } from "./pickle-answer.js";

const base = { id: "req-1", sessionId: "p-1", createdAt: "2026-11-20T09:00:00.000Z" };
const answer = (request: Partial<PickyExtensionUiRequest>, answers: string[] = [], questions: string[] = [], cancel = false) =>
  buildAnswerValue({ ...base, method: "input", ...request } as PickyExtensionUiRequest, { answers, questions, cancel });

const form = (questions: NonNullable<PickyExtensionUiRequest["questions"]>) => ({ method: "askUserQuestion" as const, questions });

describe("buildAnswerValue", () => {
  it("answers a confirmation with yes or no words and refuses anything else", () => {
    expect(answer({ method: "confirm" }, ["Allow"])).toEqual({ value: { confirmed: true }, display: "yes" });
    expect(answer({ method: "confirm" }, ["N"]).value).toEqual({ confirmed: false });
    expect(() => answer({ method: "confirm" }, ["maybe"])).toThrow(AnswerInputError);
  });

  it("answers a select with an option by text or number, sent as the option string", () => {
    const request = { method: "select" as const, title: "Environment", options: ["Staging", "Production"] };
    expect(answer(request, ["production"]).value).toBe("Production");
    expect(answer(request, ["1"]).value).toBe("Staging");
    expect(() => answer(request, ["3"])).toThrow(/is not one of the options[\s\S]*1\) Staging\n {2}2\) Production/);
  });

  it("joins the words of a free-text answer and refuses an empty one", () => {
    expect(answer({ method: "editor" }, ["use", "the", "cache"]).value).toBe("use the cache");
    expect(() => answer({ method: "input" }, ["  "])).toThrow(/empty/);
  });

  it("cancels without an answer, and refuses --cancel with one", () => {
    expect(answer({ method: "select", options: ["a"] }, [], [], true).value).toEqual({ cancelled: true });
    expect(() => answer({ method: "select", options: ["a"] }, ["a"], [], true)).toThrow(AnswerInputError);
  });

  it("answers a one-question form with the positional answer, matching an option by label to send its value", () => {
    const request = form([{ id: " target ", type: "radio", prompt: "Where?", options: [{ value: "stg", label: "Staging" }, { value: "prd", label: "Production" }] }]);
    expect(answer(request, ["Production"])).toEqual({ value: { value: { target: "prd" } }, display: "Production" });
    // allowOther is not false: free text is the answer.
    expect(answer(request, ["a", "branch", "preview"]).value).toEqual({ value: { target: "a branch preview" } });
    // With --question it is not positional: two values are two choices, which a radio does not take.
    expect(() => answer(request, [], ["target=a", "target=b"])).toThrow(/takes one choice/);
    expect(answer(request, [], ["target=2"]).value).toEqual({ value: { target: "prd" } });
  });

  it("sends a text answer trimmed, as the app does", () => {
    const request = form([{ id: "note", type: "text", prompt: "Note" }]);
    expect(answer(request, ["  ship", "it  "])).toEqual({ value: { value: { note: "ship it" } }, display: "ship it" });
  });

  it("reads a checkbox's unquoted words as one option first, and accepts at most one answer that is not an option", () => {
    const request = form([{ id: "checks", type: "checkbox", prompt: "Checks", options: [{ value: "tests", label: "Run tests" }, { value: "lint", label: "Lint" }] }]);
    expect(answer(request, ["Run", "tests"]).value).toEqual({ value: { checks: ["tests"] } });
    expect(answer(request, ["lint", "1", "docs"]).value).toEqual({ value: { checks: ["lint", "tests", "docs"] } });
    expect(() => answer(request, ["Write", "docs"])).toThrow(/at most one answer that is not an option[\s\S]*1\) Run tests/);
    expect(() => answer(request, [], ["checks=a", "checks=b"])).toThrow(/at most one answer that is not an option/);
    // The app's selection is a set: a choice given twice is sent once, in the order first given.
    expect(answer(request, ["lint", "2", "1", "lint"]).value).toEqual({ value: { checks: ["lint", "tests"] } });
  });

  it("keys a form of several questions by id or position and fills unanswered optional ones with empty values", () => {
    const request = form([
      { type: "checkbox", prompt: "Checks", options: [{ value: "lint", label: "Lint" }, { value: "test", label: "Tests" }], allowOther: false },
      { id: "note", type: "text", prompt: "Note", required: false },
      { id: "pick", type: "radio", prompt: "Pick", options: [{ value: "a", label: "A" }], required: false },
    ]);
    expect(answer(request, [], ["q1=lint", "q1=2"]).value).toEqual({ value: { q1: ["lint", "test"], note: "", pick: null } });
  });

  it("refuses a missing required answer, positional answers to several questions, unknown keys, and an option that is not offered", () => {
    const request = form([
      { id: "a", type: "text", prompt: "A" },
      { id: "b", type: "checkbox", prompt: "B", options: [{ value: "x", label: "X" }], allowOther: false },
    ]);
    expect(() => answer(request, [], ["b=x", "a=   "])).toThrow(/"a" needs an answer/);
    expect(() => answer(request, ["x"])).toThrow(/several questions[\s\S]*a \(text\): A[\s\S]*b \(checkbox\): B/);
    expect(() => answer(request, [], ["c=1", "a=1"])).toThrow(/no question "c"/);
    expect(() => answer(request, [], ["a=1", "b=y"])).toThrow(/"y" is not one of the options of "b"/);
  });
});
