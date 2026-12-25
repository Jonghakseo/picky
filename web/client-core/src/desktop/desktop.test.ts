/** What client-core does as the desktop app: its own notices, `picky open`, links, and ending archived Pickles' processes. */
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { PickyAgentSession, PickyExtensionUiRequest } from "@src/protocol";
import type { InProcessPage } from "../bridge/in-process";
import { VOICE_TEXTS } from "../voice/voice-text";
import { CONTINUE_TEXTS, resumeCommand } from "../commands/work";
import { FAST, fakeHost, listed, openSession, run, settled, startCore, state } from "../testing/core-page";
import { until, type FakeHost } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";
import { runtimeSettings } from "../voice/testing/settings";
import { BANNER_TEXTS, plainBlocks } from "./banners";
import { MEETING_BANNER_TEXTS } from "./meeting-banners";
import { firstPickyLink, parsePickyLink } from "./deep-link";

const appSettings = (revision: number, changes = {}) => ({ type: "appSettingsSnapshot", revision, file: "saved", settings: { ...runtimeSettings({ appLanguage: "en" }), notifications: { notifyOnFailed: true, notifyOnWaitingForInput: true }, inbox: { arrivalNotices: true }, ...changes }, secrets: {} });
const question = (id: string, more = {}) => ({ id, sessionId: "a", method: "input" as const, createdAt: "2026-12-01T00:00:00.000Z", ...more });
async function reconnected(host: FakeHost, page: InProcessPage): Promise<void> {
  const count = host.commandsOf("registerAppCapabilities").length;
  host.dropClients();
  await until("it registered again", () => host.commandsOf("registerAppCapabilities").length > count);
  await listed(page);
  await settled(page);
}
/** Also in what the Host lists: another Pickle's change can make the client ask for this one again. */
function patch(host: FakeHost, sessionId: string, change: Partial<PickyAgentSession>): void {
  Object.assign(host.sessions.get(sessionId)!.projection, change);
  host.commit(sessionId, [{ type: "metaPatch", patch: change }]);
}
const ask = (host: FakeHost, sessionId: string, request: PickyExtensionUiRequest) => host.commit(sessionId, [{ type: "extensionUiRequestSet", request }]);

async function desktop(sessions: Array<Partial<PickyAgentSession> & { id: string }> = [{ id: "a", title: "Research", status: "running" }, { id: "b", title: "Other" }], timing = {}) {
  const host = await fakeHost();
  for (const session of sessions) host.add(session);
  const shell = new FakeShell();
  const page = startCore(host, { shell, presenter: { onUnacknowledged: () => {} }, timing: { ...FAST, ...timing }, systemLanguages: () => ["en"] });
  await listed(page);
  host.broadcast(appSettings(1));
  await settled(page);
  return { host, shell, page, events: page.core.shellEvents };
}

const opened = (shell: FakeShell) => shell.calls.filter(([name]) => name === "openWindow").map(([, window]) => window);
const statusOf = (page: InProcessPage, id: string) => state(page, "dock").rows[id]?.status;

describe("notices of Pickles", () => {
  // parity: P22-072, P22-075, P22-077, P21-198, P23-168, P23-169, P23-171, P23-172
  it("tells a failure once, and again after the Pickle ran again", async () => {
    const { host, shell, page } = await desktop();
    patch(host, "a", { status: "failed", lastSummary: "The build broke" });
    await until("it shows", () => shell.notices.length === 1);
    expect(shell.notices[0]).toMatchObject({ title: "Pickle task failed", body: "The build broke" });
    patch(host, "a", { lastSummary: "The build broke again" });
    for (const status of ["running", "completed", "cancelled", "blocked", "queued"] as const) patch(host, "a", { status, lastSummary: "Done" });
    patch(host, "a", { status: "failed", lastSummary: "Agent error" });
    await until("the new failure shows", () => shell.notices.length === 2);
    expect(shell.notices[1]!.body).toBe("Open logs for details.");
    await settled(page);
    expect(shell.notices).toHaveLength(2);
  });

  // parity: P22-073, P23-170, P19-080, P19-083
  it("tells each question once and opens its Pickle on a click", async () => {
    const { host, shell, page, events } = await desktop();
    ask(host, "a", question("q1", { title: "Title", prompt: "Which branch?" }));
    patch(host, "a", { status: "waiting_for_input" });
    await until("it shows", () => shell.notices.length === 1);
    patch(host, "a", { lastSummary: "still waiting" });
    ask(host, "a", question("q2"));
    await until("the next question shows", () => shell.notices.length === 2);
    expect(shell.notices.map(({ title, body }) => [title, body])).toEqual([["Input needed", "Which branch?"], ["Input needed", "Research"]]);
    events.noticeClicked(shell.notices[0]!.id);
    await until("the card opens", () => state(page, "ui").cardRequest?.sessionId === "a");
    const { revision } = state(page, "ui").cardRequest!;
    events.noticeClicked("one of an earlier run");
    await settled(page);
    expect([opened(shell), state(page, "ui").cardRequest!.revision]).toEqual([[], revision]);
  });

  // parity: P23-066, P23-067
  it("words the questions of Picky's own tools itself", async () => {
    const { host, shell } = await desktop();
    const params = { item: "Sentry_API", target: "GET sentry.io", requesterKind: "pickle", scopes: ["once"] };
    const presentations: unknown[] = [
      { code: "vaultUseApproval", params: { ...params, route: "command" } }, { code: "vaultUseApproval", params }, { code: "connectorGmailSearch", params: { query: "from:bank" } },
    ];
    patch(host, "a", { status: "waiting_for_input" });
    for (const [index, presentation] of presentations.entries()) ask(host, "a", question(`q${index}`, { title: "Allow the daemon's words?", presentation }) as PickyExtensionUiRequest);
    await until("all show", () => shell.notices.length === 3);
    expect(shell.notices.map(({ body }) => body)).toEqual(["Use the “Sentry_API” token in a command?", "Use the “Sentry_API” token?", "Let Picky search your Gmail?"]);
  });

  // parity: P22-076, P22-072, P20-216, P19-210
  it("is silent about what was so before, what the user sees on a card, and what the settings turn off", async () => {
    const { host, shell, page, events } = await desktop([{ id: "a", status: "failed" }, { id: "b", status: "running" }, { id: "c", status: "running" }]);
    expect(shell.notices).toEqual([]);
    events.visibleCardsChanged([{ sessionId: "b", display: "left" }]);
    patch(host, "b", { status: "failed" });
    await until("b failed", () => statusOf(page, "b") === "failed");
    events.visibleCardsChanged([]);
    patch(host, "b", { lastSummary: "later" });
    host.broadcast(appSettings(2, { notifications: { notifyOnFailed: false, notifyOnWaitingForInput: false } }));
    patch(host, "c", { status: "failed" });
    await until("c failed", () => statusOf(page, "c") === "failed");
    patch(host, "b", { status: "waiting_for_input" });
    ask(host, "b", question("q-off", { title: "May I?" }) as PickyExtensionUiRequest);
    await until("b waits", () => statusOf(page, "b") === "waiting_for_input");
    await reconnected(host, page);
    expect(shell.notices).toEqual([]);
  });

  it("leaves them to the other client without a presenter", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running" });
    const shell = new FakeShell();
    const page = startCore(host, { shell });
    await listed(page);
    patch(host, "a", { status: "failed" });
    await until("it failed", () => statusOf(page, "a") === "failed");
    expect(shell.notices).toEqual([]);
  });

  // parity: P23-166, P23-167
  it("says what a finished Pickle did without Markdown", async () => {
    const { host, shell } = await desktop();
    host.broadcast({ type: "pickleCompletionNotice", completionId: "c1", sessionId: "a", title: "**Research**", status: "completed", summary: "# Result\nAll *three* `tests`\npass.\n\n---\n- one\n- [two](https://example.com)\n```sh\nmake all\n```" });
    host.broadcast({ type: "pickleCompletionNotice", completionId: "c2", sessionId: "a", title: "**Research**", status: "completed", summary: "---" });
    await until("both show", () => shell.notices.length === 2);
    expect(shell.notices.map(({ title, body }) => [title, body])).toEqual([["Task completed", "Result\nAll three tests pass.\none\ntwo\nmake all"], ["Task completed", "Research"]]);
    expect(plainBlocks("> quoted\n1. first\nsecond line")).toBe("quoted\nfirst second line");
  });

  it("speaks the words of the app's catalog", async () => {
    const catalog = JSON.parse(await readFile(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }> };
    const texts = { ...BANNER_TEXTS, ...MEETING_BANNER_TEXTS, "hud.error.retry.continuePrompt": CONTINUE_TEXTS };
    for (const [key, text] of Object.entries(texts)) {
      expect({ en: catalog.strings[key]?.localizations.en?.stringUnit.value, ko: catalog.strings[key]?.localizations.ko?.stringUnit.value }, key).toEqual(text);
    }
    expect(Object.keys(VOICE_TEXTS)).not.toContain("notif.session.failed.title");
  });
});

describe("mail", () => {
  const arrive = (host: FakeHost, id: string, source: Record<string, unknown> = { kind: "cli", label: "deploy" }) => host.broadcast({ type: "inboxItemArrived", item: { id, title: `Item ${id}`, state: "new", source } });

  // parity: P22-209, P22-210, P22-211, P22-212, P21-201, P21-202, P21-017, P19-209, P23-249
  it("shows in the dock, as one silent notice while no dock is on screen, and not at all when it is turned off", async () => {
    const { host, shell, page, events } = await desktop();
    page.client.subscribe("inbox", () => {});
    const rows = () => state(page, "inbox").arrivals.map(({ id }) => id);
    arrive(host, "i1");
    await until("the dock has it", () => rows().length === 1);
    events.dockShownChanged(false);
    arrive(host, "i2");
    arrive(host, "i3", { kind: "main" });
    await until("the notices show", () => shell.notices.length === 2);
    expect(shell.notices).toEqual([
      { id: "inbox:i2", title: "Item i2", subtitle: "Inbox", body: "Command line · deploy", silent: true, about: { kind: "inbox", itemId: "i2" } },
      { id: "inbox:i3", title: "Item i3", subtitle: "Inbox · and 1 more", body: "Picky", silent: true, replaces: "inbox:i2", about: { kind: "inbox", itemId: "i3" } },
    ]);
    events.noticeClicked("inbox:i3");
    expect(opened(shell)).toEqual([{ kind: "hub", page: "inbox", itemId: "i3" }]);
    host.broadcast(appSettings(2, { inbox: { arrivalNotices: false } }));
    arrive(host, "i4");
    events.dockShownChanged(true);
    await settled(page);
    arrive(host, "i5");
    host.broadcast({ type: "inboxSnapshot", revision: 9, items: ["i4", "i5"].map((id) => ({ id, title: `Item ${id}`, state: "new", source: { kind: "cli" } })), usage: {} });
    await settled(page);
    // The dock's own row went when a notice took its place. The count does not depend on the switch.
    expect([rows(), shell.notices.length, state(page, "inbox").newCount]).toEqual([[], 2, 2]);
  });

  // parity: P22-213
  it("leaves a briefing to the row of its meeting while that row shows, and tells any other", async () => {
    const { host, page } = await desktop();
    page.client.subscribe("inbox", () => {});
    const soon = new Date(Date.now() + 5 * 60_000).toISOString();
    host.broadcast({ type: "meetingsSnapshot", revision: 1, settings: { briefings: true, briefingLeadMinutes: 10 }, meetings: [{ id: "m1", title: "Review", status: "planned", briefingItemId: "i1", event: { title: "Review", start: soon } }] });
    arrive(host, "i1", { kind: "meeting", meetingId: "m1" });
    arrive(host, "i2", { kind: "meeting", meetingId: "m2" });
    await until("the other one shows", () => state(page, "inbox").arrivals.length === 1);
    expect(state(page, "inbox").arrivals.map(({ id }) => id)).toEqual(["i2"]);
    await run(page, "meetingDesk.note", { meetingId: "m1", as: "dismissed" });
    arrive(host, "i1", { kind: "meeting", meetingId: "m1" });
    await until("without the row it is told", () => state(page, "inbox").arrivals.length === 2);
  });
});

describe("picky:// links", () => {
  // parity: P01-071, P21-018, P23-151, P19-064, P19-065, P19-067, P19-068, P19-069
  it.each([
    ["picky://hub", { kind: "hub" }],
    ["picky://hub/statistics", { kind: "hub", page: "statistics" }],
    ["picky://panel/status", { kind: "hub", page: "dashboard" }],
    ["picky://panel/settings", { kind: "hub", page: "settings" }],
    ["picky://settings", { kind: "hub", page: "settings" }],
    ["picky://settings/builtinTools", { kind: "hub", page: "settings", section: "builtinTools" }],
    ["picky://inbox", { kind: "hub", page: "inbox" }],
    ["picky://inbox/i1", { kind: "hub", page: "inbox", itemId: "i1" }],
    ["picky://meeting/m1?t=04:12", { kind: "hub", page: "meetings", itemId: "m1", atMs: 252_000 }],
    ["picky://hub/Updates", { kind: "hub", page: "guides" }],
    ["picky://panel/messages", { kind: "hub", page: "conversation" }],
    ["picky://settings/cursorBubbles", { kind: "hub", page: "settings", section: "cursorBubbles" }],
    ["picky://reminder/i%201", { kind: "hub", page: "inbox", itemId: "i 1" }],
    ["picky://meeting/m1?t=1:02:03", { kind: "hub", page: "meetings", itemId: "m1", atMs: 3_723_000 }],
    ["picky://meeting/m1?t=1:99", { kind: "hub", page: "meetings", itemId: "m1" }],
  ])("%s opens its window", (link, window) => {
    expect(parsePickyLink(link)).toEqual({ kind: "window", window });
  });

  // parity: P19-061, P19-062, P19-063, P19-064, P19-070, P19-072
  it("that name nothing are refused, and what an agent wrote opens no Pickle", async () => {
    for (const link of ["https://picky.day", "picky://hub/constructor", "picky://settings/nowhere", "picky://pickle", "picky://pickle/a/b", "picky://inbox/%E0%A4%A", "nonsense"]) expect(parsePickyLink(link), link).toBeUndefined();
    expect(firstPickyLink("picky://hub/inbox or [here](picky://hub/vault) or [there](picky://hub)")).toBe("picky://hub/vault");
    const { host, shell, page } = await desktop();
    await run(page, "shell.openLink", { url: "picky://hub/vault" });
    expect(await page.client.command("shell.openLink", { url: "picky://pickle/a" })).toMatchObject({ ok: false, error: { code: "notFound" } });
    host.broadcast({ type: "mainMessagesSnapshot", messages: [{ role: "assistant", text: "[old](picky://hub/memory)", createdAt: "2026-12-01T00:00:00.000Z" }] });
    host.broadcast({ type: "mainMessageAppended", message: { role: "user", text: "[mine](picky://hub/memory)", createdAt: "2026-12-01T00:00:01.000Z" } });
    host.broadcast({ type: "mainMessageAppended", message: { role: "assistant", text: "Type picky://hub/plugins.", createdAt: "2026-12-01T00:00:02.000Z" } });
    host.broadcast({ type: "mainMessageAppended", message: { role: "assistant", text: "Open [settings](picky://settings/voice), not [this](picky://hub/remote).", createdAt: "2026-12-01T00:00:03.000Z" } });
    await until("the reply's link opened", () => opened(shell).length === 2);
    expect(opened(shell)).toEqual([{ kind: "hub", page: "vault" }, { kind: "hub", page: "settings", section: "voice" }]);
    await until("the page has all", () => state(page, "main").messages.items.length === 4);
    expect(shell.calls.map(([name]) => name), "an address of Picky's never goes to the browser").toEqual(["openWindow", "openWindow"]);
  });
});

describe("the CLI", () => {
  // parity: P21-217, P23-151, P23-152, P23-155, P16-053, P19-071, P19-072, P19-073, P19-074, P19-075, P19-076, P19-079
  it("does what the matching control does and says why when it cannot", async () => {
    const { host, shell, page } = await desktop([{ id: "a" }, { id: "old", archived: true }]);
    expect(host.commandsOf("registerAppCapabilities").at(-1)!.capabilities).toContain("appControl");
    const answers = () => host.commandsOf("completeAppControl");
    const control = async (action: string, target?: string) => {
      const count = answers().length;
      host.broadcast({ type: "appControlRequested", requestId: `r${count}`, action, ...(target ? { target } : {}) });
      await until(`${action} was answered`, () => answers().length === count + 1);
      expect(answers()[count]!.requestId).toBe(`r${count}`);
      return answers()[count]!.errorCode;
    };
    const said = () => answers().at(-1)!.errorMessage;
    expect(await control("open", "picky://hub/inbox")).toBeUndefined();
    expect(opened(shell)).toEqual([{ kind: "hub", page: "inbox" }]);
    expect(await control("open", "picky://pickle/a")).toBeUndefined();
    await until("its card opens", () => state(page, "ui").cardRequest?.sessionId === "a");
    expect(await control("open", "picky://pickle/old")).toBe("APP_CONTROL_PICKLE_ARCHIVED");
    expect(said()).toBe("Pickle old is archived. Run picky pickle-unarchive old first, then open it.");
    expect(await control("open", "picky://pickle/none")).toBe("APP_CONTROL_TARGET_NOT_FOUND");
    expect(await control("open", "picky://nowhere")).toBe("APP_CONTROL_TARGET_UNKNOWN");
    expect(await control("open")).toBe("APP_CONTROL_TARGET_REQUIRED");
    expect(said()).toMatch(/^Name what to open: picky:\/\/hub, .* or picky:\/\/pickle\/<session id>\.$/);
    expect(await control("stopMain")).toBeUndefined();
    expect(host.commandsOf("abortMainAgent")).toHaveLength(1);
    expect(await control("messengerStatus")).toBe("APP_CONTROL_UNAVAILABLE");
    expect(await control("somethingNew")).toBe("APP_CONTROL_ACTION_UNKNOWN");
    expect(said()).toBe("This version of Picky cannot do somethingNew. Update Picky and try again.");
    host.answer = (command, reply) => {
      if (command.type !== "abortMainAgent" && command.type !== "resetMainAgent") return undefined;
      reply({ type: "error", code: "bad_message", message: "The main agent is busy.", commandId: command.id });
      return "handled";
    };
    expect([await control("stopMain"), said()]).toEqual(["APP_CONTROL_FAILED", "Picky could not stop the main agent."]);
    expect([await control("newMainConversation"), said()]).toEqual(["APP_CONTROL_FAILED", "The main agent is busy."]);
    let release = () => {};
    host.answer = (command, reply) => {
      if (command.type !== "resetMainAgent") return undefined;
      release = () => reply({ type: "ack", commandId: command.id });
      return "handled";
    };
    host.broadcast({ type: "appControlRequested", requestId: "first", action: "newMainConversation" });
    await until("the reset is under way", () => host.commandsOf("resetMainAgent").length === 2);
    expect(await controlRaw(host, "second")).toMatchObject({ errorCode: "APP_CONTROL_FAILED" });
    release();
    await until("the first one ended", () => answers().some(({ requestId }) => requestId === "first"));
    expect(answers().find(({ requestId }) => requestId === "first")!.errorCode).toBeUndefined();
  });

  async function controlRaw(host: FakeHost, requestId: string) {
    host.broadcast({ type: "appControlRequested", requestId, action: "newMainConversation" });
    await until("it was answered", () => host.commandsOf("completeAppControl").some((answer) => answer.requestId === requestId));
    return host.commandsOf("completeAppControl").find((answer) => answer.requestId === requestId);
  }
});

describe("an archived Pickle", () => {
  const work = (canReleaseRuntime: boolean) => ({ tracking: "ready", activeRootCount: canReleaseRuntime ? 0 : 1, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime }) as const;
  const approval = { operationId: "o", releaseToken: "t", sessionId: "a", daemonInstanceId: "d", runtimeInstanceId: "r", archiveIntentId: "i", workRevision: 1, controlGeneration: 1 };

  function ownedPickles(host: FakeHost): void {
    host.answer = (command, reply) => {
      if (command.type === "getAsyncControlContext") {
        reply({ type: "asyncControlContext", requestId: command.id, sessionId: command.sessionId, daemonInstanceId: "d", runtimeInstanceId: "r", workRevision: 1, controlGeneration: 1, archiveIntentId: "i", tracking: "ready", expectedProviders: [], readyProviders: [] });
      } else if (command.type === "asyncTaskCommand") {
        const { requestId } = command.command as { requestId: string };
        reply({ type: "asyncTaskCommandResult", sessionId: command.sessionId, result: { type: "asyncTaskCommandResult", requestId, outcome: "settled", releaseApproval: approval } });
      }
      return undefined;
    };
  }

  // parity: P22-078, P22-084, P22-085, P21-174
  it("ends its process after the undo time, once its work is done", async () => {
    const { host, page } = await desktop([{ id: "a", status: "running", asyncWorkSummary: work(false) }, { id: "old", archived: true, asyncWorkSummary: work(true) }], { archiveUndoMs: 60 });
    ownedPickles(host);
    patch(host, "a", { archived: true });
    await until("it left the dock", () => state(page, "dock").rows.a === undefined);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(host.commandsOf("getAsyncControlContext"), "it still works").toEqual([]);
    patch(host, "a", { status: "completed", asyncWorkSummary: work(true) });
    await until("it was released", () => host.commandsOf("commitRuntimeRelease").length === 1);
    expect(host.commandsOf("asyncTaskCommand")).toMatchObject([{ command: { type: "prepareRuntimeRelease", archiveIntentId: "i", runtimeInstanceId: "r" } }]);
    expect(host.commandsOf("commitRuntimeRelease")).toMatchObject([{ sessionId: "a", releaseToken: "t", daemonInstanceId: "d", runtimeInstanceId: "r" }]);
    patch(host, "a", { lastSummary: "late" });
    await settled(page);
    expect(host.commandsOf("getAsyncControlContext").map(({ sessionId }) => sessionId), "once, and not one archived earlier").toEqual(["a"]);
  });

  // parity: P22-079, P21-174
  it("that comes back within the undo time was never stopped", async () => {
    const { host, page } = await desktop([{ id: "a", status: "completed", asyncWorkSummary: work(true) }], { archiveUndoMs: 100 });
    ownedPickles(host);
    patch(host, "a", { archived: true });
    await until("it left the dock", () => state(page, "dock").rows.a === undefined);
    patch(host, "a", { archived: false });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(host.commandsOf("getAsyncControlContext")).toEqual([]);
    expect(statusOf(page, "a")).toBe("completed");
  });

  // parity: P22-061, P21-109, P21-188
  it("is found by its title, folder, status, summary, answer, and links", async () => {
    const { page } = await desktop([
      { id: "a", archived: true, title: "Payment", cwd: "/work/shop", archivedAt: "2026-12-02T00:00:00.000Z" },
      { id: "b", archived: true, title: "Other", finalAnswer: "Fixed the PAYMENT form", archivedAt: "2026-12-03T00:00:00.000Z" },
      { id: "c", archived: true, title: "Third", status: "failed" },
    ]);
    const find = async (query?: string) => (await run(page, "archive.list", query === undefined ? {} : { query })).rows.map(({ id }) => id);
    expect(await find("payment")).toEqual(["b", "a"]);
    expect(await find(" SHOP ")).toEqual(["a"]);
    expect(await find("failed")).toEqual(["c"]);
    expect(await find("")).toEqual(["b", "a", "c"]);
    expect(await find("nothing")).toEqual([]);
  });

  // parity: P22-020, P22-021, P21-130
  it("goes with its group only when the Host archived every member", async () => {
    const { host, page } = await desktop();
    await run(page, "dock.archiveGroup", { groupId: "g", mode: "continue" });
    expect(host.commandsOf("manageDockGroups")).toMatchObject([{ groupAction: "archiveGroup", groupId: "g", archiveMode: "continue" }]);
    host.answer = (command, reply) => {
      if (command.type !== "manageDockGroups") return undefined;
      reply({ type: "error", code: "bad_message", message: "b is busy", commandId: command.id });
      return "handled";
    };
    expect(await page.client.command("dock.archiveGroup", { groupId: "g" })).toMatchObject({ ok: false, error: { message: "b is busy", uncertain: false } });
  });
});

describe("a Pickle's own commands", () => {
  // parity: P21-150, P21-151
  it("goes on after a failure without repeating the request, or sends one again that never arrived", async () => {
    const { host, page } = await desktop([{ id: "a", status: "failed", lastRequest: { text: " Fix it ", createdAt: "2026-12-01T00:00:00.000Z" } as never }, { id: "b", status: "failed" }]);
    await run(page, "session.retry", { sessionId: "a", how: "continue" });
    await run(page, "session.retry", { sessionId: "a", how: "resend" });
    expect(host.commandsOf("steer").map(({ text }) => text)).toEqual(["Continue.", "Fix it"]);
    expect(await page.client.command("session.retry", { sessionId: "b", how: "resend" })).toMatchObject({ ok: false, error: { code: "notFound" } });
  });

  // parity: P21-205, P22-230, P03-062
  it("continues in a terminal", async () => {
    const { page } = await desktop([{ id: "a", cwd: "/work", piSessionFilePath: "/s/a.jsonl" }, { id: "b" }]);
    expect((await run(page, "session.resumeCommand", { sessionId: "a" })).command).toContain("a.jsonl");
    expect(await page.client.command("session.resumeCommand", { sessionId: "b" })).toMatchObject({ ok: false, error: { code: "notFound" } });
    expect(resumeCommand("/it's", "/s/a.jsonl", "darwin")).toBe(`cd '/it'\\''s' && pi --session '/s/a.jsonl'`);
    expect(resumeCommand("C:\\it's", "C:\\s\\a.jsonl", "win32")).toBe("Set-Location -LiteralPath 'C:\\it''s'; if ($?) { pi --session 'C:\\s\\a.jsonl' }");
  });

  // parity: P22-139, P22-140, P21-193
  it("remembers how far it was read until it is deleted", async () => {
    const { host, page } = await desktop();
    const view = openSession(page, "a");
    await run(page, "session.readThrough", { sessionId: "a", messageId: "m7" });
    expect(view().readThrough).toBe("m7");
    host.broadcast({ type: "sessionProjectionRemoved", sessionIds: ["a"], reason: "deleted" });
    await settled(page);
    host.sessions.delete("a");
    await reconnected(host, page);
    expect(state(page, "session/a")).toEqual({ availability: "missing" });
    host.add({ id: "a" });
    host.broadcast(host.snapshot("a"));
    await until("one with its id is back", () => state(page, "session/a").availability === "ready");
    expect(view().readThrough).toBeUndefined();
  });
});
