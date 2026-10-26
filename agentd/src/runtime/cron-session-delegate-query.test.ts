/**
 * The child reads the cron extension's delegate through Pi's own event bus, in one synchronous query, right before it asks to sleep.
 * The extension's side is stood in for by the two handlers it registers (pi-extension's cron `index.ts`).
 */
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { CRON_SESSION_DELEGATE_INFO_CHANNEL, CRON_SESSION_DELEGATE_QUERY_CHANNEL, queryCronSessionDelegate } from "../domain/cron-session-delegate.js";

function busWithExtension(answer: unknown): ReturnType<typeof createEventBus> {
  const bus = createEventBus();
  bus.on(CRON_SESSION_DELEGATE_QUERY_CHANNEL, () => { bus.emit(CRON_SESSION_DELEGATE_INFO_CHANNEL, answer); });
  return bus;
}

it("reads the extension's answer within the query on Pi's event bus", () => {
  const bus = busWithExtension({ version: 1, available: true, modulePath: "/pkg/cron/session-delegate.mjs", agentDir: "/agent", sessionId: "pi-1", sessionFile: "/agent/sessions/pi-1.jsonl" });
  expect(queryCronSessionDelegate(bus)).toEqual({ modulePath: "/pkg/cron/session-delegate.mjs", agentDir: "/agent", piSessionId: "pi-1", piSessionFile: "/agent/sessions/pi-1.jsonl" });
});

it("reads nothing without the extension, when it does not own the session, or from an answer it cannot trust", () => {
  expect(queryCronSessionDelegate(createEventBus())).toBeUndefined();
  expect(queryCronSessionDelegate(busWithExtension({ version: 1, available: false }))).toBeUndefined();
  expect(queryCronSessionDelegate(busWithExtension({ version: 2, available: true, modulePath: "/pkg/session-delegate.mjs", agentDir: "/a", sessionId: "s", sessionFile: "/f" }))).toBeUndefined();
  // Only the package's own module, by absolute path, is ever loaded by the Host.
  expect(queryCronSessionDelegate(busWithExtension({ version: 1, available: true, modulePath: "/tmp/evil.mjs", agentDir: "/a", sessionId: "s", sessionFile: "/f" }))).toBeUndefined();
});
