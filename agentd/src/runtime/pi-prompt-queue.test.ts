import { expect, it } from "vitest";
import { PiPromptQueue } from "./pi-prompt-queue.js";

it("keeps a held prompt editable and sends it later when its hand-over fails before Pi is asked", async () => {
  const queue = new PiPromptQueue("session", 10);
  queue.enqueueDuringCompaction({ text: "ALPHA", imagePaths: [] }, "followUp");
  const sent: string[] = [];
  const errors: unknown[] = [];
  let commandsFail = true;
  const flush = () => queue.flushCompactionQueue({
    willRetry: false,
    isBlocked: () => false,
    isStreaming: () => true,
    followUpsYield: () => false,
    canQueue: () => {
      if (commandsFail) throw new Error("extension registry unavailable");
      return true;
    },
    startPrompt: async () => true,
    queuePrompt: async (prompt) => { sent.push(prompt.text); },
    withdraw: () => false,
    onQueueChanged: () => undefined,
    onError: (error) => errors.push(error),
  });

  await flush();
  expect(errors).toEqual([new Error("extension registry unavailable")]);
  expect(queue.heldHandoff("followUp", 0)).toBeUndefined();
  expect(queue.replaceHeldFollowUp(0, "ALPHA, edited")).toBe(true);

  commandsFail = false;
  await flush();
  expect(sent).toEqual(["ALPHA, edited"]);
});
