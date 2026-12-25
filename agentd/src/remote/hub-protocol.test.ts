import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mainAgentDisplayName } from "../domain/main-agent-name.js";
import { HubMacPresenceSchema, HubRequestSchema, HubToGatewayMessageSchema } from "./hub-protocol.js";
import { RemoteClientMessageSchema } from "./protocol.js";
import { OWNER_LINK_CODE_PATTERN } from "../gateway/messenger/owner-pairing.js";

const fixtureRoot = fileURLToPath(new URL("../../../contracts/remote/hub/", import.meta.url));

function fixtures(direction: "hub-to-gateway" | "gateway-to-hub"): Array<[string, unknown]> {
  const directory = join(fixtureRoot, direction);
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => [name, JSON.parse(readFileSync(join(directory, name), "utf8")) as unknown]);
}

function fixtureNamed(name: string): unknown {
  return JSON.parse(readFileSync(join(fixtureRoot, "hub-to-gateway", name), "utf8")) as unknown;
}

describe("hub wire examples", () => {
  it.each(fixtures("hub-to-gateway"))("gateway accepts hub message %s", (_name, message) => {
    expect(HubToGatewayMessageSchema.safeParse(message).success).toBe(true);
  });

  it.each(fixtures("gateway-to-hub").filter(([name]) => name.startsWith("request-")))("hub request %s matches the request schema", (_name, message) => {
    const request = (message as { request?: unknown }).request;
    expect(HubRequestSchema.safeParse(request).success).toBe(true);
  });

  it("reads the main agent name from a new config and treats an old config as the default name", () => {
    const withName = HubToGatewayMessageSchema.parse(fixtureNamed("config-main-agent-name.json"));
    expect(withName).toMatchObject({ type: "hub.config", mainAgentDisplayName: "루미" });

    const old = HubToGatewayMessageSchema.parse(fixtureNamed("config.json"));
    expect(old).toMatchObject({ type: "hub.config" });
    expect(mainAgentDisplayName((old as { mainAgentDisplayName?: unknown }).mainAgentDisplayName)).toBe("Picky");
  });

  it("drops a malformed name on its own instead of rejecting the rest of the config", () => {
    const base = fixtureNamed("config.json") as Record<string, unknown>;
    for (const bad of [42, null, { name: "x" }]) {
      const parsed = HubToGatewayMessageSchema.safeParse({ ...base, mainAgentDisplayName: bad });
      expect(parsed.success).toBe(true);
      if (!parsed.success || parsed.data.type !== "hub.config") continue;
      expect(parsed.data.publicUrl).toBe(base.publicUrl);
      expect(mainAgentDisplayName(parsed.data.mainAgentDisplayName)).toBe("Picky");
    }
  });

  it("reads the Mac's presence answer the hub sends", () => {
    const response = HubToGatewayMessageSchema.parse(fixtureNamed("response-mac-presence.json"));
    expect(response.type).toBe("hub.response");
    const data = response.type === "hub.response" && response.ok ? response.data : undefined;
    expect(HubMacPresenceSchema.parse(data)).toEqual({ idleSeconds: 42.5, locked: false });
  });

  // parity: P24-036
  it("takes a messenger's context id only in the gateway's own shape", () => {
    expect(HubRequestSchema.safeParse({ type: "main.send", text: "hi", contextId: "context-3f2b8c1e-9d4a" }).success).toBe(true);
    expect(HubRequestSchema.safeParse({ type: "main.send", text: "hi" }).success).toBe(true);
    expect(HubRequestSchema.parse({ type: "main.send", text: "hi", replyTo: { role: "assistant", excerpt: "earlier" } })).toMatchObject({ replyTo: { role: "assistant", excerpt: "earlier" } });
    // An unreadable reply is dropped, never the message.
    expect(HubRequestSchema.parse({ type: "main.send", text: "hi", replyTo: { role: "tool", excerpt: "" } })).toEqual({ type: "main.send", text: "hi" });
    expect(HubRequestSchema.safeParse({ type: "main.send", text: "hi", contextId: "../../etc" }).success).toBe(false);
  });

  it("shows the owner link answers in the shape the gateway makes them", () => {
    const answers = fixtures("gateway-to-hub").filter(([name]) => name.startsWith("messenger-owner-link")).map(([, message]) => message as Record<string, unknown>);
    expect(answers).toHaveLength(2);
    for (const answer of answers) {
      expect(answer).toMatchObject({ type: "gateway.messenger.ownerLink", channel: "telegram" });
      const link = answer.link as { url: string; expiresAt: string } | undefined;
      if (!link) {
        expect(["hasOwner", "notConnected"]).toContain(answer.unavailable);
        continue;
      }
      const url = new URL(link.url);
      expect(url.origin).toBe("https://t.me");
      expect(url.searchParams.get("start")).toMatch(OWNER_LINK_CODE_PATTERN);
      expect(Number.isNaN(Date.parse(link.expiresAt))).toBe(false);
    }
  });

  it("refuses a messenger the gateway has no adapter for", () => {
    const config = fixtureNamed("messenger-config.json") as Record<string, unknown>;
    expect(HubToGatewayMessageSchema.safeParse({ ...config, channel: "slack" }).success).toBe(false);
  });

  it("reads which features the app names, and an app that names none", () => {
    expect(HubToGatewayMessageSchema.parse(fixtureNamed("hello-features.json"))).toMatchObject({ type: "hub.hello", features: ["pairingApproval"] });
    const old = HubToGatewayMessageSchema.parse(fixtureNamed("hello.json"));
    expect(old.type === "hub.hello" ? old.features : "not a hello").toBeUndefined();
  });

  it("reads the Mac's answer to a pairing request", () => {
    expect(HubToGatewayMessageSchema.parse(fixtureNamed("pairing-decision.json"))).toEqual({ type: "hub.pairing.decision", requestId: "pairreq_8f3a2c1d", approve: true });
    expect(HubToGatewayMessageSchema.parse(fixtureNamed("pairing-decision-decline.json"))).toMatchObject({ approve: false });
    expect(HubToGatewayMessageSchema.safeParse({ type: "hub.pairing.decision", requestId: "pairreq_8f3a2c1d" }).success).toBe(false);
  });

  it("shows a pairing request with the two-digit number the phone shows", () => {
    const requests = fixtures("gateway-to-hub").filter(([name]) => name.startsWith("pairing-approval")).map(([, message]) => message as Record<string, unknown>);
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.type).toBe("gateway.pairing.approval");
      expect(request.confirmCode).toMatch(/^[1-9]\d$/);
      expect(Number.isNaN(Date.parse(String(request.expiresAt)))).toBe(false);
      expect([undefined, "local", "tailscale", "cloudflare"]).toContain(request.ingress);
      expect([undefined, true]).toContain(request.contested);
    }
  });

  it("rejects a Host url that is not loopback", () => {
    const parsed = HubToGatewayMessageSchema.safeParse({ type: "hub.host", token: "t", url: "ws://10.0.0.5:17631" });
    expect(parsed.success).toBe(false);
  });
});

describe("client messages", () => {
  it("accepts a steer send and rejects an unknown command", () => {
    expect(RemoteClientMessageSchema.safeParse({ type: "command", commandId: "cmd-00000001", command: { type: "session.send", sessionId: "s1", text: "hi", kind: "steer" } }).success).toBe(true);
    expect(RemoteClientMessageSchema.safeParse({ type: "command", commandId: "cmd-00000002", command: { type: "session.rm", sessionId: "s1" } }).success).toBe(false);
  });

  it("rejects upload ids that could escape the uploads directory", () => {
    const message = { type: "command", commandId: "cmd-00000003", command: { type: "main.send", text: "see", uploadIds: ["../../etc/passwd"] } };
    expect(RemoteClientMessageSchema.safeParse(message).success).toBe(false);
  });
});
