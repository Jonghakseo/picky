#!/usr/bin/env tsx
/** The Hub's Meetings, Calendar, Inbox, Conversation, and Guides pages as they ship, over client-core to a real Host in mock runtime. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@src/session-store";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { HostClient } from "../../client-core/src/host/host-client";
import { buildDesktop } from "../build.mjs";
import { runChecks, same, type Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

const pageRoot = await mkdtemp(join(tmpdir(), "picky-hub-home-"));
const host = await startMockHost({ ownsSettings: true });
// The mock runtime has no main agent, so the conversation is one the daemon kept from an earlier run.
await host.pause();
await new SessionStore(host.supportDir).saveMainAgentState({ messages: [
  { role: "user", text: "What was decided?", createdAt: "2026-12-01T09:00:00.000Z", meeting: { id: "m-1", title: "Price talk" } },
  { role: "assistant", text: "A **20%** discount.", createdAt: "2026-12-01T09:00:05.000Z" },
] });
await host.resume();
// The inbox comes only to a client that shows notices.
const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true, systemLanguages: () => ["en"], presenter: { onUnacknowledged: () => {} } });
const server = new PageServer(core, pageRoot);
/** Another client of the Host, as the CLI is. */
const other = new HostClient({ supportDir: host.supportDir, registration: () => ({ profile: "core", capabilities: ["sessionProjectionV2"] }), handlers: { onStatus: () => {}, onRegistering: () => {}, onFrame: () => {} } });

/** The link signs the tab in and shows the HUD; the Hub is its neighbor. */
async function openPage(page: Page, name: string): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.size(1100, 800);
  await page.open(server.issueLink()).catch(() => {});
  await page.until("the tab is signed in", "sessionStorage.length > 0 && location.pathname === '/'", 30_000);
  await page.open(`${await page.evaluate("location.origin")}/hub.html`);
  await page.until("the window is there and connected", "document.querySelector('.hb') && !document.querySelector('#hub-connection')", 30_000);
  await page.click(`#hub-nav-${name}`);
  await page.until(`${name} is open`, `document.querySelector("#hub-page-${name}:not([data-hidden]) h1")`);
}
const textOf = (selector: string): string => `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? "")`;

try {
  await buildDesktop({ outDir: pageRoot });
  await server.start();
  core.start();
  other.start();
  const { run, page: client } = await coreClient(core);
  client.client.subscribe("mailbox", () => {});
  client.client.subscribe("meetings", () => {});
  client.client.subscribe("main", () => {});
  const settled = async (what: string, done: () => boolean): Promise<void> => {
    for (const end = Date.now() + 30_000; !done();) {
      if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const talk = join(host.supportDir, "talk.txt");
  await writeFile(talk, "Maya: The yearly discount is twenty percent.\nSam: Then we ship in December.\n");
  const { meetingId } = await run("meeting.importFile", { path: talk, title: "Price talk" });

  await runChecks("Hub home pages, end to end", [
    ["meetings: the Host's list and transcript, a change made elsewhere, and a new title typed here", async (page) => {
      // parity: P11-042, P11-058, P11-108, P23-266, P23-270
      await openPage(page, "meetings");
      await page.until("the meeting is listed and open", `${textOf(".hm-list-scroll")}.includes("Price talk") && ${textOf(".hm-browser")}.includes("Price talk")`, 30_000);
      await other.send({ type: "editMeeting", meetingId, title: "Renamed elsewhere" });
      await page.until("the new title shows", `${textOf(".hm-list-scroll")}.includes("Renamed elsewhere")`);
      await page.click(".hm-list input");
      await page.type("december");
      await page.until("the hit", "document.querySelector('.hm-hit')");
      await page.click(".hm-hit");
      await page.until("its line in the transcript", `${textOf(".hm-browser")}.includes("Then we ship in December")`);
      await page.click(".hm-clear");
      await page.until("the list again", "document.querySelector('.hm-row')");
      const at = await page.centre(".hm-row");
      await page.mouse("mousePressed", at, { button: "right" });
      await page.mouse("mouseReleased", at, { button: "right" });
      await page.until("the menu", "document.querySelector('[role=menuitem]')");
      await page.click("[role=menuitem]");
      await page.until("the title is a field", "document.activeElement?.matches('textarea, input') && document.activeElement.value === 'Renamed elsewhere'");
      await page.evaluate("document.activeElement.select()");
      await page.type("Typed here");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await settled("the Host has it", () => client.client.state("meetings")?.meetings.items.some(({ title }) => title === "Typed here") === true);
    }],
    ["calendar: a meeting planned on the Host, and what a missing calendar and missing jobs say", async (page) => {
      // parity: P11-179, P11-188
      await openPage(page, "calendar");
      // The page opens around the hour it is, and a block outside of what it shows cannot be clicked.
      const start = new Date(new Date().setHours(Math.min(new Date().getHours(), 22), 0, 0, 0));
      await other.send({ type: "planMeeting", event: { title: "Design review", start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), attendees: [{ name: "Sam" }], origin: "google", ref: "google:review" } });
      await page.until("it is on the calendar", "document.querySelector('.hc-block[data-kind=planned]')?.textContent.includes('Design review')", 30_000);
      await page.click(".hc-block[data-kind=planned]");
      await page.until("its details", `${textOf(".hc-detail")}.includes("Sam")`);
      await page.until("the page says that it has no jobs", "document.querySelector('.hc-no-jobs')", 30_000);
    }],
    ["calendar: a scheduled job of Cron's files shows by itself, with what it is told to do", async (page) => {
      // parity: P11-181, P19-158
      const cronDir = join(host.supportDir, "pi-agent", "cron");
      await openPage(page, "calendar");
      await mkdir(cronDir, { recursive: true });
      const promptFile = join(cronDir, "daily-report.md");
      await writeFile(promptFile, "# Morning report\n\nCount the open pull requests.\n");
      await writeFile(join(cronDir, "jobs.json"), JSON.stringify({ version: 2, history: [], jobs: [{ id: "daily-report", name: "daily-report", enabled: true, kind: "cron", schedule: "0 9 * * *", promptFile, cwd: host.supportDir, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() }] }));
      await page.until("the jobs have a lane", "document.querySelector('.hc-lane-header')", 30_000);
      if (await page.evaluate("document.querySelector('.hc-lane-header').getAttribute('aria-expanded') === 'false'")) await page.click(".hc-lane-header");
      await page.until("the job has a row under its heading", `${textOf(".hc-lane-name")}.includes("Morning report")`);
      await page.click(".hc-lane-name");
      await page.until("its instructions", `${textOf("#hub-page-calendar")}.includes("Count the open pull requests.")`);
      await openPage(page, "dashboard");
      await page.until("it is coming up on the dashboard", `${textOf("#hub-page-dashboard")}.includes("Morning report")`, 30_000);
    }],
    ["inbox: an item that arrives is listed, opened, read, and handled", async (page) => {
      // parity: P11-199, P22-198, P23-251
      await openPage(page, "inbox");
      await other.send({ type: "addInboxItem", title: "Release notes", body: "Ready to **read**." });
      await page.until("it opened with its body", `${textOf(".hin-row[aria-selected=true]")}.includes("Release notes") && ${textOf(".hin-browser")}.includes("Ready to read.")`, 30_000);
      const stateOf = () => client.client.state("mailbox")?.items.items.find(({ title }) => title === "Release notes")?.state;
      await settled("the Host counts it as opened", () => stateOf() === "pending");
      await page.click(".hin-row");
      await page.key("e", { code: "KeyE", keyCode: 69 });
      await settled("the Host has it as handled", () => stateOf() === "done");
      await page.until("it left the tab", "document.querySelector('.hin-row') === null");
    }],
    ["conversation: what the daemon kept shows with its meeting, and words typed here reach the main agent", async (page) => {
      // parity: P11-218, P12-215, P23-047, P23-078
      await openPage(page, "conversation");
      await page.until("both messages", "document.querySelector('.hv-message[data-role=user]')?.textContent.includes('What was decided?') && document.querySelector('.hv-message[data-role=assistant] strong')?.textContent === '20%'");
      same(await page.evaluate("document.querySelector('.hv-reference').textContent"), "Price talk");
      await page.click(".hv-composer textarea");
      await page.type("Is the total right?");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("it was taken", "document.querySelector('.hv-composer textarea').value === '' && !document.querySelector('.hv-composer [role=alert]')");
      await settled("a turn of the main agent runs", () => client.client.state("main")?.busy === true);
    }],
    ["guides: the app's own guides with their pictures", async (page) => {
      // parity: P11-256
      await openPage(page, "guides");
      await page.until("the cards", "document.querySelectorAll('.hg-card').length > 5");
      await page.until("the first picture is drawn", "document.querySelector('.hg-cover canvas')?.width > 300 || document.querySelector('.hg-cover canvas')?.height > 0 && document.querySelector('.hg-cover canvas')?.width !== 300", 30_000);
      await page.click(".hg-card");
      await page.until("the viewer plays it", "['animated', 'still'].includes(document.querySelector('.hg-picture')?.dataset.state)", 30_000);
    }],
  ]);
  client.close();
} finally {
  other.stop();
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(pageRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
