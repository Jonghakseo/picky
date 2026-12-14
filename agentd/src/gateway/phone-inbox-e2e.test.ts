/**
 * Quick capture from the phone through a real Host (docs/remote-pwa-implementation.md 2.7, `inbox.add`): the gateway's command
 * becomes the Host's own `addInboxItem`, the item lands in the Host's mailbox marked as the phone's, its files are the mailbox's
 * own copies (they outlive the upload folder's 7-day sweep), and an item with a time does not arrive before it. As in
 * `phone-archive-e2e.test.ts`, `executeCommand` runs against the Host with a real `DaemonLink`; the uploads are the gateway's
 * real store.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRealHost, type Peer, type RealHost } from "../host/__tests__/real-host.js";
import type { AuditEvent, AuditLog } from "./audit.js";
import { executeCommand, type CommandContext } from "./command-executor.js";
import { DaemonLink, type DaemonEvent } from "./daemon-link.js";
import { UploadStore } from "./uploads.js";

let host: RealHost | undefined;
let link: DaemonLink | undefined;
let gatewayDir: string | undefined;
afterEach(async () => {
  link?.stop();
  link = undefined;
  await host?.stop();
  host = undefined;
  if (gatewayDir) await rm(gatewayDir, { recursive: true, force: true });
  gatewayDir = undefined;
});

/** A one-pixel PNG: what the phone's camera or screenshot upload would be. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

interface Setup {
  app: Peer;
  uploads: UploadStore;
  arrivals: DaemonEvent[];
  audit: AuditEvent[];
  phone: (command: Record<string, unknown>) => Promise<unknown>;
}

async function start(): Promise<Setup> {
  host = await startRealHost();
  gatewayDir = await mkdtemp(join(tmpdir(), "picky-phone-inbox-"));
  const uploads = new UploadStore(gatewayDir);
  // The app's view of the mailbox: the snapshot and the full item, as the Mac's inbox page reads them.
  const app = await host.open();
  await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "inbox"], profile: "core" }, 60_000);

  const arrivals: DaemonEvent[] = [];
  // The gateway's own link: it registers `inboxArrivals`, as `daemon-pool.ts` does, to push arrivals to phones.
  const phoneLink = new DaemonLink(`ws://127.0.0.1:${host.port}`, host.token, {
    onSnapshot: () => {},
    onTransaction: () => {},
    onEvent: (event) => {
      if (event.type === "inboxItemArrived") arrivals.push(event);
    },
    onConnectionChange: () => {},
  }, "phone-inbox-e2e", ["sessionProjectionV2", "inboxArrivals"]);
  link = phoneLink;
  phoneLink.start();
  const deadline = Date.now() + 60_000;
  while (!phoneLink.connected && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));

  const audit: AuditEvent[] = [];
  const context: CommandContext = {
    hubConnected: true,
    hubRequest: async () => { throw new Error("quick capture must not reach the app's hub"); },
    daemon: () => phoneLink,
    resolveUploads: (ids) => uploads.resolveAll(ids),
    waitForSession: async () => true,
    sessionFolder: () => undefined,
    queryRepository: async () => { throw new Error("this test asks no repository question"); },
    audit: { record: (event: AuditEvent) => audit.push(event) } as unknown as AuditLog,
    deviceName: () => "Galaxy Fold",
    onMainSend: () => { throw new Error("quick capture must not start a main turn"); },
    onMainSettled: () => {},
  };
  let counter = 0;
  return {
    app,
    uploads,
    arrivals,
    audit,
    phone: (command) => executeCommand(context, "phone-1", command as never, `cmd-inbox-${(counter += 1)}`),
  };
}

type Item = { id: string; title: string; body: string; state: string; source: { kind: string; label?: string }; deliverAt?: string; attachments: Array<{ name: string; path: string; size: number }> };

async function readItem(app: Peer, itemId: string): Promise<Item> {
  const reply = await app.request({ type: "getInboxItem", itemId });
  return reply.item as Item;
}

describe("quick capture from the phone", () => {
  it("puts the item in the Mac's inbox as the phone's, with the mailbox's own copy of each file", async () => {
    const { app, uploads, arrivals, audit, phone } = await start();
    const upload = await uploads.saveAttachment(PNG, "receipt.png");

    const answer = await phone({ type: "inbox.add", title: "  Pay the   invoice ", body: "Before Friday.\nIt is in the photo.", uploadIds: [upload.uploadId] }) as { itemId: string };

    const item = await readItem(app, answer.itemId);
    expect(item).toMatchObject({ title: "Pay the invoice", body: "Before Friday.\nIt is in the photo.", state: "new", source: { kind: "remote", label: "Galaxy Fold" } });
    expect(item.attachments).toHaveLength(1);
    const copy = item.attachments[0]!;
    expect(copy.path.startsWith(join(host!.supportDir, "Host", "inbox-attachments"))).toBe(true);
    // The upload folder is swept after 7 days; the item keeps its own copy.
    await rm(dirname((await uploads.pathFor(upload.uploadId))!), { recursive: true, force: true });
    expect(readFileSync(copy.path)).toEqual(PNG);

    // Arrived now: the gateway's link heard it, so other phones and Telegram are told as for any item.
    expect(arrivals.map((event) => (event.item as { id: string }).id)).toEqual([answer.itemId]);
    // The audit line says what kind of command and how big, never the words.
    expect(audit).toEqual([{ action: "command", deviceId: "phone-1", type: "inbox.add", titleChars: 15, bodyChars: 34, attachments: 1, scheduled: false }]);
    expect(JSON.stringify(audit)).not.toMatch(/invoice|Friday|receipt/);
  }, 300_000);

  it("keeps an item with a time scheduled, with no arrival before it", async () => {
    const { app, arrivals, phone } = await start();
    const deliverAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const answer = await phone({ type: "inbox.add", title: "Call the dentist", deliverAt }) as { itemId: string; deliverAt?: string };

    expect(answer.deliverAt).toBe(deliverAt);
    const item = await readItem(app, answer.itemId);
    expect(item).toMatchObject({ state: "scheduled", deliverAt });
    await new Promise((done) => setTimeout(done, 500));
    expect(arrivals).toEqual([]);
    expect(app.frames.some((frame) => frame.type === "inboxItemArrived")).toBe(false);
  }, 300_000);

  it("refuses an upload id the gateway does not hold, and adds nothing", async () => {
    const { app, phone } = await start();

    await expect(phone({ type: "inbox.add", title: "With a lost photo", uploadIds: ["missing-upload-1"] })).rejects.toMatchObject({ code: "notFound" });

    const list = await app.request({ type: "listInboxItems" });
    expect(list.items).toEqual([]);
    expect(existsSync(join(host!.supportDir, "Host", "inbox-attachments"))).toBe(false);
  }, 300_000);

  it("adds one item when the phone sends an add again after its answer was lost, and answers the repeat with that item", async () => {
    const { app, uploads, arrivals, phone } = await start();
    const upload = await uploads.saveAttachment(PNG, "receipt.png");
    const add = { type: "inbox.add", title: "Pay the invoice", uploadIds: [upload.uploadId], requestKey: "k_retry0000000001" };

    // The first answer never reached the phone; the person taps Add again: a new command id, the same key and files.
    const first = await phone(add) as { itemId: string };
    const repeat = await phone(add) as { itemId: string };

    expect(repeat).toEqual(first);
    const list = await app.request({ type: "listInboxItems" });
    expect((list.items as Item[]).map((item) => item.id)).toEqual([first.itemId]);
    expect((await readItem(app, first.itemId)).attachments).toHaveLength(1);
    expect(arrivals.map((event) => (event.item as { id: string }).id)).toEqual([first.itemId]);

    // Without a key, as an older phone sends it, the same add is a new item each time.
    const older = [await phone({ type: "inbox.add", title: "Pay the invoice" }), await phone({ type: "inbox.add", title: "Pay the invoice" })] as Array<{ itemId: string }>;
    expect(new Set([first.itemId, ...older.map((answer) => answer.itemId)]).size).toBe(3);
  }, 300_000);
});
