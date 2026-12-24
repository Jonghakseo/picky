/** The Hub's Meetings, Calendar, Inbox, and Conversation pages on the real Host in mock runtime. */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { MeetingDetail } from "@src/domain/meeting";
import { startDevHost, type DevHost } from "@src/gateway/dev/host-process";
import { connectInProcess, type InProcessPage } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import { HostClient } from "./host/host-client";
import { run, state } from "./testing/core-page";
import { until } from "./testing/fake-host";

const WAIT = 60_000;
let supportDir: string;
let host: DevHost;
let core: ClientCore;
let page: InProcessPage;
/** Another client of the Host, as the CLI is. */
let other: HostClient;

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-hub-home-e2e-"));
  host = await startDevHost({ packageRoot: fileURLToPath(new URL("../../../agentd/", import.meta.url)), token: randomBytes(24).toString("base64url"), supportDir, hostPort: 0 });
  core = new ClientCore({ supportDir, seedHostStores: true, presenter: { onUnacknowledged: () => {} } });
  page = connectInProcess(core);
  for (const topic of ["connection", "main", "meetings", "mailbox"] as const) page.client.subscribe(topic, () => {});
  core.start();
  let connected = false;
  other = new HostClient({ supportDir, registration: () => ({ profile: "core", capabilities: ["sessionProjectionV2"] }), handlers: { onStatus: (status) => { connected = status === "connected"; }, onRegistering: () => {}, onFrame: () => {} } });
  other.start();
  await until("both are connected", () => connected && page.client.state("connection")?.status === "connected" && page.client.state("main")?.loaded === true, WAIT);
}, 150_000);

afterAll(async () => {
  other?.stop();
  await core?.stop();
  await host?.stop();
  await rm(supportDir, { recursive: true, force: true });
}, 30_000);

const opened = (id: string): MeetingDetail | undefined => {
  const held = page.client.state(`meeting/${id}`);
  return held?.availability === "ready" ? held.meeting : undefined;
};

// parity: P11-054, P11-055, P11-058, P11-093, P11-094, P11-108, P11-149, P23-266, P23-270, P23-271, P23-276
it("imports a transcript, shows what changes on the Host, changes it, finds it, and deletes it", async () => {
  await until("the empty list came", () => state(page, "meetings").loaded, WAIT);
  expect(state(page, "meetings")).toMatchObject({ meetings: { items: [] }, settings: { transcriber: "apple" } });
  const file = join(supportDir, "talk.txt");
  await writeFile(file, "Maya: The yearly discount is twenty percent.\nSam: Then we ship in December.\n");
  const { meetingId, duplicate } = await run(page, "meeting.importFile", { path: file, title: "Price talk" });
  expect(duplicate).toBe(false);
  await until("it is in the list", () => state(page, "meetings").meetings.items.some(({ id }) => id === meetingId), WAIT);
  page.client.subscribe(`meeting/${meetingId}`, () => {});
  await until("it is here in full", () => opened(meetingId)?.title === "Price talk", WAIT);

  await run(page, "meeting.edit", { meetingId, title: "Price", attendees: [{ name: "Maya" }] });
  await until("the change came back", () => state(page, "meetings").meetings.items[0]?.title === "Price" && opened(meetingId)?.attendees.length === 1, WAIT);

  await run(page, "meeting.setMemo", { meetingId, text: "- mine", base: "" });
  await until("the memo is here", () => opened(meetingId)?.memo === "- mine", WAIT);
  await other.send({ type: "setMeetingMemo", meetingId, text: "- from the CLI" });
  await until("another client's change arrived", () => opened(meetingId)?.memo === "- from the CLI", WAIT);
  expect(await page.client.command("meeting.setMemo", { meetingId, text: "- old", base: "- mine" })).toMatchObject({ ok: false, error: { code: "meetingMemoChanged" } });

  expect((await run(page, "meeting.transcript", { meetingId })).segments.map(({ text }) => text).join(" ")).toContain("twenty percent");
  expect((await run(page, "meeting.search", { query: "december" })).hits).toMatchObject([{ meetingId }]);
  expect(await run(page, "meeting.importFile", { path: file })).toEqual({ meetingId, duplicate: true });
  await until("the notes were given up or written", () => !["transcribing", "summarizing"].includes(opened(meetingId)?.status ?? "summarizing"), WAIT);
  await run(page, "meeting.delete", { meetingId });
  await until("it is gone", () => page.client.state(`meeting/${meetingId}`)?.availability === "missing", WAIT);
}, 240_000);

// parity: P11-036, P11-168, P11-170, P11-174, P23-280, P23-285
it("keeps personas and settings on the Host, and takes the starting personas once", async () => {
  const persona = { name: "Devil", description: "Asks for evidence.", opens: "persona" as const, feedback: "" };
  await run(page, "meeting.seedPersonas", { personas: [persona] });
  await until("they are here", () => state(page, "meetings").personas.length === 1, WAIT);
  await run(page, "meeting.seedPersonas", { personas: [persona, persona] });
  await run(page, "meeting.savePersona", { persona: { ...persona, name: "Partner" } });
  await until("the new one is here", () => state(page, "meetings").personas.map(({ name }) => name).join() === "Devil,Partner", WAIT);
  await run(page, "meeting.deletePersona", { personaId: state(page, "meetings").personas[0]!.id });
  await until("one is left", () => state(page, "meetings").personas.length === 1, WAIT);
  await run(page, "meeting.changeSettings", { briefingAuto: true });
  await until("the setting changed", () => state(page, "meetings").settings?.briefingAuto === true, WAIT);
}, 120_000);

// parity: P11-080, P11-188, P23-277
it("answers for the calendar page: no calendar, no recorder, a plan, a job that is not there", async () => {
  const start = new Date(Date.now() + 86_400_000);
  const event = { title: "Review", start: start.toISOString(), attendees: [{ name: "Sam" }], origin: "google" as const, ref: "google:review" };
  const { meeting } = await run(page, "meeting.plan", { event });
  await until("it is planned", () => state(page, "meetings").meetings.items.some(({ id, status }) => id === meeting!.meetingId && status === "planned"), WAIT);
  await run(page, "meeting.setAutoRecord", { meetingId: meeting!.meetingId, on: true });
  await until("it records by itself", () => state(page, "meetings").meetings.items[0]?.autoRecord === true, WAIT);
  expect(await page.client.command("meeting.startRecording", { meetingId: meeting!.meetingId })).toMatchObject({ ok: false, error: { code: "meetingNoWorker" } });
  const listing = await page.client.command("calendar.events", { from: start.toISOString(), to: new Date(start.getTime() + 60_000).toISOString() });
  expect(listing.ok ? listing.value : listing.error).toMatchObject(listing.ok ? { state: "notConnected", events: [] } : { uncertain: false });
  const removal = await page.client.command("cron.remove", { jobId: "no-such-job" });
  expect(["notFound", "unavailable"]).toContain(removal.ok ? "deleted" : removal.error.code);
}, 120_000);

// parity: P11-199, P22-195, P23-247, P23-251
it("follows the mailbox and changes it", async () => {
  await other.send({ type: "addInboxItem", title: "Release notes", body: "Ready to read." });
  await until("it arrived", () => state(page, "mailbox").items.items.some(({ title }) => title === "Release notes"), WAIT);
  const { id: itemId } = state(page, "mailbox").items.items.find(({ title }) => title === "Release notes")!;
  const stateOf = () => state(page, "mailbox").items.items.find(({ id }) => id === itemId)?.state;
  expect((await run(page, "mailbox.item", { itemId })).body).toBe("Ready to read.");
  expect(stateOf()).toBe("new");
  await run(page, "inbox.markOpened", { itemId });
  await until("it was opened", () => stateOf() === "pending", WAIT);
  await run(page, "mailbox.reschedule", { itemId, deliverAt: new Date(Date.now() + 3_600_000).toISOString() });
  await until("it comes later", () => stateOf() === "scheduled", WAIT);
  await run(page, "mailbox.reschedule", { itemId, now: true });
  await until("it is back", () => stateOf() === "new", WAIT);
  await run(page, "mailbox.setDone", { itemId, done: true });
  await until("it is handled", () => stateOf() === "done", WAIT);
  await run(page, "mailbox.remove", { itemId });
  await until("it is gone", () => stateOf() === undefined, WAIT);
}, 120_000);
