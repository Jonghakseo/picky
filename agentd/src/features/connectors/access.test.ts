import { describe, expect, it, vi } from "vitest";
import type { EventEnvelope } from "../../protocol.js";
import { RemoteConnectorsAccess } from "./access.js";
import { GoogleAccessError } from "./google-account.js";

const connection = { url: "ws://127.0.0.1:17631", token: "t", port: 17631, appSupportDir: "/x" };

function remote(reply: Record<string, unknown>, now: () => number = () => 1_000_000) {
  const send = vi.fn(async (_connection: unknown, command: { type: string; withToken?: boolean }, options: { matchEvent(event: EventEnvelope, commandId: string): unknown }) => {
    const event = { type: "connectorAccess", commandId: "cli-1", ...reply };
    return options.matchEvent(event as never, "cli-1") as never;
  });
  return { send, access: new RemoteConnectorsAccess({ loadConnection: async () => connection, send: send as never, now }) };
}

describe("RemoteConnectorsAccess", () => {
  it("asks the primary for granted services without requesting a token", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar", "bogus", "gmail"], confirmGmail: false });
    expect(await access.grantedGoogleServices()).toEqual(["calendar", "gmail"]);
    expect(send.mock.calls[0]![1]).toEqual({ type: "getConnectorAccess", connectorId: "google", withToken: false });
  });

  it("reports the user's Gmail confirmation choice along with the granted services", async () => {
    const { access } = remote({ ok: true, state: "connected", grantedServices: ["gmail"], confirmGmail: true });
    expect(await access.googleAccess()).toEqual({ grantedServices: ["gmail"], confirmGmail: true });
    const off = remote({ ok: true, state: "connected", grantedServices: ["gmail"], confirmGmail: false });
    expect(await off.access.googleAccess()).toEqual({ grantedServices: ["gmail"], confirmGmail: false });
  });

  it("treats a primary that cannot answer as a failed lookup, not as nothing granted", async () => {
    const { access } = remote({ ok: false, state: "unavailable", grantedServices: [], errorCode: "notConnected", errorMessage: "Connectors are not available here." });
    await expect(access.grantedGoogleServices()).rejects.toBeInstanceOf(GoogleAccessError);
  });

  it("returns the token the primary hands out", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar"], accessToken: "ya29.x" });
    expect(await access.googleAccessToken()).toBe("ya29.x");
    expect(send.mock.calls[0]![1]).toMatchObject({ withToken: true });
  });

  it("asks for Gmail's token when the Gmail connector is named, and for Workspace's otherwise", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["gmail"], accessToken: "ya29.g", expiresAt: 9e12 });
    await access.googleAccessToken({ connector: "gmail" });
    expect(send.mock.calls[0]![1]).toMatchObject({ type: "getConnectorAccess", connectorId: "gmail", withToken: true });
    const workspace = remote({ ok: true, state: "connected", grantedServices: ["calendar"], accessToken: "ya29.w", expiresAt: 9e12 });
    await workspace.access.googleAccessToken();
    expect(workspace.send.mock.calls[0]![1]).toMatchObject({ connectorId: "google" });
  });

  it("keeps a separate token per connector, so a kept Workspace token is never handed out for Gmail", async () => {
    const send = vi.fn(async (_connection: unknown, command: { connectorId: string }, options: { matchEvent(event: EventEnvelope, commandId: string): unknown }) => {
      const event = { type: "connectorAccess", commandId: "cli-1", ok: true, state: "connected", grantedServices: [], accessToken: `token-${command.connectorId}`, expiresAt: 9e12 };
      return options.matchEvent(event as never, "cli-1") as never;
    });
    const access = new RemoteConnectorsAccess({ loadConnection: async () => connection, send: send as never, now: () => 1_000_000 });
    expect(await access.googleAccessToken()).toBe("token-google");
    expect(await access.googleAccessToken({ connector: "gmail" })).toBe("token-gmail");
    expect(await access.googleAccessToken()).toBe("token-google");
    expect(await access.googleAccessToken({ connector: "gmail" })).toBe("token-gmail");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("raises the primary's reason when it refuses", async () => {
    const { access } = remote({ ok: false, state: "needsReauth", grantedServices: [], errorCode: "needsReauth", errorMessage: "Google needs to be connected again." });
    await expect(access.googleAccessToken()).rejects.toMatchObject({ code: "needsReauth" });
    await expect(access.googleAccessToken()).rejects.toBeInstanceOf(GoogleAccessError);
  });

  it("keeps a token until the refresh margin before it expires instead of asking the primary for every call", async () => {
    const clock = { now: 1_000_000 };
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar"], accessToken: "ya29.x", expiresAt: 1_000_000 + 3_600_000 }, () => clock.now);
    expect(await access.googleAccessToken()).toBe("ya29.x");
    expect(await access.googleAccessToken()).toBe("ya29.x");
    expect(send).toHaveBeenCalledTimes(1);
    clock.now = 1_000_000 + 3_600_000 - 30_000;
    await access.googleAccessToken();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("forgets the kept token when told it was rejected, and asks the primary for a forced refresh", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar"], accessToken: "ya29.x", expiresAt: 9e12 });
    await access.googleAccessToken();
    await access.googleAccessToken({ forceRefresh: true, rejectedToken: "ya29.x" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![1]).toEqual({ type: "getConnectorAccess", connectorId: "google", withToken: true, forceRefresh: true, rejectedToken: "ya29.x" });
  });

  it("asks the primary for a forced refresh even when the caller names no rejected token", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar"], accessToken: "ya29.x", expiresAt: 9e12 });
    await access.googleAccessToken();
    await access.googleAccessToken({ forceRefresh: true });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not ask again when another call already replaced the rejected token", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar"], accessToken: "ya29.new", expiresAt: 9e12 });
    await access.googleAccessToken();
    expect(await access.googleAccessToken({ forceRefresh: true, rejectedToken: "ya29.old" })).toBe("ya29.new");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
