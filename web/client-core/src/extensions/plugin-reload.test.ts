import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostCommandError, HostNoAnswerError, HostNotConnectedError } from "../host/errors";
import type { HostStreamListener } from "../host/host-client";
import { PluginReload } from "./plugin-reload";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function world() {
  const sent: HostStreamListener[] = [];
  const line = { isUp: true };
  const reload = new PluginReload({
    openStream: (_command, listener) => {
      if (!line.isUp) throw new HostNotConnectedError();
      sent.push(listener);
      return { id: `id-${sent.length}`, close: () => {} };
    },
    onChanged: () => {},
  });
  const reached = (daemonCount: number, commandId = `id-${sent.length}`) => reload.receive({ type: "commandFanout", commandId, daemonCount });
  const answered = (part: object = {}) => reload.receive({ type: "pluginsReloaded", requestId: `id-${sent.length}`, failedCount: 0, ...part });
  return { reload, sent, line, reached, answered, state: () => reload.state() };
}

// parity: P10-121, P23-197, P23-008
it("is done when every daemon that got it answered, and counts no other client's reload", () => {
  const { reload, reached, answered, state } = world();
  reload.noteChanged();
  reached(2);
  answered({ requestId: "another" });
  answered();
  expect(state()).toMatchObject({ isReloading: true, hasPendingChanges: true });
  answered();
  expect(state()).toEqual({ isReloading: false, hasPendingChanges: false, error: null, finished: 1 });
});

// parity: P10-120
it("follows changes made meanwhile with exactly one more", () => {
  const { reload, sent, reached, answered, state } = world();
  reload.noteChanged();
  reload.noteChanged();
  reload.noteChanged();
  reached(1);
  answered();
  expect([sent.length, state().isReloading]).toEqual([2, true]);
  reached(1);
  answered();
  expect([sent.length, state().hasPendingChanges]).toEqual([2, false]);
});

// parity: P10-122, P09-033, P20-208
it("names what went wrong and keeps the change pending", () => {
  const { reload, sent, reached, answered, state } = world();
  reload.noteChanged();
  reached(1);
  vi.advanceTimersByTime(60_000);
  expect(state()).toMatchObject({ isReloading: false, hasPendingChanges: true, error: { code: "timeout" } });
  reload.reload();
  reached(1);
  answered({ failedCount: 1 });
  expect(state()).toMatchObject({ hasPendingChanges: true, error: { code: "sessions" } });
  reload.reload();
  sent.at(-1)!.onFail(new HostCommandError("no such command", "failed"));
  expect(state()).toMatchObject({ isReloading: false, error: { code: "refused", message: "no such command" } });
});

// parity: P10-123
it("is tried again when the Host is back, but not when a conversation failed or the Host refused", () => {
  const { reload, sent, line, reached, answered, state } = world();
  line.isUp = false;
  reload.noteChanged();
  expect(state().error).toEqual({ code: "disconnected" });
  line.isUp = true;
  reload.connected();
  expect(sent).toHaveLength(1);
  sent[0]!.onFail(new HostNoAnswerError("lost", "disconnected"));
  reload.connected();
  expect(sent).toHaveLength(2);
  reached(1);
  answered({ failedCount: 1 });
  reload.connected();
  expect(sent).toHaveLength(2);
});
