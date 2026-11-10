import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mainAgentDisplayName } from "../domain/main-agent-name.js";
import { HubMacPresenceSchema, HubRequestSchema, HubToGatewayMessageSchema } from "./hub-protocol.js";
import { RemoteClientMessageSchema } from "./protocol.js";
import { hudStatusPriority, hudStatusTone, isTerminalStatus } from "./status-presentation.js";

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

describe("status presentation matches PickySessionStatusPresentation.swift", () => {
  const table = [
    ["queued", "other", false, 2],
    ["running", "inProgress", false, 1],
    ["waiting_for_input", "other", false, 0],
    ["blocked", "blocked", false, 3],
    ["completed", "completed", true, 5],
    ["failed", "error", true, 4],
    ["cancelled", "other", true, 6],
  ] as const;

  it.each(table)("%s", (status, tone, terminal, priority) => {
    expect(hudStatusTone(status)).toBe(tone);
    expect(isTerminalStatus(status)).toBe(terminal);
    expect(hudStatusPriority(status)).toBe(priority);
  });
});
