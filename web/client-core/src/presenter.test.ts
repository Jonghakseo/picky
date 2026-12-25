import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { InProcessPage } from "./bridge/in-process";
import type { CompletionNotice } from "./page/protocol";
import { FAST, fakeHost, listed, run, settled, startCore, state } from "./testing/core-page";
import { until, type FakeHost } from "./testing/fake-host";
import { FakeShell } from "./testing/fake-shell";

const completed = (completionId: string, sessionId = "a") => ({ type: "pickleCompletionNotice", completionId, sessionId, title: "Done", status: "completed" });
const chunk = (text: string) => ({ type: "mainNarrationChunk", contextId: "c", text });
const profiles = (host: FakeHost) => host.commandsOf("registerAppCapabilities").map(({ profile }) => profile);
const presented = (page: InProcessPage) => state(page, "presentation").events.map(({ event }) => ("text" in event ? event.text : event.type));

function presenter() {
  const missed: CompletionNotice[] = [];
  return { missed, onUnacknowledged: (notice: CompletionNotice) => void missed.push(notice) };
}

async function shellCore(timing = {}) {
  const host = await fakeHost();
  host.add({ id: "a" });
  host.add({ id: "b" });
  const shell = new FakeShell();
  const page = startCore(host, { shell, timing: { ...FAST, ...timing } });
  page.client.subscribe("presentation", () => {});
  await listed(page);
  return { host, shell, page, events: page.core.shellEvents };
}

async function attached(timing = {}) {
  const core = await shellCore(timing);
  const shows = presenter();
  const detach = core.events.attachPresenter(shows);
  await until("it is a desktop client", () => profiles(core.host).at(-1) === "desktop" && core.page.client.state("connection")?.status === "connected");
  return { ...core, shows, detach };
}

describe("a presenter that comes and goes", () => {
  // parity: P23-002, P20-202
  it("makes client-core a desktop client while it is there, with every card kept", async () => {
    const { host, page, events } = await shellCore();
    expect(profiles(host)).toEqual(["core"]);
    expect(state(page, "presentation").attached).toBe(false);
    const cards: number[] = [];
    page.client.subscribe("dock", ({ rows }) => void cards.push(Object.keys(rows).length));
    const first = events.attachPresenter(presenter());
    await until("it registered again", () => profiles(host).length === 2 && page.client.state("connection")?.sessions === "complete");
    await until("the pages know", () => state(page, "presentation").attached);
    const second = events.attachPresenter(presenter());
    first();
    await settled(page);
    expect(profiles(host), "one presenter took over from the other").toEqual(["core", "desktop"]);
    second();
    await until("it is no desktop client any more", () => profiles(host).length === 3 && page.client.state("connection")?.sessions === "complete");
    expect(profiles(host)[2]).toBe("core");
    expect(new Set(cards)).toEqual(new Set([2]));
  });

  // parity: P23-083, P23-084
  it("gets narration and overlays in order and keeps each until it took it", async () => {
    const { host, page } = await attached();
    const point = { type: "pointerOverlayRequested", request: { id: "p", x: 1, y: 2 } };
    for (const frame of [chunk("One."), point, chunk("Two."), { type: "quickReply", contextId: "c", text: "One. Two.", isFinal: true, didStreamNarration: true }]) host.broadcast(frame);
    await until("all arrived", () => presented(page).length === 4);
    expect(presented(page)).toEqual(["One.", "pointerOverlayRequested", "Two.", "One. Two."]);
    const { events } = state(page, "presentation");
    expect(events[1]!.event).toEqual(point);
    await run(page, "presentation.acknowledge", { through: events[1]!.seq });
    expect(presented(page)).toEqual(["Two.", "One. Two."]);
    host.broadcast(chunk("Three."));
    await until("the next one arrived", () => presented(page).length === 3);
    expect(state(page, "presentation").events.map(({ seq }) => seq)).toEqual([events[2]!.seq, events[3]!.seq, events[3]!.seq + 1]);
  });

  it("drops what nobody took in time, and everything when the presenter leaves", async () => {
    const { host, page, shows, detach } = await attached({ noticeAcknowledgeMs: 100 });
    host.broadcast(chunk("too late"));
    await until("it arrived", () => presented(page).length === 1);
    await until("it was dropped", () => presented(page).length === 0);
    host.broadcast(chunk("cut off"));
    host.broadcast(completed("c1"));
    await until("both arrived", () => presented(page).length === 1 && state(page, "ui").notices.length === 1);
    detach();
    expect(shows.missed.map(({ completionId }) => completionId)).toEqual(["c1"]);
    await until("nothing waits", () => presented(page).length === 0);
  });
});

describe("notices on a shell", () => {
  // parity: P21-196, P21-197, P05-014, P22-074
  it("shows a finished Pickle once, but not while its card is on screen, nor later", async () => {
    const { host, page, shell, events, shows } = await attached({ noticeAcknowledgeMs: 80 });
    events.visibleCardsChanged([{ sessionId: "a", display: "left" }]);
    host.broadcast(completed("seen"));
    host.broadcast(completed("other", "b"));
    await until("the other one shows", () => shell.notices.length === 1);
    expect(shell.notices[0]).toMatchObject({ id: "other", body: "Done" });
    events.noticeShown("other");
    events.visibleCardsChanged([]);
    host.broadcast(completed("seen"));
    host.broadcast(completed("other", "b"));
    await settled(page);
    expect(shell.notices).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(shows.missed).toEqual([]);
  });

  it("opens the Pickle whose notice was clicked and withdraws a settled one", async () => {
    const { host, page, shell, events } = await attached();
    for (const id of ["c1", "c2", "c3"]) host.broadcast(completed(id, "b"));
    await until("they show", () => shell.notices.length === 3);
    events.noticeClicked("c1");
    await until("the card opens", () => state(page, "ui").cardRequest?.sessionId === "b");
    expect(state(page, "ui").selectedSessionId).toBe("b");
    events.noticeDismissed("c2");
    await run(page, "ui.dismissNotice", { completionId: "c3" });
    expect(state(page, "ui").notices).toEqual([]);
    expect(shell.withdrawn).toEqual(["c1", "c2", "c3"]);
  });

  const notice = (id: string, inMs: number) => ({ id, itemId: "i", itemName: "Token", target: "GET example.com", startedAt: new Date().toISOString(), firesAt: new Date(Date.now() + inMs).toISOString() });
  const vault = (...notices: unknown[]) => ({ type: "vaultSnapshot", revision: 1, items: [{ id: "i", name: "not for this topic" }], grants: [], notices });

  // parity: P08-205, P08-207
  it("stops claiming to show credential uses when no page took one, until a page looks again", async () => {
    const { host, page } = await attached({ noticeAcknowledgeMs: 100 });
    const capabilities = () => host.commandsOf("registerAppCapabilities").at(-1)!.capabilities as string[];
    const reconnected = (count: number) => until("it registered again", () => host.commandsOf("registerAppCapabilities").length === count && page.client.state("connection")?.sessions === "complete");
    const watch = () => page.client.subscribe("vault", () => {});
    const leave = watch();
    host.broadcast(vault(notice("shown", 60_000)));
    await until("it waits", () => state(page, "vault").notices.length === 1);
    expect(JSON.stringify(state(page, "vault"))).not.toContain("not for this topic");
    await run(page, "vault.acknowledgeNotice", { noticeId: "shown" });
    host.broadcast(vault(notice("shown", 60_000)));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(capabilities()).toContain("vault");
    // Without a desktop client that shows it the Host refuses the use with `vaultNeedsUser`, in its own words for the agent.
    host.broadcast(vault(notice("shown", 60_000), notice("unseen", 60_000)));
    await reconnected(3);
    expect(capabilities()).not.toContain("vault");
    expect(host.commandsOf("resolveVaultNotice")).toEqual([]);
    leave();
    watch();
    await reconnected(4);
    expect(capabilities()).toContain("vault");
  });

  // parity: P22-196, P22-197, P22-205
  it("counts new mail and keeps the arrivals until one is opened", async () => {
    const { host, page } = await attached();
    page.client.subscribe("inbox", () => {});
    expect(state(page, "inbox")).toEqual({ loaded: false, newCount: 0, arrivals: [], otherArrivals: 0 });
    host.broadcast({ type: "inboxSnapshot", revision: 1, items: [{ id: "i1", state: "new" }, { id: "i2", state: "done" }], usage: {} });
    for (const id of ["i1", "i3", "i1"]) host.broadcast({ type: "inboxItemArrived", item: { id, title: id, state: "new", source: { kind: "cli" } } });
    await until("they arrived", () => state(page, "inbox").arrivals.map(({ id }) => id).join() === "i3,i1");
    expect(state(page, "inbox")).toMatchObject({ loaded: true, newCount: 1 });
    await run(page, "inbox.dismissArrival", { itemId: "i3" });
    expect(state(page, "inbox").arrivals).toEqual([]);
  });
});

describe("what a page asks of the shell", () => {
  // parity: P09-223, P20-035
  it("reaches it, within limits, and is refused where there is none", async () => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), "picky-shell-")));
    try {
      const file = join(folder, "report.md");
      await writeFile(file, "# Report");
      await writeFile(join(folder, "run.cmd"), "echo no");
      const { host, page, shell } = await shellCore();
      host.commit("a", [{ type: "artifactsSet", artifacts: [{ id: "r", kind: "report", title: "R", path: file, updatedAt: "2026-12-01T00:00:00.000Z" }] }]);
      await settled(page);
      await run(page, "shell.openWindow", { window: { kind: "review", sessionId: "a" } });
      await run(page, "shell.openUrl", { url: "https://example.com/x" });
      await run(page, "shell.openFile", { sessionId: "a", path: file });
      await run(page, "shell.openFile", { sessionId: "a", path: file, reveal: true });
      expect(await run(page, "shell.chooseFolder", {})).toEqual({ path: "/chosen" });
      expect(await run(page, "shell.chooseProgram", { startIn: folder })).toEqual({ path: "/chosen/logins.csv" });
      await run(page, "shell.writeClipboard", { text: "copied" });
      expect(await run(page, "shell.readClipboard", {})).toEqual({ text: "copied" });
      const calls = shell.calls.map(([name, value]) => [name, typeof value === "string" && name.endsWith("File") ? value.split(/[\\/]/).at(-1) : value]);
      expect(calls).toEqual([["openWindow", { kind: "review", sessionId: "a" }], ["openUrl", "https://example.com/x"], ["openFile", "report.md"], ["revealFile", "report.md"], ["chooseFolder", {}], ["chooseFile", { extensions: ["exe", "cmd", "bat"], startIn: folder }]]);
      for (const url of ["file:///etc/passwd", "javascript:alert(1)", "ms-settings:privacy", "nonsense"]) expect(await page.client.command("shell.openUrl", { url })).toMatchObject({ ok: false, error: { code: "invalid" } });
      expect(await page.client.command("shell.openFile", { sessionId: "a", path: join(folder, "run.cmd") })).toMatchObject({ ok: false, error: { code: "notReferenced" } });
      shell.fails = "no program for this file";
      expect(await page.client.command("shell.openFile", { sessionId: "a", path: file })).toMatchObject({ ok: false, error: { message: "no program for this file", uncertain: false } });

      const browser = startCore(host);
      await listed(browser);
      // A client without a shell, as in every test and check of client-core, opens nothing.
      for (const [name, args] of [["shell.openUrl", { url: "https://example.com" }], ["shell.openFile", { sessionId: "a", path: file }], ["shell.openFile", { sessionId: "a", path: file, reveal: true }], ["shell.chooseFolder", {}], ["shell.chooseProgram", {}], ["shell.openWindow", { window: { kind: "hub" } }], ["shell.openLink", { url: "picky://hub" }], ["host.showLogs", {}]] as const) expect(await browser.client.command(name, args as never), name).toMatchObject({ ok: false, error: { code: "noShell" } });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
