/**
 * What leaves the gateway when a phone puts something in Picky's inbox (`inbox.add`): one `addInboxItem` to the Host and
 * nothing else (no hub request, no daemon command that would start a model turn), limits refused before anything is sent,
 * files only from the phone's own uploads, and the Host's refusals reaching the phone as reasons it can word.
 */
import { describe, expect, it } from "vitest";
import { REMOTE_INBOX_LIMITS } from "../remote/constants.js";
import { RemoteCommandSchema, type RemoteCommand } from "../remote/protocol.js";
import type { AuditEvent, AuditLog } from "./audit.js";
import { executeCommand, type CommandContext } from "./command-executor.js";
import { DaemonCommandError, DaemonNoAnswerError, type DaemonCommand, type DaemonCommandInput, type DaemonEvent, type DaemonLink } from "./daemon-link.js";
import { OwnInboxPosts } from "./inbox-add.js";
import { INBOX_LIMITS } from "../host/inbox-policy.js";

const DEVICE = "device-1";
const HOUR = 60 * 60 * 1000;

interface Harness {
  context: CommandContext;
  sent: DaemonCommand[];
  hub: unknown[];
  audit: AuditEvent[];
  posts: Array<{ deviceId: string; itemId: Promise<string | undefined> }>;
}

/** A Host that answers `addInboxItem` as `session-relay-inbox.ts` does, or refuses it with `refuse`. */
function harness(options: { repeated?: boolean; refuse?: { code: string; message: string }; lost?: Error; uploads?: Record<string, string> } = {}): Harness {
  const sent: DaemonCommand[] = [];
  const hub: unknown[] = [];
  const audit: AuditEvent[] = [];
  const posts: Harness["posts"] = [];
  const host = {
    connected: true,
    send: async (input: DaemonCommandInput) => {
      sent.push(typeof input === "function" ? input("x") : input);
    },
    request: async (input: DaemonCommandInput, match: (event: DaemonEvent) => boolean) => {
      const command = typeof input === "function" ? input("host-cmd-1") : input;
      sent.push(command);
      if (options.refuse) throw new DaemonCommandError(options.refuse.message, options.refuse.code);
      if (options.lost) throw options.lost;
      const item = { id: "inbox-7", ...(typeof command.deliverAt === "string" ? { deliverAt: command.deliverAt } : {}) };
      const event = { type: "inboxCommandResult", commandId: "host-cmd-1", item, repeated: options.repeated };
      expect(match(event)).toBe(true);
      return event;
    },
  } as unknown as DaemonLink;
  const uploads = options.uploads ?? {};
  return {
    sent,
    hub,
    audit,
    posts,
    context: {
      hubConnected: true,
      hubRequest: async (_deviceId: string, request: unknown) => {
        hub.push(request);
        return undefined;
      },
      daemon: () => host,
      resolveUploads: async (ids) => ids.map((id) => {
        const path = uploads[id];
        if (!path) throw new Error(`Attachment ${id} is no longer available.`);
        return path;
      }),
      waitForSession: async () => true,
      sessionFolder: () => undefined,
      queryRepository: async () => { throw new Error("no repository question"); },
      audit: { record: (event: AuditEvent) => audit.push(event) } as unknown as AuditLog,
      deviceName: () => "Galaxy Fold",
      onInboxPost: (deviceId, itemId) => posts.push({ deviceId, itemId }),
      onMainSend: () => { throw new Error("quick capture must not start a main turn"); },
      onMainSettled: () => {},
    },
  };
}

function add(context: CommandContext, fields: Partial<Extract<RemoteCommand, { type: "inbox.add" }>>): Promise<unknown> {
  return executeCommand(context, DEVICE, { type: "inbox.add", title: "Buy milk", ...fields }, "cmd-1");
}

describe("putting an item in the inbox from a phone", () => {
  it("sends the Host's addInboxItem marked as this phone, and nothing else", async () => {
    const { context, sent, hub } = harness({ uploads: { "upload-abc-1": "/support/Remote/uploads/upload-abc-1/photo.jpg" } });

    const answer = await add(context, { title: " Buy\n milk ", body: "  2 liters  ", uploadIds: ["upload-abc-1"] });

    expect(answer).toEqual({ itemId: "inbox-7" });
    expect(sent).toEqual([{
      type: "addInboxItem",
      title: "Buy milk",
      body: "2 liters",
      attachments: ["/support/Remote/uploads/upload-abc-1/photo.jpg"],
      sourceKind: "remote",
      sourceLabel: "Galaxy Fold",
    }]);
    // No hub request: the Mac's screen, selected conversation, voice and permission prompts stay untouched.
    expect(hub).toEqual([]);
  });

  it("returns the original item on a retry without suppressing a later rescheduled push", async () => {
    const { context, posts } = harness({ repeated: true });
    expect(await add(context, { requestKey: "k_retry0000000001" })).toEqual({ itemId: "inbox-7" });
    const own = new OwnInboxPosts();
    for (const post of posts) own.track(post.deviceId, post.itemId);
    await expect(own.posterOf("inbox-7")).resolves.toBeUndefined();
  });

  it("sends a reminder time as an absolute UTC time and answers when it arrives", async () => {
    const { context, sent, posts } = harness();
    const at = new Date(Date.now() + 2 * HOUR);
    const local = at.toISOString().replace("Z", "+00:00");

    const answer = await add(context, { deliverAt: local });

    expect(sent[0]).toMatchObject({ type: "addInboxItem", deliverAt: at.toISOString() });
    expect(answer).toEqual({ itemId: "inbox-7", deliverAt: at.toISOString() });
    // Only an item that arrives now is kept from this phone's push; this one is told when its time comes.
    expect(posts).toEqual([]);
  });

  it("tells the push path which item this phone just put in to arrive now", async () => {
    const { context, posts } = harness();
    await add(context, {});
    expect(posts).toHaveLength(1);
    expect(posts[0]!.deviceId).toBe(DEVICE);
    await expect(posts[0]!.itemId).resolves.toBe("inbox-7");
  });

  it.each([
    ["an empty title", { title: "   \n " }, "inboxTitleRequired"],
    ["a title over the limit", { title: "가".repeat(REMOTE_INBOX_LIMITS.titleChars + 1) }, "inboxTitleTooLong"],
    ["a time that has passed", { deliverAt: new Date(Date.now() - 60_000).toISOString() }, "inboxTimePassed"],
    ["a time more than 90 days ahead", { deliverAt: new Date(Date.now() + REMOTE_INBOX_LIMITS.scheduleMaxMs + HOUR).toISOString() }, "inboxTimeTooFar"],
  ])("refuses %s before anything reaches the Mac", async (_label, fields, reason) => {
    const { context, sent, audit } = harness();
    await expect(add(context, fields)).rejects.toMatchObject({ code: "invalid", reason });
    expect(sent).toEqual([]);
    expect(audit).toEqual([]);
  });

  it("takes a title at the limit, counted in characters", async () => {
    const { context, sent } = harness();
    await add(context, { title: "가".repeat(REMOTE_INBOX_LIMITS.titleChars) });
    expect(sent).toHaveLength(1);
  });

  it("never takes a path from the phone, only upload ids the gateway holds", async () => {
    expect(RemoteCommandSchema.safeParse({ type: "inbox.add", title: "x", attachments: ["/etc/passwd"] }).data).not.toHaveProperty("attachments");
    expect(RemoteCommandSchema.safeParse({ type: "inbox.add", title: "x", uploadIds: ["../../etc/passwd"] }).success).toBe(false);
    expect(RemoteCommandSchema.safeParse({ type: "inbox.add", title: "x", body: "b".repeat(REMOTE_INBOX_LIMITS.bodyChars + 1) }).success).toBe(false);
    expect(RemoteCommandSchema.safeParse({ type: "inbox.add", title: "x", deliverAt: "tomorrow morning" }).success).toBe(false);

    const { context, sent } = harness();
    await expect(add(context, { uploadIds: ["not-held-0001"] })).rejects.toMatchObject({ code: "notFound" });
    expect(sent).toEqual([]);
  });

  it("passes the Host's rate limit and its other refusals to the phone as reasons", async () => {
    const limited = harness({ refuse: { code: "inboxRateLimited", message: "This source already posted 60 items in the last hour." } });
    await expect(add(limited.context, {})).rejects.toMatchObject({ code: "rateLimited", reason: "inboxRateLimited" });
    // With a time it may be the cap on items waiting for their time, which waiting an hour does not lift.
    const waiting = harness({ refuse: { code: "inboxRateLimited", message: "This source already has 20 scheduled items waiting." } });
    await expect(add(waiting.context, { deliverAt: new Date(Date.now() + HOUR).toISOString() })).rejects.toMatchObject({ code: "rateLimited", reason: "inboxScheduleLimited" });
    const full = harness({ refuse: { code: "inboxFull", message: "The inbox holds 8000 items, its limit." } });
    await expect(add(full.context, {})).rejects.toMatchObject({ code: "rejected", reason: "inboxFull" });
  });

  it("says the outcome is unknown when the post left but no answer came, so the phone does not just add it again", async () => {
    for (const lost of [
      new DaemonNoAnswerError("daemon host timed out on addInboxItem", "timeout"),
      new DaemonNoAnswerError("daemon host disconnected", "disconnected"),
      new DaemonNoAnswerError("daemon link stopped", "stopped"),
    ]) {
      const { context } = harness({ lost });
      await expect(add(context, {})).rejects.toMatchObject({ code: "timeout", reason: "inboxOutcomeUnknown" });
    }
    // Not sent at all (no socket): nothing can have been kept, so it is not "unknown".
    const notSent = harness({ lost: new Error("daemon host is not connected") });
    await expect(add(notSent.context, {})).rejects.not.toMatchObject({ reason: "inboxOutcomeUnknown" });
  });

  it("checks the Host's own limits, which it copies because the browser cannot import the Host's module", () => {
    expect(REMOTE_INBOX_LIMITS.titleChars).toBe(INBOX_LIMITS.titleMaxChars);
    expect(REMOTE_INBOX_LIMITS.attachments).toBe(INBOX_LIMITS.maxAttachments);
    expect(REMOTE_INBOX_LIMITS.scheduleMaxMs).toBe(INBOX_LIMITS.maxScheduleLeadMs);
    // The notes in UTF-8 always fit the Host's byte limit (4 bytes a character at most).
    expect(REMOTE_INBOX_LIMITS.bodyChars * 4).toBeLessThanOrEqual(INBOX_LIMITS.bodyMaxBytes);
  });

  it("is reported as the Mac being away while the Host cannot be reached", async () => {
    const { context, sent } = harness();
    context.roomsReachable = false;
    await expect(add(context, {})).rejects.toMatchObject({ code: "macOffline" });
    expect(sent).toEqual([]);
  });

  it("leaves only the command's sizes in the audit log, never its words", async () => {
    const { context, audit } = harness({ uploads: { "upload-abc-1": "/u/1/a.png", "upload-abc-2": "/u/2/b.pdf" } });
    await add(context, { title: "Secret plan", body: "the code is 1234", uploadIds: ["upload-abc-1", "upload-abc-2"], deliverAt: new Date(Date.now() + HOUR).toISOString() });
    expect(audit).toEqual([{ action: "command", deviceId: DEVICE, type: "inbox.add", titleChars: 11, bodyChars: 16, attachments: 2, scheduled: true }]);
  });
});

describe("the arrival of a phone's own item", () => {
  it("names the phone that put it in once its post settles, even when the arrival is heard first", async () => {
    const posts = new OwnInboxPosts();
    let answer!: (id: string | undefined) => void;
    posts.track("phone-a", new Promise((resolve) => (answer = resolve)));

    const poster = posts.posterOf("inbox-1");
    answer("inbox-1");

    await expect(poster).resolves.toBe("phone-a");
    // An item arrives once: a second look finds nobody.
    await expect(posts.posterOf("inbox-1")).resolves.toBeUndefined();
  });

  it("names nobody for an item another source posted, or a post that failed", async () => {
    const posts = new OwnInboxPosts();
    posts.track("phone-a", Promise.resolve(undefined));
    posts.track("phone-b", Promise.resolve("inbox-2"));
    await expect(posts.posterOf("inbox-9")).resolves.toBeUndefined();
    await expect(posts.posterOf("inbox-2")).resolves.toBe("phone-b");
  });
});
