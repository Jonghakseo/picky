import { afterEach, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { FeedbackBroker } from "./feedback-broker.js";

afterEach(() => { vi.useRealTimers(); });

const report = { category: "bug", message: "x", diagnostics: "off", attachmentPaths: [] } as unknown as Parameters<FeedbackBroker["request"]>[0];

// parity: P25-108
it("tells the CLI at once that no app can take the report, and gives an app 120 seconds to confirm it", async () => {
  vi.useFakeTimers();
  let app: WebSocket | undefined;
  const broker = new FeedbackBroker({ firstFeedbackApp: () => app, send: () => {} } as ConstructorParameters<typeof FeedbackBroker>[0]);
  await expect(broker.request(report)).rejects.toMatchObject({ code: "APP_FEEDBACK_UNAVAILABLE" });

  app = {} as WebSocket;
  let failure: unknown;
  broker.request(report).catch((error: unknown) => { failure = error; });
  await vi.advanceTimersByTimeAsync(119_999);
  expect(failure).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(failure).toMatchObject({ code: "APP_FEEDBACK_TIMEOUT" });
});
