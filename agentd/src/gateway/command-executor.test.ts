/**
 * What actually leaves the gateway when a phone taps a Task or delegation
 * control in the Picky room's conversation.
 *
 * The stakes are the same as for session commands: a mistyped payload must
 * never reach the daemon, a Task control must arrive as the daemon command the
 * Mac would send, and an unreachable daemon must say so instead of silently
 * dropping the tap.
 */
import { describe, expect, it } from "vitest";

import type { AuditEvent, AuditLog } from "./audit.js";
import { executeCommand, RemoteCommandError, type CommandContext } from "./command-executor.js";
import { DaemonCommandError, type DaemonCommand, type DaemonLink } from "./daemon-link.js";
import { RemoteCommandSchema, type RemoteCommand } from "../remote/protocol.js";

const DEVICE = "device-1";

function execute(context: CommandContext, command: RemoteCommand, commandId = "cmd-1"): Promise<unknown> {
  return executeCommand(context, DEVICE, command, commandId);
}

interface Harness {
  context: CommandContext;
  sent: DaemonCommand[];
  timeouts: Array<number | undefined>;
  hub: unknown[];
  audit: AuditEvent[];
}

function harness(options: { primary?: boolean; sendFails?: string | Error } = {}): Harness {
  const sent: DaemonCommand[] = [];
  const timeouts: Array<number | undefined> = [];
  const hub: unknown[] = [];
  const audit: AuditEvent[] = [];
  const primary = {
    send: async (command: DaemonCommand, timeoutMs?: number) => {
      timeouts.push(timeoutMs);
      if (options.sendFails) throw typeof options.sendFails === "string" ? new Error(options.sendFails) : options.sendFails;
      sent.push(command);
    },
  } as unknown as DaemonLink;
  return {
    sent,
    timeouts,
    hub,
    audit,
    context: {
      hubConnected: true,
      hubRequest: async (_deviceId: string, request: unknown) => {
        hub.push(request);
        return undefined;
      },
      daemon: () => (options.primary === false ? undefined : primary),
      resolveUploads: async () => [],
      waitForSession: async () => true,
      sessionFolder: () => undefined,
      queryRepository: async () => { throw new Error("this test asks no repository question"); },
      audit: { record: (event: AuditEvent) => audit.push(event) } as unknown as AuditLog,
      onMainSend: () => {},
      onMainSettled: () => {},
    },
  };
}

describe("main Task commands from a paired device", () => {
  it("reach the primary daemon as the daemon command, and never as a hub request", async () => {
    const { context, sent, hub } = harness();
    await execute(context, { type: "main.task.control", taskId: "t1", action: "stop" });
    await execute(context, { type: "main.delegation.resolve", decisionId: "d1", choice: "pickle" });
    expect(sent).toEqual([
      { type: "controlMainTask", taskId: "t1", action: "stop" },
      { type: "resolveMainDelegation", decisionId: "d1", choice: "pickle" },
    ]);
    // Nothing goes through the app, so a phone tap cannot capture the Mac
    // screen, change its selected conversation or start desktop speech.
    expect(hub).toEqual([]);
  });

  it("are recorded in the audit log against the Picky room", async () => {
    const { context, audit } = harness();
    await execute(context, { type: "main.task.control", taskId: "t1", action: "resume" });
    expect(audit).toEqual([{ action: "command", deviceId: DEVICE, type: "main.task.control", sessionId: "main" }]);
  });

  it("report the Mac as offline rather than dropping the tap", async () => {
    const offlineHub = harness();
    offlineHub.context.hubConnected = false;
    await expect(execute(offlineHub.context, { type: "main.task.control", taskId: "t1", action: "stop" }))
      .rejects.toMatchObject({ code: "macOffline" });

    const noPrimary = harness({ primary: false });
    await expect(execute(noPrimary.context, { type: "main.delegation.resolve", decisionId: "d1", choice: "task" }))
      .rejects.toMatchObject({ code: "macOffline" });
  });

  it("surface a daemon refusal to the phone instead of reporting success", async () => {
    const { context } = harness({ sendFails: "unknown task" });
    const error = await execute(context, { type: "main.task.control", taskId: "gone", action: "stop" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RemoteCommandError);
    expect((error as RemoteCommandError).toRemoteError()).toEqual({ code: "rejected", message: "unknown task" });
  });
});

describe("archiving and restoring from a phone", () => {
  it("goes to the Host as setPickleArchived with no mode and a wait that outlasts a restore's child start, never to the app", async () => {
    const { context, sent, timeouts, hub } = harness();
    await execute(context, { type: "session.archive", sessionId: "s1", archived: true });
    await execute(context, { type: "session.archive", sessionId: "s1", archived: false });
    expect(sent).toEqual([
      { type: "setPickleArchived", sessionId: "s1", archived: true },
      { type: "setPickleArchived", sessionId: "s1", archived: false },
    ]);
    expect(timeouts).toEqual([60_000, 60_000]);
    expect(hub).toEqual([]);
  });

  it("shows the owner's refusal text to the phone, and the real result of a restore", async () => {
    const needsChoice = harness({ sendFails: "archive_mode_required (continue | stopThenArchive)" });
    const refusal = await execute(needsChoice.context, { type: "session.archive", sessionId: "s1", archived: true }).catch((caught: unknown) => caught);
    expect((refusal as RemoteCommandError).toRemoteError()).toEqual({ code: "rejected", message: "archive_mode_required (continue | stopThenArchive)" });

    const restoreFails = harness({ sendFails: "Fresh async runtime owner unavailable; retained for reconciliation" });
    await expect(execute(restoreFails.context, { type: "session.archive", sessionId: "s1", archived: false }))
      .rejects.toMatchObject({ code: "rejected", message: "Fresh async runtime owner unavailable; retained for reconciliation" });
  });
});

describe("a command the Host could not deliver", () => {
  it.each(["primaryUnavailable", "sessionOwnerUnavailable"])("reaches the phone as macOffline for %s", async (code) => {
    const { context } = harness({ sendFails: new DaemonCommandError("The daemon is not reachable.", code) });
    await expect(execute(context, { type: "session.send", sessionId: "s1", text: "hi", kind: "followUp" }))
      .rejects.toMatchObject({ code: "macOffline" });
  });

  it("stays rejected for any other daemon error code", async () => {
    const { context } = harness({ sendFails: new DaemonCommandError("bad", "bad_message") });
    await expect(execute(context, { type: "session.send", sessionId: "s1", text: "hi", kind: "followUp" }))
      .rejects.toMatchObject({ code: "rejected" });
  });
});

describe("the audit entry for a `!` shell message", () => {
  it("carries the command's length and a masked opening, never the full line with its secret", async () => {
    const { context, audit } = harness();
    const text = `!curl -H 'Authorization: Bearer tok_live_9f8e7d6c5b4a' https://api.example.com/${"x".repeat(100)}`;
    await execute(context, { type: "session.send", sessionId: "s1", text, kind: "followUp" }).catch(() => {});
    expect(audit).toHaveLength(1);
    const entry = audit[0] as Extract<AuditEvent, { action: "command" }>;
    expect(entry.shellCommandChars).toBe(text.length - 1);
    expect(entry.shellCommand).toContain("curl");
    expect(JSON.stringify(entry)).not.toContain("tok_live_9f8e7d6c5b4a");
    expect(entry.shellCommand?.length).toBeLessThan(100);
  });
});

describe("validation before anything reaches the daemon", () => {
  it("accepts the documented payloads and refuses everything else", () => {
    const valid: RemoteCommand[] = [
      { type: "main.task.control", taskId: "t1", action: "stop" },
      { type: "main.task.control", taskId: "t1", action: "resume" },
      { type: "main.delegation.resolve", decisionId: "d1", choice: "pickle" },
      { type: "main.delegation.resolve", decisionId: "d1", choice: "task" },
      { type: "main.delegation.resolve", decisionId: "d1", choice: "cancel" },
    ];
    for (const command of valid) expect(RemoteCommandSchema.safeParse(command).success).toBe(true);

    const invalid = [
      { type: "main.task.control", taskId: "t1", action: "pause" },
      { type: "main.task.control", taskId: "", action: "stop" },
      { type: "main.task.control", action: "stop" },
      { type: "main.delegation.resolve", decisionId: "d1", choice: "yes" },
      { type: "main.delegation.resolve", decisionId: "d1" },
      { type: "main.delegation.resolve", decisionId: "x".repeat(201), choice: "task" },
    ];
    for (const command of invalid) expect(RemoteCommandSchema.safeParse(command).success).toBe(false);
  });
});
