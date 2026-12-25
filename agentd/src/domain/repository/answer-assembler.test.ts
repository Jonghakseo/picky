import { describe, expect, it } from "vitest";
import { RepositoryAnswerAssembler, RepositoryAnswerError } from "./answer-assembler.js";

describe("RepositoryAnswerAssembler", () => {
  // parity: P06-018
  it("joins the parts in order and returns the fingerprint on the final part", () => {
    const assembler = new RepositoryAnswerAssembler();
    expect(assembler.accept({ part: 0, final: false, body: '{"kind":' })).toBeUndefined();
    expect(assembler.accept({ part: 1, final: false, body: '"sum' })).toBeUndefined();
    expect(assembler.accept({ part: 2, final: true, body: 'mary"}', fingerprint: "abc" })).toEqual({
      text: '{"kind":"summary"}',
      fingerprint: "abc",
    });
  });

  it("answers from a single final part", () => {
    expect(new RepositoryAnswerAssembler().accept({ part: 0, final: true, body: "{}", fingerprint: "f" })).toEqual({ text: "{}", fingerprint: "f" });
  });

  it("refuses a part out of order, a duplicate, and a gap", () => {
    const outOfOrder = new RepositoryAnswerAssembler();
    expect(() => outOfOrder.accept({ part: 1, final: false, body: "b" })).toThrow(RepositoryAnswerError);

    const duplicate = new RepositoryAnswerAssembler();
    duplicate.accept({ part: 0, final: false, body: "a" });
    expect(() => duplicate.accept({ part: 0, final: false, body: "a" })).toThrow(RepositoryAnswerError);

    const gap = new RepositoryAnswerAssembler();
    gap.accept({ part: 0, final: false, body: "a" });
    expect(() => gap.accept({ part: 2, final: true, body: "c", fingerprint: "f" })).toThrow(RepositoryAnswerError);
  });

  it("refuses a part after the final one and a final part without a fingerprint", () => {
    const finished = new RepositoryAnswerAssembler();
    finished.accept({ part: 0, final: true, body: "{}", fingerprint: "f" });
    expect(() => finished.accept({ part: 1, final: true, body: "{}", fingerprint: "f" })).toThrow(RepositoryAnswerError);

    expect(() => new RepositoryAnswerAssembler().accept({ part: 0, final: true, body: "{}" })).toThrow(RepositoryAnswerError);
  });
});
