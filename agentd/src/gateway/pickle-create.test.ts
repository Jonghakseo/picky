/**
 * What a phone's "new Pickle" does at the gateway: it names the Pickle, asks the Host to create it with the context the Mac app
 * sends for a manual Pickle, records the folder, and only then sends the first message. The phone resends an unanswered command
 * with the same id, so a retry must end with the one Pickle the first try made.
 */
import { describe, expect, it } from "vitest";

import type { AuditEvent, AuditLog } from "./audit.js";
import { executeCommand, PICKLE_CREATE_COMMAND_TIMEOUT_MS, PICKLE_CREATE_SETTLE_MS, RemoteCommandError, type CommandContext } from "./command-executor.js";
import { DaemonCommandError, type DaemonCommand, type DaemonLink } from "./daemon-link.js";
import { derivePickleSessionId } from "./pickle-creation.js";
import { PickyContextPacketSchema } from "../protocol.js";
import { RemoteCommandSchema, type RemoteCommand } from "../remote/protocol.js";

const DEVICE = "device-1";
const SESSION_ALREADY_EXISTS = new DaemonCommandError("A session with this id already exists, so it cannot be created again.", "sessionAlreadyExists");

interface Sent {
  command: DaemonCommand;
  timeoutMs: number | undefined;
}

/** The Host as the gateway sees it: a creation for an id that is taken is refused, as `child-lifecycle.ts` refuses it. */
class FakeHost {
  readonly sent: Sent[] = [];
  readonly created = new Set<string>();
  /** Creations that were accepted, in order. */
  readonly creations: string[] = [];
  /** When set, an accepted creation is answered only after this resolves. */
  holdCreations?: Promise<void>;
  /** Fails the next creation after it was accepted (the answer is lost on the way back). */
  loseNextAnswer = false;
  recordFails?: Error;
  /** Refuses the next creation with this error, as the Host refuses one it cannot carry out. */
  refuseCreation?: Error;
  /** When set, a folder record is answered only after this resolves (the Host's link can take its full timeout). */
  holdRecords?: Promise<void>;
  /** Sessions the gateway holds a projection for. */
  readonly projected = new Set<string>();
  readonly audit: AuditEvent[] = [];
  readonly waits: Array<{ sessionId: string; timeoutMs: number }> = [];

  readonly linkState = {
    connected: true,
    send: async (command: DaemonCommand, timeoutMs?: number): Promise<void> => {
      this.sent.push({ command, timeoutMs });
      if (command.type === "recordPickleFolder") {
        await this.holdRecords;
        if (this.recordFails) throw this.recordFails;
      }
      if (command.type !== "createEmptyPickleSession") return;
      const sessionId = command.sessionId as string;
      if (this.refuseCreation) throw this.refuseCreation;
      if (this.created.has(sessionId)) throw SESSION_ALREADY_EXISTS;
      this.created.add(sessionId);
      this.creations.push(sessionId);
      await this.holdCreations;
      this.projected.add(sessionId);
      if (this.loseNextAnswer) {
        this.loseNextAnswer = false;
        throw new Error("daemon host disconnected");
      }
    },
  };
  readonly link = this.linkState as unknown as DaemonLink;

  context(overrides: Partial<CommandContext> = {}): CommandContext {
    const audit = this.audit;
    return {
      hubConnected: true,
      hubRequest: async () => { throw new Error("a new Pickle must not reach the app's hub"); },
      daemon: () => this.link,
      resolveUploads: async () => [],
      waitForSession: async (sessionId, timeoutMs) => {
        this.waits.push({ sessionId, timeoutMs });
        const deadline = Date.now() + 200;
        while (Date.now() < deadline) {
          if (this.projected.has(sessionId)) return true;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return false;
      },
      sessionFolder: () => undefined,
      queryRepository: async () => { throw new Error("this test asks no repository question"); },
      audit: { record: (event: AuditEvent) => audit.push(event) } as unknown as AuditLog,
      onMainSend: () => {},
      onMainSettled: () => {},
      ...overrides,
    };
  }

  commandsOfType(type: string): DaemonCommand[] {
    return this.sent.filter((entry) => entry.command.type === type).map((entry) => entry.command);
  }
}

function create(host: FakeHost, command: Extract<RemoteCommand, { type: "pickle.create" }>, commandId = "cmd-1", context = host.context()): Promise<unknown> {
  return executeCommand(context, DEVICE, command, commandId);
}

describe("a phone's new Pickle", () => {
  it("is created by the Host from a neutral context, with no notification flags and a 60 s wait", async () => {
    const host = new FakeHost();
    const result = await create(host, { type: "pickle.create", cwd: "  /work/project  " });

    const sessionId = derivePickleSessionId(DEVICE, "cmd-1");
    expect(result).toEqual({ sessionId });
    const [creation] = host.sent.filter((entry) => entry.command.type === "createEmptyPickleSession");
    expect(creation?.timeoutMs).toBe(PICKLE_CREATE_COMMAND_TIMEOUT_MS);
    const command = creation?.command as unknown as DaemonCommand & { context: Record<string, unknown> };
    // The command carries what the app's carries and nothing more: the Host's defaults decide notifications, and no dock group.
    expect(Object.keys(command).sort()).toEqual(["context", "sessionId", "type"]);
    expect(command.sessionId).toBe(sessionId);
    expect(command.context).toMatchObject({
      source: "system",
      cwd: "/work/project",
      screenshots: [],
      warnings: ["manualPickle=true"],
    });
    for (const absent of ["transcript", "selectedText", "activeApp", "activeWindow", "browser"]) expect(command.context[absent]).toBeUndefined();
    expect(PickyContextPacketSchema.safeParse(command.context).success).toBe(true);
  });

  it("is audited against the Pickle it names", async () => {
    const host = new FakeHost();
    await create(host, { type: "pickle.create", cwd: "/work/project" });
    expect(host.audit).toEqual([{ action: "command", deviceId: DEVICE, type: "pickle.create", sessionId: derivePickleSessionId(DEVICE, "cmd-1") }]);
  });

  it("records its folder after the creation, and leaves the folder out of the context when it is blank", async () => {
    const host = new FakeHost();
    await create(host, { type: "pickle.create", cwd: "/work/project" });
    expect(host.sent.map((entry) => entry.command.type)).toEqual(["createEmptyPickleSession", "recordPickleFolder"]);
    expect(host.commandsOfType("recordPickleFolder")).toEqual([{ type: "recordPickleFolder", cwd: "/work/project" }]);

    const blank = new FakeHost();
    await create(blank, { type: "pickle.create", cwd: "   " });
    const context = (blank.commandsOfType("createEmptyPickleSession")[0] as unknown as { context: Record<string, unknown> }).context;
    expect("cwd" in context).toBe(false);
    expect(blank.commandsOfType("recordPickleFolder")).toEqual([]);
  });

  it("is still created when the Host refuses to record the folder", async () => {
    const host = new FakeHost();
    host.recordFails = new DaemonCommandError("The Pickle folders have not been handed over yet.", "pickleFoldersNotSeeded");
    await expect(create(host, { type: "pickle.create", cwd: "/work/project" })).resolves.toEqual({ sessionId: derivePickleSessionId(DEVICE, "cmd-1") });
  });

  it("does not wait for the folder record before answering, or before sending its first message", async () => {
    const host = new FakeHost();
    host.holdRecords = new Promise<void>(() => {});
    const result = await create(host, { type: "pickle.create", cwd: "/work/project", text: "fix the build" });
    expect(result).toEqual({ sessionId: derivePickleSessionId(DEVICE, "cmd-1") });
    expect(host.commandsOfType("followUp")).toHaveLength(1);
  });

  it("sends its first message once the Host projects the session", async () => {
    const host = new FakeHost();
    await create(host, { type: "pickle.create", cwd: "/work/project", text: "fix the build" });
    const sessionId = derivePickleSessionId(DEVICE, "cmd-1");
    expect(host.sent.map((entry) => entry.command.type)).toEqual(["createEmptyPickleSession", "recordPickleFolder", "followUp"]);
    expect(host.commandsOfType("followUp")).toEqual([{ type: "followUp", sessionId, text: "fix the build" }]);
    expect(host.waits).toEqual([{ sessionId, timeoutMs: PICKLE_CREATE_SETTLE_MS }]);
  });

  it("fails with a timeout, sending no message, when the session never shows up", async () => {
    const host = new FakeHost();
    const context = host.context({ waitForSession: async () => false });
    await expect(create(host, { type: "pickle.create", cwd: "/work/project", text: "hi" }, "cmd-1", context))
      .rejects.toMatchObject({ code: "timeout" });
    expect(host.commandsOfType("followUp")).toEqual([]);
  });

  it("reports the Mac as offline when the Host link is gone, and passes a refusal on", async () => {
    const host = new FakeHost();
    await expect(create(host, { type: "pickle.create", cwd: "/work" }, "cmd-1", host.context({ daemon: () => undefined })))
      .rejects.toMatchObject({ code: "macOffline" });
    expect(host.sent).toEqual([]);

    const refused = new FakeHost();
    const failing = { connected: true, send: async () => { throw new DaemonCommandError("The daemon for this session could not be started: boom", "commandHoldExpired"); } } as unknown as DaemonLink;
    const error = await create(refused, { type: "pickle.create", cwd: "/work" }, "cmd-1", refused.context({ daemon: () => failing })).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RemoteCommandError);
    expect(error).toMatchObject({ code: "rejected" });
  });
});

describe("a phone's new Pickle that the Host could not create", () => {
  const BOOM = "The daemon for this session could not be started: boom";

  /** The Host answers a failed creation with the owner-unavailable code, as `session-relay.ts` stamps any failure without its own. */
  function failingHost(): FakeHost {
    const host = new FakeHost();
    host.linkState.send = async (command: DaemonCommand) => {
      host.sent.push({ command, timeoutMs: undefined });
      throw new DaemonCommandError(BOOM, "sessionOwnerUnavailable");
    };
    return host;
  }

  it("is rejected with the Host's reason while the Host link is up, not reported as the Mac being offline", async () => {
    const host = failingHost();
    const error = await create(host, { type: "pickle.create", cwd: "/work" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RemoteCommandError);
    expect(error).toMatchObject({ code: "rejected", message: BOOM });
  });

  it("is reported as the Mac being offline when the Host link is really down", async () => {
    const host = failingHost();
    host.linkState.connected = false;
    await expect(create(host, { type: "pickle.create", cwd: "/work" })).rejects.toMatchObject({ code: "macOffline" });
  });
});

describe("naming a phone's new Pickle", () => {
  it("gives the same id to the same device and command, and different ids otherwise", () => {
    const first = derivePickleSessionId("device-1", "cmd-1");
    expect(derivePickleSessionId("device-1", "cmd-1")).toBe(first);
    expect(derivePickleSessionId("device-1", "cmd-2")).not.toBe(first);
    expect(derivePickleSessionId("device-2", "cmd-1")).not.toBe(first);
    // The two strings are not concatenated: ("a", "bc") and ("ab", "c") are different commands.
    expect(derivePickleSessionId("a", "bc")).not.toBe(derivePickleSessionId("ab", "c"));
    expect(first).toMatch(/^session-[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("a retry of a phone's new-Pickle command", () => {
  it("after a lost answer finds the Pickle the first try made, and makes no second one or second message", async () => {
    const host = new FakeHost();
    host.loseNextAnswer = true;
    const command = { type: "pickle.create", cwd: "/work/project", text: "fix the build" } satisfies RemoteCommand;

    await expect(create(host, command)).rejects.toBeInstanceOf(RemoteCommandError);
    const retried = await create(host, command);

    expect(retried).toEqual({ sessionId: derivePickleSessionId(DEVICE, "cmd-1") });
    expect(host.creations).toEqual([derivePickleSessionId(DEVICE, "cmd-1")]);
    // The first try died before its message; the retry does not guess, so a message is never sent twice.
    expect(host.commandsOfType("followUp")).toEqual([]);
  });

  it("records the folder once, for the try that created the Pickle", async () => {
    const host = new FakeHost();
    host.loseNextAnswer = true;
    const command = { type: "pickle.create", cwd: "/work/project" } satisfies RemoteCommand;
    await expect(create(host, command)).rejects.toBeInstanceOf(RemoteCommandError);
    await create(host, command);
    expect(host.commandsOfType("recordPickleFolder")).toEqual([]);

    const fresh = new FakeHost();
    await create(fresh, command);
    expect(fresh.commandsOfType("recordPickleFolder")).toHaveLength(1);
  });

  it("while the first creation is still held ends with that one Pickle", async () => {
    const host = new FakeHost();
    let release: () => void = () => {};
    host.holdCreations = new Promise<void>((resolve) => { release = resolve; });
    const command = { type: "pickle.create", cwd: "/work/project" } satisfies RemoteCommand;

    const first = create(host, command);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const retry = create(host, command);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();

    const sessionId = derivePickleSessionId(DEVICE, "cmd-1");
    await expect(Promise.all([first, retry])).resolves.toEqual([{ sessionId }, { sessionId }]);
    expect(host.creations).toEqual([sessionId]);
  });

  it("waits as long as the Host may hold the first creation, which is longer than the settle wait", async () => {
    const host = new FakeHost();
    host.created.add(derivePickleSessionId(DEVICE, "cmd-1"));
    // The first try is inside the Host's 40 s start hold: its projection shows up after 40 s, so only a wait that long finds it.
    const hostStartHoldMs = 40_000;
    const context = host.context({ waitForSession: async (_sessionId, timeoutMs) => timeoutMs >= hostStartHoldMs });
    await expect(create(host, { type: "pickle.create", cwd: "/work/project" }, "cmd-1", context)).resolves.toEqual({ sessionId: derivePickleSessionId(DEVICE, "cmd-1") });
  });

  it("fails with a timeout when the Host says the id is taken and no session appears", async () => {
    const host = new FakeHost();
    host.created.add(derivePickleSessionId(DEVICE, "cmd-1"));
    await expect(create(host, { type: "pickle.create", cwd: "/work/project" })).rejects.toMatchObject({ code: "timeout" });
    expect(host.creations).toEqual([]);
  });

  it("is a new Pickle when the phone sends a new command id", async () => {
    const host = new FakeHost();
    const command = { type: "pickle.create", cwd: "/work/project" } satisfies RemoteCommand;
    await create(host, command, "cmd-1");
    await create(host, command, "cmd-2");
    expect(host.creations).toEqual([derivePickleSessionId(DEVICE, "cmd-1"), derivePickleSessionId(DEVICE, "cmd-2")]);
  });
});

describe("the Mac's new Pickle options from the phone", () => {
  it("hands the Host a new worktree and a dock group as the app's creation does, and records the repository the user chose", async () => {
    const host = new FakeHost();
    await create(host, { type: "pickle.create", cwd: "/work/repo", newWorktree: true, dockGroupId: "group-1" });
    const [creation] = host.commandsOfType("createEmptyPickleSession") as Array<DaemonCommand & { context: { cwd?: string } }>;
    expect(creation).toMatchObject({ newWorktree: true, dockGroupId: "group-1" });
    expect(creation?.context.cwd).toBe("/work/repo");
    expect(host.commandsOfType("recordPickleFolder")).toEqual([{ type: "recordPickleFolder", cwd: "/work/repo" }]);
  });

  it("tells the phone the Host could not make the worktree, with the Host's reason for the sheet's own line", async () => {
    const host = new FakeHost();
    host.refuseCreation = new DaemonCommandError("Not a git repository: /work/plain", "pickleWorktreeFailed");
    await expect(create(host, { type: "pickle.create", cwd: "/work/plain", newWorktree: true })).rejects.toMatchObject({ code: "rejected", reason: "pickleWorktreeFailed" });
    // Nothing was made, so the folder is not recorded either.
    expect(host.commandsOfType("recordPickleFolder")).toEqual([]);
  });

  it("notes a new worktree in the audit log, and which way a folder pin went, without the folder", async () => {
    const host = new FakeHost();
    await create(host, { type: "pickle.create", cwd: "/work/repo", newWorktree: true });
    const context = host.context({ listedFolder: () => true });
    await executeCommand(context, DEVICE, { type: "pickle.folder.pin", cwd: "/work/repo", pinned: true }, "pin-1");
    await executeCommand(context, DEVICE, { type: "pickle.folder.pin", cwd: "/work/repo", pinned: false }, "pin-2");
    expect(host.audit.map((event) => ({ ...event }))).toEqual([
      expect.objectContaining({ type: "pickle.create", newWorktree: true }),
      expect.objectContaining({ type: "pickle.folder.pin", folderPin: "pin" }),
      expect.objectContaining({ type: "pickle.folder.pin", folderPin: "unpin" }),
    ]);
    expect(JSON.stringify(host.audit.slice(1))).not.toContain("/work/repo");
  });

  it("still reads a request from a page that sends neither field", () => {
    expect(RemoteCommandSchema.safeParse({ type: "pickle.create", cwd: "/work/repo" }).success).toBe(true);
  });
});

describe("pinning a New Pickle folder from the phone", () => {
  const listed = (cwd: string, pinned: boolean) => (pinned ? cwd === "/work/recent" : cwd === "/work/pinned");

  it("sends the Host its pin and unpin commands for folders the sheet lists", async () => {
    const host = new FakeHost();
    const context = host.context({ listedFolder: listed });
    await executeCommand(context, DEVICE, { type: "pickle.folder.pin", cwd: "/work/recent", pinned: true }, "pin-1");
    await executeCommand(context, DEVICE, { type: "pickle.folder.pin", cwd: "/work/pinned", pinned: false }, "pin-2");
    expect(host.sent.map((entry) => entry.command)).toEqual([
      { type: "pinPickleFolder", cwd: "/work/recent" },
      { type: "unpinPickleFolder", cwd: "/work/pinned" },
    ]);
  });

  it("refuses a folder the sheet does not list, so the phone never adds a folder to the Mac", async () => {
    const host = new FakeHost();
    const context = host.context({ listedFolder: listed });
    await expect(executeCommand(context, DEVICE, { type: "pickle.folder.pin", cwd: "/etc", pinned: true }, "pin-1")).rejects.toMatchObject({ code: "rejected" });
    await expect(executeCommand(context, DEVICE, { type: "pickle.folder.pin", cwd: "/work/recent", pinned: false }, "pin-2")).rejects.toMatchObject({ code: "rejected" });
    expect(host.sent).toEqual([]);
  });
});
