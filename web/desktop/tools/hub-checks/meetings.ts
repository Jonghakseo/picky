/** What the Meetings page asks of client-core and the shell, on recorded topics. The page itself is worked in web/ui/tools/hub-harness/checks/meetings.mjs. */
import type { Page } from "../checks";
import { ok, same, type HubCheck, type HubPageDriver } from "../hub-check-kit";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const AT = "2026-12-01T09:00:00.000Z";
const SETTINGS = { transcriber: "apple", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true };
const COUNTS = { total: 0, open: 0, handing: 0, running: 0, done: 0 };
const meeting = (id: string, part: object = {}) => ({ id, title: `Meeting ${id}`, source: "recorded", status: "ready", attendees: [], interrupted: false, actionCounts: COUNTS, notesUnread: false, hasNotes: false, autoRecord: false, liveCandidates: [], bytes: 0, startedAt: AT, createdAt: AT, updatedAt: AT, ...part });
const sentOf = (page: Page, name: string): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter(({ name }) => name === ${JSON.stringify(name)}).map(({ args }) => args)`);
const press = async (page: Page, text: string): Promise<void> => {
  const node = `[...document.querySelectorAll("button")].find((one) => (one.textContent.trim() || one.getAttribute("aria-label")) === ${JSON.stringify(text)})`;
  await page.until(`there is ${text}`, node);
  await page.evaluate(`${node}.click()`);
};

/** The page on one meeting, in full. Every command is answered with nothing unless `answers` has a function's source for it. */
async function open(page: Page, hub: HubPageDriver, one: object & { id: string }, full: object = {}, answers = "{}"): Promise<void> {
  await hub.open();
  await page.evaluate(`(() => { const answers = ${answers}; __hub.source.answer = (name, args) => answers[name]?.(args) ?? { ok: true, value: null }; })()`);
  await hub.set("connection", HOST);
  await hub.settings();
  await hub.set("meetings", { loaded: true, meetings: { items: [one], more: 0, moreVersion: 0 }, unreadNotes: 0, settings: SETTINGS, personas: [] });
  await hub.set(`meeting/${one.id}`, { availability: "ready", meeting: { ...one, audio: [], folder: "", actions: [], runs: [], materials: [], ...full } });
  await page.click("#hub-nav-meetings");
  await page.until("the meeting is open", "document.querySelector('.hm-documents-row')");
}

export const checks: HubCheck[] = [
  ["meetings: the banner shows the clock of the capture, and the time since the start when something else records", async (page, hub) => {
    await open(page, hub, meeting("a", { status: "recording", startedAt: new Date(Date.now() - 3_600_000).toISOString() }));
    const banner = "document.querySelector('.hm-banner p').textContent";
    const live = (meetingId: string, elapsed: number): Promise<void> => hub.set("meetingLive", { canRecord: true, live: { meetingId, elapsed, lines: [], health: "listening" }, groqFinishedMs: {}, call: null });
    // parity: P11-067
    await live("a", 754);
    await page.until("the capture's clock", `${banner} === 'Recording \u00b7 12:34'`);
    await live("a", 755);
    await page.until("its next second", `${banner} === 'Recording \u00b7 12:35'`);
    // It stood still while the recording was paused, whatever the time since the start says.
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 2200))");
    same(await page.evaluate(banner), "Recording \u00b7 12:35");
    await live("other", 10);
    await page.until("the time since the start", `/^Recording \u00b7 1:00:\\d\\d$/.test(${banner})`);
    // parity: P11-068
    await press(page, "Open Meeting Card");
    same(await sentOf(page, "meetingDesk.openCard"), [{ meetingId: "a", opensOn: "browser" }]);
    // The Hub is on the third display. Its dock takes the card; hidden, the first that shows does; without any, client-core decides.
    await page.evaluate("(() => { const { displays, display } = __hub.host.shell; displays.value = ['10', '9', '3'].map((id) => ({ id, name: id })); display.value = '10'; __hub.source.sent.length = 0; })()");
    for (const shown of [{ "3": false }, { "10": false }, { "10": false, "3": false }, { "10": false, "9": false, "3": false }]) {
      await hub.settings({ hudDockVisibilityByDisplayID: shown });
      await press(page, "Open Meeting Card");
    }
    same(await sentOf(page, "meetingDesk.openCard"), [{ meetingId: "a", opensOn: "10" }, { meetingId: "a", opensOn: "3" }, { meetingId: "a", opensOn: "9" }, { meetingId: "a" }]);
  }],
  ["meetings: a briefing is asked for now, and again after a failure", async (page, hub) => {
    const start = new Date(Date.now() + 86_400_000);
    const event = { title: "Review", start: start.toISOString(), attendees: [], origin: "google", ref: "google:r" };
    const planned = meeting("p", { source: "planned", status: "planned", startedAt: undefined, event });
    await open(page, hub, planned);
    // parity: P11-082
    const ask = async (title: string, count: number): Promise<void> => {
      const before = await page.evaluate("Date.now()") as number;
      await press(page, title);
      await page.until("it was asked for", `__hub.source.sent.filter(({ name }) => name === 'meeting.writeBriefing').length === ${count}`);
      const { meetingId, deliverAt } = (await sentOf(page, "meeting.writeBriefing")).at(-1) as { meetingId: string; deliverAt: string };
      ok(meetingId === "p" && Date.parse(deliverAt) >= before && Date.parse(deliverAt) <= (await page.evaluate("Date.now()") as number), deliverAt);
    };
    await ask("Prepare Now", 1);
    await hub.set("meetings", { loaded: true, meetings: { items: [{ ...planned, briefingFailure: { at: AT, reason: "x" } }], more: 0, moreVersion: 0 }, unreadNotes: 0, settings: SETTINGS, personas: [] });
    await ask("Try Again", 2);
  }],
  ["meetings: a link is copied and a material's page opens outside, both through the shell", async (page, hub) => {
    await open(page, hub, meeting("a", { visibleRunId: "r" }), {
      runs: [{ id: "r", meetingId: "a", transcriber: "apple", state: "done", createdAt: AT }],
      materials: [{ id: "x", origin: "added", url: "https://www.notion.so/team/pricing", title: "Pricing", state: "read", text: "- one", textBy: "picky", readAt: AT, createdAt: AT, updatedAt: AT }],
    }, `{ "meeting.transcript": () => ({ ok: true, value: { segments: [{ startMs: 252000, endMs: 253000, speaker: "me", text: "Hello" }] } }) }`);
    // parity: P11-103
    await page.evaluate("__hub.outside = []; __hub.host.shell.openExternal = (url) => __hub.outside.push(url)");
    await page.click(".hm-documents-row");
    await page.click("button.hm-material-face");
    await press(page, "Open Original");
    same(await page.evaluate("__hub.outside"), ["https://www.notion.so/team/pricing"]);
    // parity: P11-062
    await press(page, "Copy link");
    // parity: P11-121
    await press(page, "Transcript");
    await page.until("the line is there", "document.querySelector('.hm-line')");
    await press(page, "Copy link to this moment");
    same(await sentOf(page, "shell.writeClipboard"), [{ text: "picky://meeting/a" }, { text: "picky://meeting/a?t=04:12" }]);
  }],
  ["meetings: the hand-off asks which of the dock's folders are still there", async (page, hub) => {
    await open(page, hub, meeting("a"), { actions: [{ meetingId: "a", number: 1, title: "Mail it", owner: "me", status: "open", updatedAt: AT }] }, `{ "folders.exist": ({ cwds }) => ({ ok: true, value: { exist: Object.fromEntries(cwds.map((cwd) => [cwd, cwd !== "/gone"])) } }) }`);
    await hub.set("dock", { entries: [], rows: {}, canEdit: true, archived: { count: 0, version: 0 }, folders: { pinned: ["/gone"], recent: ["/work"], frequent: [] }, canEditFolders: true });
    await press(page, "Hand to a Pickle\u2026");
    // parity: P11-075, P11-076
    await page.until("the sheet starts on the folder that is there", "document.querySelector('.hm-hand-off-folder > button')?.title === '/work'");
    await press(page, "Hand 1 to One Pickle");
    same(await sentOf(page, "meeting.handOff"), [{ meetingId: "a", numbers: [1], mode: "group", cwd: "/work" }]);
  }],
];
