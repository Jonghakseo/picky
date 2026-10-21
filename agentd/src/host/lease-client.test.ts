/**
 * The Host's own connection to the primary for lease commands: what it sends, what it waits for, and its bounds.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeNetwork, type FakeConnection } from "./__tests__/session-testkit.js";
import { DEFAULT_LEASE_TIMEOUT_MS, DEFAULT_LEND_TIMEOUT_MS, PrimaryLeaseClient } from "./lease-client.js";

afterEach(() => {
  vi.useRealTimers();
});

function setup(options: { lendTimeoutMs?: number; timeoutMs?: number } = {}) {
  const network = new FakeNetwork();
  const primary = network.addDaemon(1000);
  const client = new PrimaryLeaseClient({ connector: network.connector, primaryPort: () => 1000, ...options });
  return { network, primary, client };
}

function reply(connection: FakeConnection, frame: Record<string, unknown>): void {
  connection.emit(frame);
}

describe("PrimaryLeaseClient", () => {
  it("asks for the lent sessions and reads them from the reply event, then the ack", async () => {
    const { primary, client } = setup();
    primary.onReceive = (connection, frame) => {
      if (frame.type !== "listLentSessionLeases") return;
      reply(connection, { type: "lentSessionLeases", requestId: frame.id, sessionIds: ["a", "b"] });
      reply(connection, { type: "ack", commandId: frame.id });
    };
    await expect(client.lentSessions()).resolves.toEqual(["a", "b"]);
  });

  it("ignores another command's lent-session reply and answers an empty list when the primary has none", async () => {
    const { primary, client } = setup();
    primary.onReceive = (connection, frame) => {
      reply(connection, { type: "lentSessionLeases", requestId: "someone-else", sessionIds: ["x"] });
      reply(connection, { type: "ack", commandId: frame.id });
    };
    await expect(client.lentSessions()).resolves.toEqual([]);
  });

  it("fails a lend the primary refuses, with the primary's message", async () => {
    const { primary, client } = setup();
    primary.onReceive = (connection, frame) => reply(connection, { type: "error", commandId: frame.id, code: "bad_message", message: "not a child session" });
    await expect(client.lend("c1")).rejects.toThrow("not a child session");
  });

  it("fails every command at once while the primary is not reachable", async () => {
    const network = new FakeNetwork();
    const client = new PrimaryLeaseClient({ connector: network.connector, primaryPort: () => undefined });
    await expect(client.giveBack("c1")).rejects.toThrow(/not reachable/);
    await expect(client.lentSessions()).rejects.toThrow(/not reachable/);
  });

  it("bounds a lend at 5 s and a return or a list at 30 s", async () => {
    vi.useFakeTimers();
    const { client } = setup();
    const outcomes: string[] = [];
    void client.lend("c1").catch(() => outcomes.push("lend"));
    void client.giveBack("c1").catch(() => outcomes.push("return"));
    void client.lentSessions().catch(() => outcomes.push("list"));

    await vi.advanceTimersByTimeAsync(DEFAULT_LEND_TIMEOUT_MS - 1);
    expect(outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(outcomes).toEqual(["lend"]);
    await vi.advanceTimersByTimeAsync(DEFAULT_LEASE_TIMEOUT_MS);
    expect(outcomes.sort()).toEqual(["lend", "list", "return"]);
  });
});
