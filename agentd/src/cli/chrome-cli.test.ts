import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { chromeEngineSourcePath } from "../features/chrome/engine.js";
import {
  CHROME_COMMANDS, ChromeCommandError, chromeErrorExitCode, limitTabs, limitTabSections, matchPageIds, nameDialogPage, pageIdReport,
  planChromeCommand, TAB_ACTION_COMMANDS, tabTitle,
} from "./chrome-cli.js";
import { type WaitConditions, type WaitEngine, waitForPage } from "./chrome-wait.js";

// The engine's answer to new_page, close_page, and the like: the command's own text, then every tab (McpResponse.js).
const AFTER_NEW_PAGE = [
  "# new_page response",
  "## Pages",
  "1: Inbox - Mail (https://mail.example.com/)",
  "2: Bug reports | Notion (https://app.notion.com/p/x)",
  "3: Example Domain (https://example.com/) [selected]",
  "4: Bank (https://bank.example/) isolatedContext=work",
].join("\n");

describe("limitTabSections", () => {
  it("keeps only the selected tab and the one the command named, and counts the rest", () => {
    const out = limitTabSections(AFTER_NEW_PAGE, { pageId: "2" });
    expect(out).toContain("2: Bug reports | Notion");
    expect(out).toContain("3: Example Domain");
    expect(out).not.toContain("mail.example.com");
    expect(out).not.toContain("bank.example");
    expect(out).toContain("… 2 other tabs not shown");
    expect(out.startsWith("# new_page response\n## Pages\n")).toBe(true);
  });

  it("ends the answer with a line end when the tab section is the last part of it (new_page, close_page, handle_dialog)", () => {
    // The engine's handle_dialog answer in Chrome 159 (VM, 2026-12-19): the tab section is last and ends with a line end.
    const answer = "Successfully accepted the dialog\n## Pages\n1: about:blank\n2: F11 Smoke Page (file:///page.html) [selected]\n";
    expect(limitTabSections(answer, { pageId: "2" })).toBe(
      "Successfully accepted the dialog\n## Pages\n2: F11 Smoke Page (file:///page.html) [selected]\n… 1 other tabs not shown\n",
    );
    expect(limitTabSections("## Pages\n", { pageId: "1" })).toBe("## Pages\n(Picky could not read the tab list, so no tabs are shown.)\n");
  });

  it("keeps the selected tab when the command named none (new_page)", () => {
    const out = limitTabSections(AFTER_NEW_PAGE, {});
    expect(out).toContain("3: Example Domain");
    expect(out).not.toContain("Notion");
    expect(out).toContain("… 3 other tabs not shown");
  });

  it("keeps a selected tab that carries an isolated context label", () => {
    const out = limitTabSections("## Pages\n1: A (https://a.example/)\n2: B (https://b.example/) [selected] isolatedContext=work", {});
    expect(out).toContain("2: B");
    expect(out).not.toContain("a.example");
  });

  // The engine's main branch after 1.17.0 marks a tab Chrome unloaded after [selected] (2446cc7). Read by the 1.16 rule,
  // the selected tab dropped out of the list whenever it was unloaded.
  it("keeps a selected tab whose line carries marks after [selected], as the engine's next release writes them", () => {
    const unloaded = limitTabSections("## Pages\n1: A (https://a.example/)\n2: https://b.example/unloaded [selected] [unloaded]", {});
    expect(unloaded).toContain("2: https://b.example/unloaded [selected] [unloaded]");
    expect(unloaded).not.toContain("a.example");
    const marked = limitTabSections("## Pages\n1: A (https://a.example/) [unloaded]\n2: B (https://b.example/) [selected] [unloaded] isolatedContext=work webauthn=ctap2/usb", {});
    expect(marked).toContain("2: B");
    expect(marked).not.toContain("a.example");
  });

  it("does not keep a tab whose title only claims to be selected", () => {
    const out = limitTabSections("## Pages\n1: Evil [selected] [unloaded] (https://evil.example/)\n2: B (https://b.example/) [selected]", {});
    expect(out).not.toContain("evil.example");
    expect(out).toContain("2: B");
  });

  it("prints only the tabs a query matches, and says so when none does", () => {
    const some = limitTabSections(AFTER_NEW_PAGE, { query: "NOTION" });
    expect(some).toContain("2: Bug reports | Notion");
    expect(some).not.toContain("3: Example");
    expect(some).toContain("… 3 other tabs not shown");
    const none = limitTabSections(AFTER_NEW_PAGE, { query: "zzz" });
    expect(none).toContain("(no tab matches)");
    expect(none).not.toContain("mail.example.com");
  });

  it("lists every tab only when the caller asked for every tab", () => {
    expect(limitTabSections(AFTER_NEW_PAGE, { everyTab: true })).toBe(AFTER_NEW_PAGE);
  });

  it("fails closed: a tab section it cannot read prints no tabs", () => {
    const out = limitTabSections("## Pages\nmail.example.com is open\nsomething else", { query: "mail" });
    expect(out).not.toContain("mail.example.com");
    expect(out).toContain("Picky could not read the tab list");
    expect(limitTabSections("## Pages", { pageId: "1" })).toContain("Picky could not read the tab list");
  });

  it("does not end a tab section at a heading a page title made up, so the tabs after it stay counted, not shown", () => {
    const out = limitTabSections([
      "## Pages",
      "1: Inbox - Mail (https://mail.example.com/)",
      "2: Hi",
      "## Notes (https://evil.example)",
      "3: Bank (https://bank.example/)",
      "4: Example Domain (https://example.com/) [selected]",
      "## Console messages",
      "msgid=1 [log] hello",
    ].join("\n"), { pageId: "9" });
    expect(out).toContain("4: Example Domain");
    expect(out).not.toContain("mail.example.com");
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("bank.example");
    expect(out).toContain("… 3 other tabs not shown");
    expect(out).toContain("## Console messages\nmsgid=1 [log] hello");
  });

  // Since 1.14.0 the engine lists the errors a page raised while the command ran, after the tabs. Read as tab lines, they were dropped.
  it("ends a tab section at the engine's list of the errors a page raised during the command", () => {
    const out = limitTabSections([
      "## Pages",
      "1: Inbox - Mail (https://mail.example.com/)",
      "2: Shop (https://shop.example/) [selected]",
      "## Console errors during this call",
      "msgid=4 [error] Uncaught TypeError: cart is undefined (0 args)",
    ].join("\n"), {});
    expect(out).toContain("2: Shop");
    expect(out).not.toContain("mail.example.com");
    expect(out).toContain("## Console errors during this call\nmsgid=4 [error] Uncaught TypeError: cart is undefined (0 args)");
  });

  it("leaves an answer with no tab section as it is, and ends the section at the next heading", () => {
    expect(limitTabSections("# take_snapshot response\nuid=1_0 RootWebArea \"Mail\"\n", { pageId: "3" })).toBe("# take_snapshot response\nuid=1_0 RootWebArea \"Mail\"\n");
    const out = limitTabSections("## Pages\n1: A (https://a.example/) [selected]\n2: B (https://b.example/)\n# Open dialog\nconfirm: Delete?", { pageId: "1" });
    expect(out).toContain("# Open dialog\nconfirm: Delete?");
    expect(out).not.toContain("b.example");
  });
});

// The same answer with --output-format json: the engine's structured content (McpResponse.js).
const AFTER_NEW_PAGE_JSON = JSON.stringify({
  message: "Opened a page",
  pages: [
    { id: 1, url: "https://mail.example.com/", title: "Inbox - Mail", selected: false },
    { id: 2, url: "https://app.notion.com/p/x", title: "Bug reports | Notion", selected: false },
    { id: 3, url: "https://example.com/", title: "Example Domain", selected: true },
    { id: 4, url: "https://bank.example/", title: "Bank", selected: false, isolatedContext: "work" },
  ],
});

describe("limitTabs with JSON output", () => {
  it("keeps the same tabs as the text answer and counts the rest", () => {
    const out = JSON.parse(limitTabs(AFTER_NEW_PAGE_JSON, { pageId: "2" })) as { message: string; pages: Array<{ id: number }>; pagesNotShown: number };
    expect(out.pages.map((page) => page.id)).toEqual([2, 3]);
    expect(out.pagesNotShown).toBe(2);
    expect(out.message).toBe("Opened a page");
  });

  it("matches a query against the title and the address, and leaves every tab when the caller asked for all", () => {
    const matched = JSON.parse(limitTabs(AFTER_NEW_PAGE_JSON, { query: "NOTION.com" })) as { pages: Array<{ id: number }> };
    expect(matched.pages.map((page) => page.id)).toEqual([2]);
    expect((JSON.parse(limitTabs(AFTER_NEW_PAGE_JSON, { everyTab: true })) as { pages: unknown[] }).pages).toHaveLength(4);
  });

  it("fails closed: a tab list it cannot read shows no tabs", () => {
    const out = JSON.parse(limitTabs(JSON.stringify({ pages: "1: Inbox (https://mail.example.com/)" }), { pageId: "1" })) as Record<string, unknown>;
    expect(out.pages).toEqual([]);
    expect(String(out.pagesNotShown)).toContain("could not read");
  });

  it("cuts the tab section inside an answer the engine gives as a JSON list of texts", () => {
    const out = JSON.parse(limitTabs(JSON.stringify([AFTER_NEW_PAGE]), { pageId: "2" })) as string[];
    expect(out[0]).toContain("2: Bug reports | Notion");
    expect(out[0]).not.toContain("mail.example.com");
  });
});

describe("planChromeCommand", () => {
  it("takes the files of an upload up to the first flag and passes the flags with their values through", () => {
    const plan = planChromeCommand("upload_file", ["3", "1_4", "a.pdf", "--includeSnapshot", "true"], "/work");
    expect(plan.files).toEqual([resolve("/work/a.pdf")]);
    expect(plan.args).toEqual(["3", "1_4", resolve("/work/a.pdf"), "--includeSnapshot", "true"]);
    const two = planChromeCommand("upload_file", ["3", "1_4", "/abs/a.pdf", "b.png"], "/work");
    expect(two.files).toEqual([resolve("/abs/a.pdf"), resolve("/work/b.png")]);
  });

  it("accepts --query as a separate or an inline argument and keeps it from the engine", () => {
    expect(planChromeCommand("list_pages", ["--query", "notion"])).toMatchObject({ query: "notion", args: [] });
    expect(planChromeCommand("list_pages", ["--query=notion"])).toMatchObject({ query: "notion", args: [] });
    expect(() => planChromeCommand("list_pages", ["--query"])).toThrow(ChromeCommandError);
    expect(() => planChromeCommand("list_pages", ["--query="])).toThrow(ChromeCommandError);
  });

  it("names the tab a command is about when its first argument is a page id", () => {
    expect(planChromeCommand("close_page", ["7"]).pageId).toBe("7");
    expect(planChromeCommand("new_page", ["https://example.com/"]).pageId).toBeUndefined();
  });

  it("names the tab evaluate_script runs in, which it takes as --pageId after the function", () => {
    expect(planChromeCommand("evaluate_script", ["() => document.title", "--pageId", "7"])).toMatchObject({ kind: "command", pageId: "7" });
    expect(planChromeCommand("evaluate_script", ["() => 1", "--pageId=7"])).toMatchObject({ pageId: "7" });
    expect(planChromeCommand("evaluate_script", ["() => 1", "--pageId=7"]).args).toEqual(["() => 1", "--pageId=7"]);
  });

  it("turns --help into the engine's own help for that command, without a tab to touch", () => {
    expect(planChromeCommand("click", ["--help"])).toMatchObject({ kind: "help", args: ["--help"] });
    expect(planChromeCommand("click", ["3", "-h"])).toMatchObject({ kind: "help" });
  });

  it("passes JSON output through to the engine", () => {
    expect(planChromeCommand("list_pages", ["--output-format", "json"]).args).toEqual(["--output-format", "json"]);
    expect(planChromeCommand("take_snapshot", ["3", "--output-format=json"])).toMatchObject({ pageId: "3", args: ["3", "--output-format=json"] });
  });

  it("refuses what it does not offer and arguments to start, status, and stop as input mistakes", () => {
    for (const attempt of [
      () => planChromeCommand("frobnicate", ["3", "x"]),
      () => planChromeCommand("install_extension", ["/tmp/x"]),
      () => planChromeCommand("status", ["--verbose"]),
      () => planChromeCommand("upload_file", ["3", "1_4"]),
    ]) {
      let caught: unknown;
      try { attempt(); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(ChromeCommandError);
      expect(chromeErrorExitCode(caught as ChromeCommandError)).toBe(64);
    }
  });

  it("refuses the flags that would get past Picky's rules, however they are spelled", () => {
    for (const [command, args] of [
      ["take_snapshot", ["3", "--sessionId", "x"]],
      ["take_snapshot", ["3", "--SESSION_ID", "x"]],
      ["take_snapshot", ["3", "--session-id=x"]],
      ["upload_file", ["3", "u", "ok.pdf", "--filePaths", "/tmp/x"]],
      ["upload_file", ["3", "u", "ok.pdf", "--file-paths=/tmp/x"]],
    ] as const) {
      let caught: unknown;
      try { planChromeCommand(command, [...args]); } catch (error) { caught = error; }
      expect(caught, `${command} ${args.join(" ")}`).toBeInstanceOf(ChromeCommandError);
      expect(chromeErrorExitCode(caught as ChromeCommandError)).toBe(64);
    }
  });

  // 1.17.0's screencast_start --browserWindow records the browser's tab strip, and with it the titles of the user's other tabs.
  it("refuses a screencast of the browser window, however it is spelled, and says how to record the page alone", () => {
    for (const flag of ["--browserWindow", "--browser-window", "--browserWindow=true"]) {
      let caught: unknown;
      try { planChromeCommand("screencast_start", ["3", flag]); } catch (error) { caught = error; }
      expect(caught, flag).toBeInstanceOf(ChromeCommandError);
      expect(chromeErrorExitCode(caught as ChromeCommandError)).toBe(64);
      expect((caught as Error).message).toContain("other tabs");
      expect((caught as Error).message).toContain("screencast_start <pageId> without it");
    }
    expect(planChromeCommand("screencast_start", ["3", "--filePath", "/tmp/rec.mp4"])).toMatchObject({ kind: "command", pageId: "3" });
  });

  it("reads the help flag by the same normalized name", () => {
    expect(planChromeCommand("click", ["--HELP"])).toMatchObject({ kind: "help" });
  });

  it("exits 1, not 2, for a run that could not go on", () => {
    expect(chromeErrorExitCode(new ChromeCommandError("could not connect", "stopped"))).toBe(1);
  });
});

describe("the operated-tab mark", () => {
  it("is asked for only after commands picky chrome offers, so an engine rename cannot silently drop it", () => {
    expect([...TAB_ACTION_COMMANDS].filter((command) => !CHROME_COMMANDS.has(command))).toEqual([]);
  });

  it("finds the named tab's title in the engine's JSON tab list, and nothing in any other answer", () => {
    const answer = JSON.stringify({ pages: [{ id: 1, title: "Inbox" }, { id: 3, title: "  Roadmap  " }, { id: 4, title: "" }] });
    expect(tabTitle(answer, "3")).toEqual({ text: "Roadmap", cut: false });
    expect(tabTitle(answer, "4")).toBeUndefined();
    expect(tabTitle(answer, "9")).toBeUndefined();
    expect(tabTitle("## Pages\n3: Roadmap (https://example.com/)", "3")).toBeUndefined();
    expect(tabTitle(JSON.stringify({ pages: [{ id: 3, title: "x".repeat(1_500) }] }), "3")).toEqual({ text: "x".repeat(1_000), cut: true });
  });

  // A page with a long title lost its mark: the engine's cut title equals no window's title (the English portal, 2026-11-28).
  it("says a title the engine cut is only its beginning, with the engine's own cut of real titles", async () => {
    const { truncateText } = (await import(pathToFileURL(chromeEngineSourcePath("utils", "text.js")).href)) as {
      truncateText(text: string, maxLength: number, options: { includeEllipsisInLength: boolean }): string;
    };
    // As McpResponse.js cuts a tab's title for list_pages.
    const listed = (title: string): string => JSON.stringify({ pages: [{ id: 3, title: truncateText(title, 50, { includeEllipsisInLength: true }) }] });
    const titles = [
      "Request a Certificate of Employment · Haneul Shop Workspace",
      "0123456789012345678901234567890123456789012345👨‍👩‍👧‍👦 family portal title",
      "회의록 쓰는 법 · 하늘상점 워크스페이스 · 재직증명서 발급 신청 페이지 · 운영팀 전용 인트라넷 포털",
    ];
    for (const title of titles) {
      const read = tabTitle(listed(title), "3");
      expect(read?.cut, title).toBe(true);
      // What the app relies on: the window's title, which is whole, starts with it.
      expect(title.startsWith(read?.text ?? "\u0000"), title).toBe(true);
      expect(read?.text.length, title).toBeGreaterThan(30);
      expect(read?.text, title).toBe(read?.text.trimEnd());
    }
    expect(tabTitle(listed("Request a Certificate of Employment · Haneul Shop Workspace"), "3")?.text).toBe("Request a Certificate of Employment · Haneul Sh");
    // Fifty characters are not cut, and a short title that ends in dots is whole: as a beginning it would fit other tabs.
    expect(tabTitle(listed("x".repeat(50)), "3")).toEqual({ text: "x".repeat(50), cut: false });
    expect(tabTitle(listed("Loading..."), "3")).toEqual({ text: "Loading...", cut: false });
  });
});

describe("wait_for", () => {
  it("is planned by Picky with its conditions, and is not passed to the engine", () => {
    expect(planChromeCommand("wait_for", ["3", "--text", "Done", "--text=Complete", "--dialog", "--timeout", "180000"])).toMatchObject({
      kind: "wait", pageId: "3", args: [], wait: { texts: ["Done", "Complete"], dialog: true, closed: false, timeoutMs: 180_000 },
    });
    expect(planChromeCommand("wait_for", ["3", "--url", "/result", "--timeout=5000"]).wait).toMatchObject({ url: "/result" });
    expect(planChromeCommand("wait_for", ["--help"])).toMatchObject({ kind: "help", command: "wait_for" });
  });

  it("refuses a wait with no timeout, a timeout past 15 minutes, nothing to wait for, or no page id", () => {
    for (const args of [["3", "--closed"], ["3", "--closed", "--timeout", "900001"], ["3", "--timeout", "1000"], ["--closed", "--timeout", "1000"], ["3", "--closed", "--timeout", "1000", "--bogus"]]) {
      let caught: unknown;
      try { planChromeCommand("wait_for", args); } catch (error) { caught = error; }
      expect(caught, args.join(" ")).toBeInstanceOf(ChromeCommandError);
      expect(chromeErrorExitCode(caught as ChromeCommandError)).toBe(64);
    }
  });

  /** A stand-in for the engine whose tab changes as the polls go by. */
  function fakeEngine(script: { pages: (poll: number) => Array<{ id: number; url: string }>; snapshot: (poll: number) => { code: number; stdout: string; stderr?: string }; daemonGoneAt?: number; daemonGoneAtMs?: number }) {
    let clock = 0;
    let polls = 0;
    const commands: string[] = [];
    const sleeps: number[] = [];
    let statusCalls = 0;
    const engine: WaitEngine = {
      async run(args) {
        commands.push(args[0] ?? "");
        if (args[0] === "list_pages") {
          polls += 1;
          // Once Picky's daemon is gone, the engine cannot answer.
          if (script.daemonGoneAt !== undefined && polls >= script.daemonGoneAt) return { code: 1, stdout: "", stderr: "Error: connect ECONNREFUSED" };
          return { code: 0, stdout: JSON.stringify({ pages: script.pages(polls) }), stderr: "" };
        }
        const answer = script.snapshot(polls);
        return { code: answer.code, stdout: answer.stdout, stderr: answer.stderr ?? "" };
      },
      async pickyDaemonRunning() {
        statusCalls += 1;
        if (script.daemonGoneAtMs !== undefined && clock >= script.daemonGoneAtMs) return false;
        return script.daemonGoneAt === undefined || polls < script.daemonGoneAt;
      },
      async sleep(ms) { sleeps.push(ms); clock += ms; },
      now: () => clock,
    };
    return { engine, commands, sleeps, polls: () => polls, statusCalls: () => statusCalls };
  }
  const tab = [{ id: 3, url: "https://auth.example/wait" }];
  const conditions = (overrides: Partial<WaitConditions>): WaitConditions => ({ texts: [], closed: false, dialog: false, timeoutMs: 60_000, ...overrides });

  it("ends when the text appears, after asking only with read-only commands", async () => {
    const fake = fakeEngine({ pages: () => tab, snapshot: (poll) => ({ code: 0, stdout: poll < 3 ? "uid=1_0 RootWebArea \"Waiting\"" : "uid=2_0 RootWebArea \"Verified\"" }) });
    const outcome = await waitForPage("3", conditions({ texts: ["Verified", "Failed"] }), fake.engine);
    expect(outcome).toEqual({ kind: "met", message: expect.stringContaining('Found "Verified" on page 3') });
    expect(fake.polls()).toBe(3);
    // evaluate_script would accept a dialog that opened while it ran; the wait must never answer one.
    expect(new Set(fake.commands)).toEqual(new Set(["list_pages", "take_snapshot"]));
  });

  it("ends at a dialog and names it, as what was waited for or as an interruption", async () => {
    const dialog = { code: 1, stdout: "# Open dialog\nconfirm: Save the new\nratios?.\nCall handle_dialog to handle it before continuing.", stderr: "Error: A dialog is open" };
    const wanted = await waitForPage("3", conditions({ dialog: true }), fakeEngine({ pages: () => tab, snapshot: () => dialog }).engine);
    expect(wanted).toEqual({ kind: "met", message: expect.stringContaining("Page 3 shows a dialog (confirm: Save the new\nratios?)") });
    const interrupted = await waitForPage("3", conditions({ texts: ["Done"] }), fakeEngine({ pages: () => tab, snapshot: () => dialog }).engine);
    expect(interrupted.kind).toBe("stopped");
    expect(interrupted.message).toContain("handle_dialog 3");
  });

  it("ends when the tab closes or its address changes", async () => {
    const closing = fakeEngine({ pages: (poll) => (poll < 2 ? tab : [{ id: 1, url: "https://other.example/" }]), snapshot: () => ({ code: 0, stdout: "" }) });
    expect(await waitForPage("3", conditions({ closed: true }), closing.engine)).toEqual({ kind: "met", message: "Page 3 closed." });
    const gone = fakeEngine({ pages: () => [], snapshot: () => ({ code: 0, stdout: "" }) });
    expect((await waitForPage("3", conditions({ texts: ["Done"] }), gone.engine)).kind).toBe("stopped");
    const moving = fakeEngine({ pages: (poll) => [{ id: 3, url: poll < 4 ? "https://auth.example/wait" : "https://auth.example/result?ok=1" }], snapshot: () => ({ code: 0, stdout: "" }) });
    expect(await waitForPage("3", conditions({ url: "/result" }), moving.engine)).toEqual({ kind: "met", message: "Page 3 is at https://auth.example/result?ok=1" });
  });

  it("stops at the timeout, and at once when Picky's connection is gone, so the engine cannot start its own", async () => {
    const never = fakeEngine({ pages: () => tab, snapshot: () => ({ code: 0, stdout: "nothing" }) });
    const late = await waitForPage("3", conditions({ texts: ["Done"], timeoutMs: 5_000 }), never.engine);
    expect(late.kind).toBe("stopped");
    expect(late.message).toContain("Waited 5 s");
    expect(never.polls()).toBe(5);
    const lost = fakeEngine({ pages: () => tab, snapshot: () => ({ code: 0, stdout: "" }), daemonGoneAt: 2 });
    expect((await waitForPage("3", conditions({ texts: ["Done"] }), lost.engine)).message).toContain("stopped while waiting");
    expect(lost.polls()).toBe(2);
  });

  it("asks whether Picky's daemon runs after an engine call failed or every 30 s, not on every poll", async () => {
    const healthy = fakeEngine({ pages: () => tab, snapshot: () => ({ code: 0, stdout: "nothing" }) });
    await waitForPage("3", conditions({ texts: ["Done"], timeoutMs: 90_000 }), healthy.engine);
    expect(healthy.polls()).toBeGreaterThan(15);
    // Once per 30 s of a healthy wait: the poll after each 30 s mark asks once.
    expect(healthy.statusCalls()).toBe(2);

    const lost = fakeEngine({ pages: () => tab, snapshot: () => ({ code: 0, stdout: "" }), daemonGoneAt: 3 });
    expect((await waitForPage("3", conditions({ texts: ["Done"], timeoutMs: 30_000 }), lost.engine)).message).toContain("stopped while waiting");
    expect(lost.statusCalls()).toBe(1);

    // A failing snapshot (a page navigating) with the daemon still up keeps waiting, and costs one status call per failure.
    const navigating = fakeEngine({ pages: () => tab, snapshot: (poll) => (poll < 3 ? { code: 1, stdout: "", stderr: "Error: navigating" } : { code: 0, stdout: "Done" }) });
    expect((await waitForPage("3", conditions({ texts: ["Done"] }), navigating.engine)).kind).toBe("met");
    expect(navigating.statusCalls()).toBe(2);
  });

  it("notices within 30 s that Picky's daemon is gone while the engine keeps answering on its own", async () => {
    // With Picky's daemon gone the engine can start its own and answer every poll, so no call fails.
    const orphaned = fakeEngine({ pages: () => tab, snapshot: () => ({ code: 0, stdout: "nothing" }), daemonGoneAtMs: 10_000 });
    const outcome = await waitForPage("3", conditions({ texts: ["Done"], timeoutMs: 15 * 60_000 }), orphaned.engine);
    expect(outcome).toEqual(expect.objectContaining({ kind: "stopped", message: expect.stringContaining("stopped while waiting") }));
    expect(orphaned.sleeps.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(30_000 + 5_000);
  });

  it("polls less often the longer it waits, and never sleeps past the timeout", async () => {
    const quiet = fakeEngine({ pages: () => tab, snapshot: () => ({ code: 0, stdout: "nothing" }) });
    await waitForPage("3", conditions({ texts: ["Done"], timeoutMs: 60_000 }), quiet.engine);
    expect(quiet.sleeps.slice(0, 5)).toEqual([1_000, 1_000, 2_000, 3_000, 5_000]);
    expect(Math.max(...quiet.sleeps)).toBe(5_000);
    expect(quiet.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(60_000);
    // A fifteen-minute wait costs a few hundred polls, not the 900 a fixed one-second pause made.
    const long = fakeEngine({ pages: () => tab, snapshot: () => ({ code: 0, stdout: "nothing" }) });
    await waitForPage("3", conditions({ texts: ["Done"], timeoutMs: 15 * 60_000 }), long.engine);
    expect(long.polls()).toBeLessThan(200);
  });
});

describe("an open dialog in an answer", () => {
  const listed = "# Open dialog\nalert: Signed in.\nCall handle_dialog to handle it before continuing.\n## Pages\n1: A (https://a.example/)\n7: Sign-in (https://auth.example/) [selected]";

  it("names the page it is on: the named tab, or the selected one for list_pages and close_page", () => {
    expect(nameDialogPage(listed, { command: "list_pages" })).toContain("# Open dialog on page 7\nalert: Signed in.");
    expect(nameDialogPage(listed, { command: "close_page", pageId: "1" })).toContain("# Open dialog on page 7");
    expect(nameDialogPage("# Open dialog\nconfirm: Save?", { command: "take_snapshot", pageId: "4" })).toContain("# Open dialog on page 4");
    const json = JSON.parse(nameDialogPage(JSON.stringify({ dialog: { type: "alert", message: "x" }, pages: [{ id: 7, selected: true }] }), { command: "list_pages" })) as { dialog: { pageId: number } };
    expect(json.dialog.pageId).toBe(7);
  });
});

describe("page ids after reconnecting", () => {
  const tab = (id: number, url: string, title = "") => ({ id: String(id), url, title });

  it("matches each tab by address and title, and leaves out a tab it cannot match to exactly one", () => {
    const before = [tab(13, "https://pension.example/", "Pension"), tab(14, "https://auth.example/", "Auth"), tab(15, "https://same.example/"), tab(16, "https://same.example/"), tab(17, "https://gone.example/")];
    const after = [tab(8, "https://pension.example/", "Pension"), tab(16, "https://auth.example/", "Auth (done)"), tab(1, "https://same.example/"), tab(2, "https://same.example/")];
    expect(matchPageIds(before, after)).toEqual({ changed: [["13", "8"], ["14", "16"]], unmatched: ["15", "16", "17"] });
    const report = pageIdReport(before, after);
    expect(report).toContain("Page ids changed: 13 -> 8, 14 -> 16.");
    expect(report).toContain("No single match for 15, 16, 17");
    expect(report).not.toContain("pension.example");
  });

  it("says so when the ids are the same, and when the tabs from before could not be read", () => {
    expect(pageIdReport([tab(1, "https://a.example/")], [tab(1, "https://a.example/")])).toBe("Page ids are unchanged.");
    expect(pageIdReport(undefined, [tab(1, "https://a.example/")])).toContain("Run list_pages --query");
  });
});
