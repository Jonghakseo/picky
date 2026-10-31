import { describe, expect, it, vi } from "vitest";
import type { EventEnvelope } from "../../protocol.js";
import { RemoteConnectorsAccess } from "./access.js";
import { GoogleAccessError } from "./google-account.js";

const connection = { url: "ws://127.0.0.1:17631", token: "t", port: 17631, appSupportDir: "/x" };

function remote(reply: Record<string, unknown>) {
  const send = vi.fn(async (_connection: unknown, command: { type: string; withToken?: boolean }, options: { matchEvent(event: EventEnvelope, commandId: string): unknown }) => {
    const event = { type: "connectorAccess", commandId: "cli-1", ...reply };
    return options.matchEvent(event as never, "cli-1") as never;
  });
  return { send, access: new RemoteConnectorsAccess({ loadConnection: async () => connection, send: send as never }) };
}

describe("RemoteConnectorsAccess", () => {
  it("asks the primary for granted services without requesting a token", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar", "bogus", "gmail"] });
    expect(await access.grantedGoogleServices()).toEqual(["calendar", "gmail"]);
    expect(send.mock.calls[0]![1]).toEqual({ type: "getConnectorAccess", connectorId: "google", withToken: false });
  });

  it("returns the token the primary hands out", async () => {
    const { access, send } = remote({ ok: true, state: "connected", grantedServices: ["calendar"], accessToken: "ya29.x" });
    expect(await access.googleAccessToken()).toBe("ya29.x");
    expect(send.mock.calls[0]![1]).toMatchObject({ withToken: true });
  });

  it("raises the primary's reason when it refuses", async () => {
    const { access } = remote({ ok: false, state: "needsReauth", grantedServices: [], errorCode: "needsReauth", errorMessage: "Google needs to be connected again." });
    await expect(access.googleAccessToken()).rejects.toMatchObject({ code: "needsReauth" });
    await expect(access.googleAccessToken()).rejects.toBeInstanceOf(GoogleAccessError);
  });
});
