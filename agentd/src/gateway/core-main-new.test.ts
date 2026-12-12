/**
 * "New conversation" in the phone's Picky room refuses when Telegram's `/new` does: while a main turn runs (from the Mac, the
 * phone or Telegram, all of which mark the Picky room busy) and while Picky waits for an answer. Driven through the gateway's
 * own command context, as a phone's command arrives.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubRequest } from "../remote/hub-protocol.js";
import { executeCommand } from "./command-executor.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore } from "./core.js";

let supportDir: string;
let core: GatewayCore;
let hubRequests: HubRequest[];

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-main-new-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  await core.start();
  hubRequests = [];
  vi.spyOn(core.hub, "connected", "get").mockImplementation(() => true);
  vi.spyOn(core.hub, "request").mockImplementation(async (_deviceId: string | undefined, request: HubRequest) => {
    hubRequests.push(request);
    return undefined;
  });
});

afterEach(async () => {
  core.stop();
  vi.restoreAllMocks();
  await rm(supportDir, { recursive: true, force: true });
});

const newConversation = () => executeCommand(core.commandContext(), "dev_phone", { type: "main.new" }, "cmd-new-0001");

describe("a new conversation from the phone", () => {
  it("starts when nothing is under way", async () => {
    await newConversation();
    expect(hubRequests).toEqual([{ type: "main.new" }]);
  });

  it("is refused while a turn runs, the way Telegram's /new is", async () => {
    core.main.markTurnStarted();
    await expect(newConversation()).rejects.toMatchObject({ code: "rejected", reason: "mainBusy" });
    expect(hubRequests).toEqual([]);
  });

  it("is refused while Picky waits for an answer", async () => {
    vi.spyOn(core.main, "hasPendingQuestion", "get").mockReturnValue(true);
    await expect(newConversation()).rejects.toMatchObject({ code: "rejected", reason: "mainBusy" });
    expect(hubRequests).toEqual([]);
  });

  it("is refused while a messenger channel still has work on its way, as /new is", async () => {
    vi.spyOn(core.messenger, "workUnderWay").mockReturnValue(true);
    await expect(newConversation()).rejects.toMatchObject({ code: "rejected", reason: "mainBusy" });
    expect(hubRequests).toEqual([]);
  });
});
