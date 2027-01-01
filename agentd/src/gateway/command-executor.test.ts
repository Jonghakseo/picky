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
import { executeCommand, executeQuery, RemoteCommandError, type CommandContext } from "./command-executor.js";
import { DaemonCommandError, type DaemonCommand, type DaemonEvent, type DaemonLink } from "./daemon-link.js";
import { RepositoryClientError, type RepositoryRemoteOutcome } from "./repository-client.js";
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

function harness(options: { primary?: boolean; sendFails?: string | Error; archived?: boolean } = {}): Harness {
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
      ...(options.archived !== undefined ? { pickleArchivedState: () => options.archived } : {}),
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

describe("a new main conversation from a phone", () => {
  it("goes to the hub as Telegram's /new does, and is logged", async () => {
    const { context, hub, audit } = harness();
    context.mainConversationBusy = () => false;
    await execute(context, { type: "main.new" });
    expect(hub).toEqual([{ type: "main.new" }]);
    expect(audit).toEqual([{ action: "command", deviceId: DEVICE, type: "main.new", sessionId: "main" }]);
  });

  it("is refused while something of the main conversation is under way, with a reason the phone words itself", async () => {
    const { context, hub } = harness();
    context.mainConversationBusy = () => true;
    const error = await execute(context, { type: "main.new" }).catch((caught: unknown) => caught);
    expect((error as RemoteCommandError).toRemoteError()).toMatchObject({ code: "rejected", reason: "mainBusy" });
    expect(hub).toEqual([]);
  });
});

describe("a ringing alarm from a phone", () => {
  it("is dismissed or snoozed by the Host's alarm commands, as the Mac's alarm card does, and logged with the alarm", async () => {
    const { context, sent, hub, audit } = harness();
    await execute(context, { type: "alarm.dismiss", alarmId: "a1" });
    await execute(context, { type: "alarm.snooze", alarmId: "a2" });
    expect(sent).toEqual([{ type: "removeAlarm", alarmId: "a1" }, { type: "snoozeAlarm", alarmId: "a2", minutes: 5 }]);
    // The Host changes its own list; nothing goes through the app's screen.
    expect(hub).toEqual([]);
    expect(audit).toEqual([
      { action: "command", deviceId: DEVICE, type: "alarm.dismiss", alarmId: "a1" },
      { action: "command", deviceId: DEVICE, type: "alarm.snooze", alarmId: "a2" },
    ]);
  });
});

describe("turning a room's notifications off on a phone", () => {
  it("is kept by the gateway even while the Mac is away, and logged", async () => {
    const { context, sent, hub, audit } = harness({ primary: false });
    context.hubConnected = false;
    const muted: Array<[string, string, boolean]> = [];
    context.setRoomMuted = async (deviceId, roomId, value) => {
      muted.push([deviceId, roomId, value]);
    };
    await execute(context, { type: "push.mute", roomId: "s1", muted: true });
    expect(muted).toEqual([[DEVICE, "s1", true]]);
    expect([...sent, ...hub]).toEqual([]);
    expect(audit).toEqual([{ action: "push.mute", deviceId: DEVICE, roomId: "s1", muted: true }]);
  });
});

describe("a scheduled message with attachments", () => {
  it("is scheduled with the attachment paths written into its text, as the Mac does", async () => {
    const { context, sent } = harness();
    context.resolveUploads = async () => ["/Users/me/Library/Application Support/Picky/uploads/shot.png"];
    await execute(context, { type: "session.schedule", sessionId: "room1", text: "look at this", delayMs: 900_000, uploadIds: ["upload-0001"] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "scheduleMessage",
      sessionId: "room1",
      delayMs: 900_000,
      text: "look at this\n/Users/me/Library/Application Support/Picky/uploads/shot.png",
    });
  });
});

describe("an edit of a waiting message with attachments", () => {
  const edits: Array<[RemoteCommand & { text: string }, Record<string, unknown>]> = [
    [{ type: "session.queue.edit", sessionId: "room1", itemId: "q1", text: "look at this", uploadIds: ["upload-0001"] }, { type: "editQueuedFollowUp", sessionId: "room1", itemId: "q1" }],
    [{ type: "session.scheduled.edit", sessionId: "room1", scheduledId: "d1", text: "look at this", uploadIds: ["upload-0001"] }, { type: "editScheduledMessage", sessionId: "room1", scheduledId: "d1" }],
  ];

  it.each(edits)("saves the attachment paths in its text, as the Mac does: $type", async (edit, daemonEdit) => {
    const parsed = RemoteCommandSchema.parse(edit);
    const { context, sent } = harness();
    context.resolveUploads = async (ids) => ids.map((id) => `/tmp/uploads/${id}.png`);
    await execute(context, parsed);
    await execute(context, RemoteCommandSchema.parse({ ...edit, text: "" }));
    await execute(context, RemoteCommandSchema.parse({ ...edit, text: "!ls" }));
    expect(sent).toEqual([
      { ...daemonEdit, text: "look at this\n/tmp/uploads/upload-0001.png" },
      { ...daemonEdit, text: "/tmp/uploads/upload-0001.png" },
      { ...daemonEdit, text: "/tmp/uploads/upload-0001.png\n!ls" },
    ]);
  });

  it.each(edits)("is refused when it has neither text nor an upload: $type", async (edit) => {
    const { context, sent } = harness();
    await expect(execute(context, RemoteCommandSchema.parse({ ...edit, text: " ", uploadIds: undefined }))).rejects.toMatchObject({ code: "rejected" });
    expect(sent).toEqual([]);
  });
});

describe("a message of images only", () => {
  const imagesOnly: RemoteCommand = { type: "session.send", sessionId: "room1", text: "", kind: "followUp", uploadIds: ["upload-0001"] };

  it("passes validation and is sent as the attachment paths alone", async () => {
    expect(RemoteCommandSchema.safeParse(imagesOnly).success).toBe(true);
    const { context, sent } = harness();
    context.resolveUploads = async () => ["/tmp/uploads/shot.png"];
    await execute(context, imagesOnly);
    expect(sent).toEqual([{ type: "followUp", sessionId: "room1", text: "/tmp/uploads/shot.png" }]);
  });

  it("is refused without reaching the daemon when it has no upload either", async () => {
    const { context, sent } = harness();
    await expect(execute(context, { type: "session.send", sessionId: "room1", text: "  ", kind: "followUp" })).rejects.toMatchObject({ code: "rejected" });
    expect(sent).toEqual([]);
  });
});

describe("questions about an archived Pickle", () => {
  it("that would start its child are refused, while a state not known yet still asks", async () => {
    const archived = harness({ archived: true });
    for (const type of ["session.slashCommands", "session.rewindTargets", "session.autocomplete.capabilities"] as const) {
      await expect(executeQuery(archived.context, { type, sessionId: "s1" })).rejects.toMatchObject({ code: "rejected" });
    }
    expect(archived.sent).toEqual([]);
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

describe("deleting an archived Pickle from a phone", () => {
  it("goes to the owner as deleteSession with the app's 30 s wait", async () => {
    const { context, sent, timeouts, hub } = harness({ archived: true });
    const forgotten: string[] = [];
    context.forgetSession = (id) => forgotten.push(id);
    await execute(context, { type: "session.delete", sessionId: "s1" });
    // The Host does not tell the asking client that the session is gone, so the gateway closes the room itself.
    expect(forgotten).toEqual(["s1"]);
    expect(sent).toEqual([{ type: "deleteSession", sessionId: "s1" }]);
    expect(timeouts).toEqual([30_000]);
    expect(hub).toEqual([]);
  });

  it("is refused without reaching the daemon unless the gateway knows the Pickle is archived", async () => {
    for (const archived of [false, undefined]) {
      const { context, sent, audit } = harness(archived === undefined ? {} : { archived });
      await expect(execute(context, { type: "session.delete", sessionId: "s1" })).rejects.toMatchObject({ code: "rejected" });
      expect(sent).toEqual([]);
      expect(audit).toEqual([]);
    }
  });

  it("shows the owner's refusal to the phone", async () => {
    const { context } = harness({ archived: true, sendFails: "Cannot delete a session that is not archived: s1" });
    await expect(execute(context, { type: "session.delete", sessionId: "s1" }))
      .rejects.toMatchObject({ code: "rejected", message: "Cannot delete a session that is not archived: s1" });
  });
});

describe("duplicating a Pickle from a phone", () => {
  const duplicate: RemoteCommand = { type: "session.duplicate", sessionId: "source-1" };

  it("asks the Host for a copy named from the device and command, so a resend finds the same copy", async () => {
    const first = harness();
    const answer = await execute(first.context, duplicate, "cmd-a") as { sessionId: string };
    expect(first.sent).toEqual([{ type: "duplicatePickleSession", sessionId: answer.sessionId, sourceSessionId: "source-1" }]);
    expect(first.timeouts).toEqual([60_000]);
    expect(answer.sessionId).toMatch(/^session-/);

    const resent = harness();
    expect(await execute(resent.context, duplicate, "cmd-a")).toEqual(answer);
    const other = await execute(harness().context, duplicate, "cmd-b") as { sessionId: string };
    expect(other.sessionId).not.toBe(answer.sessionId);
  });

  it("waits for the copy that an earlier try already made instead of making another", async () => {
    const taken = harness({ sendFails: new DaemonCommandError("exists", "sessionAlreadyExists") });
    const waited: Array<[string, number]> = [];
    taken.context.waitForSession = async (id, ms) => { waited.push([id, ms]); return true; };
    const answer = await execute(taken.context, duplicate, "cmd-a") as { sessionId: string };
    expect(waited).toEqual([[answer.sessionId, 60_000]]);
  });

  it("reaches the phone as rejected with the Host's reason while the Host link is up", async () => {
    const { context } = harness({ sendFails: "Pickle has no Pi session file" });
    await expect(execute(context, duplicate)).rejects.toMatchObject({ code: "rejected", message: "Pickle has no Pi session file" });
  });
});

describe("git push and pull from a phone", () => {
  function remoteHarness(run: (cwd: string, action: "push" | "pull") => Promise<RepositoryRemoteOutcome>, folder: { cwd?: string } | null = { cwd: "/work/picky" }) {
    const base = harness();
    const ran: Array<{ cwd: string; action: string }> = [];
    base.context.sessionFolder = (id) => (id === "s1" && folder ? folder : undefined);
    base.context.runRepositoryRemote = async (cwd, action) => {
      ran.push({ cwd, action });
      return await run(cwd, action);
    };
    return { ...base, ran };
  }
  const push: RemoteCommand = { type: "session.gitRemote", sessionId: "s1", action: "push" };

  it("runs in the room's own folder, never one the phone names, and answers the outcome only", async () => {
    const { context, ran, sent } = remoteHarness(async () => ({ kind: "finished", exitCode: 0 }));
    await expect(execute(context, push)).resolves.toEqual({ outcome: "succeeded" });
    expect(ran).toEqual([{ cwd: "/work/picky", action: "push" }]);
    // Not a daemon command: the Host's repository service runs git.
    expect(sent).toEqual([]);
  });

  it("tells a failed git from one whose end is not known", async () => {
    const failed = remoteHarness(async () => ({ kind: "finished", exitCode: 128 }));
    await expect(execute(failed.context, push)).resolves.toEqual({ outcome: "failed" });
    const unknown = remoteHarness(async () => ({ kind: "unknown" }));
    await expect(execute(unknown.context, push)).resolves.toEqual({ outcome: "unknown" });
  });

  it("records which action the phone asked for in the audit log", async () => {
    const { context, audit } = remoteHarness(async () => ({ kind: "finished", exitCode: 0 }));
    await execute(context, { type: "session.gitRemote", sessionId: "s1", action: "pull" });
    expect(audit).toEqual([{ action: "command", deviceId: DEVICE, type: "session.gitRemote", sessionId: "s1", gitAction: "pull" }]);
  });

  it("refuses a room that is unknown or has no absolute folder, without running git", async () => {
    const unknown = remoteHarness(async () => ({ kind: "finished", exitCode: 0 }), null);
    await expect(execute(unknown.context, push)).rejects.toMatchObject({ code: "notFound" });
    for (const folder of [{}, { cwd: "relative/dir" }]) {
      const room = remoteHarness(async () => ({ kind: "finished", exitCode: 0 }), folder);
      await expect(execute(room.context, push)).rejects.toMatchObject({ code: "rejected" });
      expect(room.ran).toEqual([]);
    }
  });

  it("reports the Mac as offline when nothing could be sent", async () => {
    const { context } = remoteHarness(async () => { throw new RepositoryClientError("macOffline", "away"); });
    await expect(execute(context, push)).rejects.toMatchObject({ code: "macOffline" });
  });
});

describe("rewinding from a phone", () => {
  function rewindHarness(reply: (command: DaemonCommand, match: (event: DaemonEvent) => boolean) => DaemonEvent | undefined | Error) {
    const requests: Array<{ command: DaemonCommand; timeoutMs?: number }> = [];
    const base = harness();
    base.context.daemon = () => ({
      request: async (input: DaemonCommand | ((id: string) => DaemonCommand), match: (event: DaemonEvent) => boolean, timeoutMs?: number) => {
        const command = typeof input === "function" ? input("cmd-id") : input;
        requests.push({ command, ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
        const answer = reply(command, match);
        if (answer instanceof Error) throw answer;
        if (!answer) throw new Error("daemon returned no reply");
        return answer;
      },
      send: async () => {},
    }) as unknown as DaemonLink;
    return { ...base, requests };
  }

  it("answers with what the daemon's sessionRewound event says, so the phone can offer the undo and restore the message", async () => {
    const { context, requests } = rewindHarness(() => ({ type: "sessionRewound", sessionId: "s1", removedIds: ["a"], removedMessageCount: 2, undoAvailable: true, editorText: "fix the typo" }));
    await expect(execute(context, { type: "session.rewind", sessionId: "s1", entryId: "e1" }))
      .resolves.toEqual({ removedMessageCount: 2, undoAvailable: true, editorText: "fix the typo", removedIds: ["a"] });
    expect(requests[0]?.command).toEqual({ type: "rewindSession", sessionId: "s1", entryId: "e1" });
    expect(requests[0]?.timeoutMs).toBeGreaterThan(10_000);
  });

  it("still succeeds when the daemon acknowledged without the event", async () => {
    const { context } = rewindHarness(() => undefined);
    await expect(execute(context, { type: "session.rewind", sessionId: "s1", entryId: "e1" })).resolves.toBeUndefined();
  });

  it("surfaces the daemon's refusal instead of reporting success", async () => {
    const { context } = rewindHarness(() => new DaemonCommandError("Rewind is not available", "rejected"));
    await expect(execute(context, { type: "session.rewind", sessionId: "s1", entryId: "e1" })).rejects.toMatchObject({ code: "rejected", message: "Rewind is not available" });
  });

  it("sends the undo to the owner daemon as undoRewind", async () => {
    const { context, sent } = harness();
    await execute(context, { type: "session.rewindUndo", sessionId: "s1" });
    expect(sent).toEqual([{ type: "undoRewind", sessionId: "s1" }]);
  });

  it("lists the rows from the snapshot that answers its own command", async () => {
    const targets = [{ entryId: "e1", role: "user", preview: "hello" }];
    const { context, requests } = rewindHarness((_command, match) => {
      const mine = { type: "rewindTargetsSnapshot", sessionId: "s1", requestId: "cmd-id", targets };
      expect(match({ ...mine, requestId: "another" })).toBe(false);
      expect(match(mine)).toBe(true);
      return mine;
    });
    await expect(executeQuery(context, { type: "session.rewindTargets", sessionId: "s1" })).resolves.toEqual({ targets });
    expect(requests[0]?.command).toEqual({ type: "listRewindTargets", sessionId: "s1" });
  });
});

describe("a command the Host could not deliver", () => {
  it.each(["primaryUnavailable", "sessionOwnerUnavailable"])("reaches the phone as macOffline for %s", async (code) => {
    const { context } = harness({ sendFails: new DaemonCommandError("The daemon is not reachable.", code) });
    await expect(execute(context, { type: "session.send", sessionId: "s1", text: "hi", kind: "followUp" }))
      .rejects.toMatchObject({ code: "macOffline" });
  });

  it("carries the daemon's own refusal code so the phone can say why a message did not go out", async () => {
    const { context } = harness({ sendFails: new DaemonCommandError("Pickle runtime is restarting", "runtimeRestarting") });
    const error = await execute(context, { type: "session.send", sessionId: "s1", text: "hi", kind: "followUp" }).catch((caught: unknown) => caught);
    expect((error as RemoteCommandError).toRemoteError())
      .toEqual({ code: "rejected", message: "Pickle runtime is restarting", reason: "runtimeRestarting" });
  });

  it("does not forward a daemon code that is not a plain identifier", async () => {
    const { context } = harness({ sendFails: new DaemonCommandError("bad", "see /Users/me/secret") });
    const error = await execute(context, { type: "session.send", sessionId: "s1", text: "hi", kind: "followUp" }).catch((caught: unknown) => caught);
    expect((error as RemoteCommandError).toRemoteError()).toEqual({ code: "rejected", message: "bad" });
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
