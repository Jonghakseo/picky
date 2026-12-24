import { describe, expect, it } from "vitest";

import { QuestionDraftStore } from "./question-drafts";
import { emptyFormState } from "./question";

const draft = (text: string) => ({ text, form: emptyFormState(), step: 0 });

describe("unanswered question drafts", () => {
  // parity: P01-165
  it("brings back what was typed and where the form was", () => {
    const store = new QuestionDraftStore();
    store.setDraft("q1", { text: "초안", form: { ...emptyFormState(), radio: { a: "x" } }, step: 2 });
    expect(store.draft("q1")).toMatchObject({ text: "초안", step: 2, form: { radio: { a: "x" } } });
    expect(store.draft("q2")).toBeUndefined();
  });

  it("drops a draft once the question is answered", () => {
    const store = new QuestionDraftStore();
    store.setDraft("q1", draft("a"));
    store.removeDraft("q1");
    expect(store.draft("q1")).toBeUndefined();
  });

  // parity: P01-165
  it("keeps the newest 32 requests, and editing one keeps its place", () => {
    const store = new QuestionDraftStore();
    for (let index = 0; index < 32; index += 1) store.setDraft(`q${index}`, draft(`d${index}`));
    // Editing the oldest does not make it the newest.
    store.setDraft("q0", draft("edited"));
    store.setDraft("q32", draft("d32"));
    expect(store.draft("q0")).toBeUndefined();
    expect(store.draft("q1")).toBeDefined();
    expect(store.draft("q32")).toBeDefined();
  });
});
