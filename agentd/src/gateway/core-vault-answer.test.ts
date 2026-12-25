/**
 * "Always allow" on a Vault approval is the Mac's choice by default (docs/remote-pwa-plan.md decision 15, the same rule as
 * Telegram). The web card leaves it out, but a script on the page can send any answer, so the gateway refuses it before it
 * reaches the Mac, for a Pickle's approval and for the main agent's, and lets every other answer through. The user can let
 * the phone and web choose it too (`remoteAccess.webVaultAlwaysAllow`, read by the gateway from the settings file); Telegram
 * never offers it.
 */
import { forComputer } from "./computer-copy.js";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { executeCommand } from "./command-executor.js";
import { GatewayCore } from "./core.js";
import type { DaemonLink } from "./daemon-link.js";
import type { PickyAgentSession, PickyExtensionUiRequest } from "../protocol.js";
import type { HubRequest } from "../remote/hub-protocol.js";
import type { RemoteCommand } from "../remote/protocol.js";
import { VAULT_SCOPE_MAC_ONLY_REASON } from "../remote/vault-approval.js";
import { messengerConfirmation } from "./messenger/confirmation-copy.js";

let supportDir: string;
let core: GatewayCore;
let daemonCommands: Array<{ type: string; sessionId?: string; requestId?: string; value?: unknown }>;
let hubRequests: HubRequest[];
let projections: Map<string, Partial<PickyAgentSession>>;

function vaultApproval(id: string, sessionId: string, scopes: Array<"once" | "session" | "always">): PickyExtensionUiRequest {
  return {
    id,
    sessionId,
    method: "askUserQuestion",
    createdAt: "2026-12-12T09:00:00.000Z",
    title: "Let Picky use \"GitHub\"?",
    presentation: {
      code: "vaultUseApproval",
      params: { item: "GitHub", requesterKind: sessionId === "picky-main" ? "main" : "pickle", target: "GET api.github.com/user", scopes },
    },
    questions: [{ id: "scope", type: "radio", prompt: "Let Picky use \"GitHub\"?", required: true, allowOther: false, options: scopes.map((scope) => ({ value: scope, label: scope })) }],
  } as PickyExtensionUiRequest;
}

function plainQuestion(id: string, sessionId: string): PickyExtensionUiRequest {
  return {
    id,
    sessionId,
    method: "askUserQuestion",
    createdAt: "2026-12-12T09:00:00.000Z",
    questions: [{ id: "scope", type: "radio", prompt: "How wide?", options: [{ value: "once", label: "Once" }, { value: "always", label: "Always" }] }],
  } as PickyExtensionUiRequest;
}

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-vault-answer-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  daemonCommands = [];
  hubRequests = [];
  projections = new Map();
  vi.spyOn(core.daemons, "projection").mockImplementation((sessionId) => projections.get(sessionId) as PickyAgentSession | undefined);
  vi.spyOn(core.hub, "connected", "get").mockReturnValue(true);
  vi.spyOn(core.hub, "request").mockImplementation(async (_deviceId, request) => {
    hubRequests.push(request);
    return undefined;
  });
  const host = { send: async (command: { type: string }) => { daemonCommands.push(command); } } as unknown as DaemonLink;
  vi.spyOn(core.daemons, "host").mockReturnValue(host);
});

afterEach(async () => {
  vi.restoreAllMocks();
  core.stop();
  // A refused answer's audit line is written after the refusal: let it land before the folder goes.
  await core.audit.flush();
  await rm(supportDir, { recursive: true, force: true });
});

function phoneSends(command: RemoteCommand): Promise<unknown> {
  return executeCommand(core.commandContext(), "device-1", command, "cmd-1");
}

const refusal = { code: "rejected", reason: VAULT_SCOPE_MAC_ONLY_REASON };

/** The audit lines of refused commands: kind, room, and reason, never the answer. */
async function refusedInAudit(): Promise<Array<Record<string, unknown>>> {
  await core.audit.flush();
  const text = await readFile(join(supportDir, "Remote", "audit.jsonl"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.action === "command.refused");
}

describe("a phone's answer to a Pickle's Vault approval", () => {
  beforeEach(() => {
    projections.set("pickle-1", { pendingExtensionUiRequest: vaultApproval("ask-1", "pickle-1", ["once", "session", "always"]) });
  });

  it.each([
    ["the card's shape", { value: { scope: "always" } }],
    ["without the wrapper", { scope: "always" }],
    ["as a list", { value: { scope: ["always"] } }],
  ])("is refused and never reaches the daemon when it picks always (%s)", async (_name, value) => {
    await expect(phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-1", value })).rejects.toMatchObject(refusal);
    expect(daemonCommands).toEqual([]);
    const refused = await refusedInAudit();
    expect(refused).toEqual([expect.objectContaining({ deviceId: "device-1", type: "session.answer", sessionId: "pickle-1", reason: VAULT_SCOPE_MAC_ONLY_REASON })]);
    expect(Object.keys(refused[0]!).sort()).toEqual(["action", "at", "deviceId", "reason", "sessionId", "type"]);
  });

  it.each(["once", "session"])("reaches the daemon when it picks %s", async (scope) => {
    await phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-1", value: { value: { scope } } });
    expect(daemonCommands).toEqual([{ type: "answerExtensionUi", sessionId: "pickle-1", requestId: "ask-1", value: { value: { scope } } }]);
    expect(await refusedInAudit()).toEqual([]);
  });

  it("reaches the daemon when it declines", async () => {
    await phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-1", value: { cancelled: true } });
    expect(daemonCommands).toHaveLength(1);
  });

  it("is refused when it picks always for a request the gateway does not hold", async () => {
    await expect(phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-other", value: { value: { scope: "always" } } })).rejects.toMatchObject(refusal);
    expect(daemonCommands).toEqual([]);
  });
});

describe("a phone's answer to the main agent's Vault approval", () => {
  beforeEach(() => {
    core.main.handleEvent({ type: "mainExtensionUiRequested", request: vaultApproval("ask-main", "picky-main", ["once", "always"]) });
  });

  it("is refused and never reaches the Mac when it picks always", async () => {
    await expect(phoneSends({ type: "main.answer", requestId: "ask-main", value: { value: { scope: "always" } } })).rejects.toMatchObject(refusal);
    expect(hubRequests).toEqual([]);
    expect(await refusedInAudit()).toEqual([expect.objectContaining({ deviceId: "device-1", type: "main.answer", sessionId: "main", reason: VAULT_SCOPE_MAC_ONLY_REASON })]);
  });

  it("reaches the Mac when it picks once", async () => {
    await phoneSends({ type: "main.answer", requestId: "ask-main", value: { value: { scope: "once" } } });
    expect(hubRequests).toEqual([{ type: "main.answer", requestId: "ask-main", value: { value: { scope: "once" } } }]);
  });
});

describe("an answer to a question that is not a Vault approval", () => {
  it("reaches the daemon even when its option is called always", async () => {
    projections.set("pickle-1", { pendingExtensionUiRequest: plainQuestion("ask-2", "pickle-1") });
    await phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-2", value: { value: { scope: "always" } } });
    expect(daemonCommands).toHaveLength(1);
  });

  it("reaches the Mac for the main conversation", async () => {
    core.main.handleEvent({ type: "mainExtensionUiRequested", request: plainQuestion("ask-3", "picky-main") });
    await phoneSends({ type: "main.answer", requestId: "ask-3", value: { value: { scope: "always" } } });
    expect(hubRequests).toHaveLength(1);
  });
});

describe("with the Mac's switch that lets the phone choose Always allow", () => {
  async function settingsFile(text: string): Promise<void> {
    await mkdir(join(supportDir, "Settings"), { recursive: true });
    await writeFile(join(supportDir, "Settings", "settings.json"), text);
  }
  const switchOn = () => settingsFile(JSON.stringify({ remoteAccess: { enabled: true, webVaultAlwaysAllow: true } }));

  beforeEach(() => {
    projections.set("pickle-1", { pendingExtensionUiRequest: vaultApproval("ask-1", "pickle-1", ["once", "session", "always"]) });
    core.main.handleEvent({ type: "mainExtensionUiRequested", request: vaultApproval("ask-main", "picky-main", ["once", "always"]) });
  });

  it("passes a Pickle's always to the daemon and the main agent's to the Mac, and tells the phone it may offer it", async () => {
    await switchOn();
    await phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-1", value: { value: { scope: "always" } } });
    await phoneSends({ type: "main.answer", requestId: "ask-main", value: { value: { scope: "always" } } });

    expect(daemonCommands).toEqual([{ type: "answerExtensionUi", sessionId: "pickle-1", requestId: "ask-1", value: { value: { scope: "always" } } }]);
    expect(hubRequests).toEqual([{ type: "main.answer", requestId: "ask-main", value: { value: { scope: "always" } } }]);
    expect(core.macState().vaultAlwaysAllow).toBe(true);
    expect(await refusedInAudit()).toEqual([]);
  });

  it.each([
    ["no settings file", undefined],
    ["the switch off", JSON.stringify({ remoteAccess: { webVaultAlwaysAllow: false } })],
    ["a value that is not true", JSON.stringify({ remoteAccess: { webVaultAlwaysAllow: "yes" } })],
    ["a damaged file", "{ \"remoteAccess\": { \"webVaultAlwaysAllow\": tr"],
  ])("refuses always as before with %s", async (_name, text) => {
    if (text !== undefined) await settingsFile(text);
    await expect(phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-1", value: { value: { scope: "always" } } })).rejects.toMatchObject(refusal);
    await expect(phoneSends({ type: "main.answer", requestId: "ask-main", value: { value: { scope: "always" } } })).rejects.toMatchObject(refusal);
    expect(daemonCommands).toEqual([]);
    expect(hubRequests).toEqual([]);
    expect(core.macState().vaultAlwaysAllow).toBeUndefined();
  });

  it("refuses again from the moment the switch is turned off, without waiting for the next read", async () => {
    await switchOn();
    expect(core.macState().vaultAlwaysAllow).toBe(true);
    await settingsFile(JSON.stringify({ remoteAccess: { webVaultAlwaysAllow: false } }));
    await expect(phoneSends({ type: "session.answer", sessionId: "pickle-1", requestId: "ask-1", value: { value: { scope: "always" } } })).rejects.toMatchObject(refusal);
  });

  it("leaves Telegram's card without Always allow", async () => {
    await switchOn();
    const card = messengerConfirmation(vaultApproval("ask-1", "pickle-1", ["once", "session", "always"]), "en");
    expect(card?.request.questions?.[0]?.options?.map((option) => option.value)).toEqual(["once", "session"]);
    expect(card?.note).toContain(forComputer({ text: "You can choose Always allow on the Mac." }).text);
  });
});
