/**
 * The page side of the Vault's browser routes (`vault-browser.ts`): the engine tool calls it makes (their names and argument shapes are
 * the engine's contract) and what it lets out when one fails. The engine is a fake that answers the way chrome-devtools-mcp 1.12.0 does.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { expectPrivateToUser } from "../__tests__/private-path.js";
import { EngineUnavailableError, type EngineToolReply } from "../features/chrome/engine-client.js";
import { createEngineVaultBrowser, prepareVaultTmp, vaultTmpDir, VaultBrowserError } from "./vault-browser.js";

const PASSWORD = "hunter2-Pa55!";

function harness(answer: (tool: string, args: Record<string, unknown>) => EngineToolReply | Error, running = true) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const browser = createEngineVaultBrowser({
    running: async () => running,
    invoke: async (tool, args) => {
      calls.push({ tool, args });
      const result = answer(tool, args);
      if (result instanceof Error) throw result;
      return result;
    },
  });
  return { browser, calls };
}
const reply = (text = "", structured?: unknown, isError = false): EngineToolReply => ({ isError, text, structured });

describe("reading a tab's address", () => {
  it("is the url of the page with that id in the engine's list", async () => {
    const { browser, calls } = harness(() => reply("", { pages: [{ id: 1, url: "https://a.example/", selected: false }, { id: 3, url: "https://github.com/login", selected: true }] }));
    await expect(browser.pageUrl("3")).resolves.toBe("https://github.com/login");
    expect(calls).toEqual([{ tool: "list_pages", args: {} }]);
  });

  it("is unavailable when Picky's own daemon is not running, without asking the engine at all", async () => {
    const { browser, calls } = harness(() => reply(), false);
    await expect(browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable" });
    expect(calls).toEqual([]);
  });

  it("is unavailable when the tab is not in the list or the engine is out of reach, and failed when the engine says so", async () => {
    await expect(harness(() => reply("", { pages: [{ id: 1, url: "https://a.example/" }] })).browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(harness(() => reply("", { pages: [] })).browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable", message: "That tab is not open." });
    await expect(harness(() => new EngineUnavailableError("Chrome's engine is not reachable (ENOENT).")).browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(harness(() => reply("boom", undefined, true)).browser.pageUrl("3")).rejects.toMatchObject({ kind: "failed" });
  });
});

describe("reading a tab's address when the engine's answer has no structured list", () => {
  const text = (...tabs: string[]) => reply(["# list_pages response", "## Pages", ...tabs, "## Latest page snapshot", "9: not a tab (https://snapshot.example/)"].join("\n"));

  it("takes it from the `## Pages` section of the text, whatever marks the line ends with", async () => {
    const { browser } = harness(() => text("1: Mail (https://mail.example/)", "3: GitHub (Sign in) (https://github.com/login) [selected] isolatedContext=work", "4: Wiki (https://w.example/Foo_(bar))"));
    await expect(browser.pageUrl("3")).resolves.toBe("https://github.com/login");
    await expect(browser.pageUrl("4")).resolves.toBe("https://w.example/Foo_(bar)");
    await expect(browser.pageUrl("9")).rejects.toMatchObject({ kind: "unavailable" });
  });

  // The engine's main branch after 1.17.0 marks a tab Chrome unloaded (2446cc7), after [selected] when it is the selected one.
  it("takes it from a line with the marks the engine's next release adds", async () => {
    const { browser } = harness(() => text("1: Mail (https://mail.example/) [unloaded]", "3: GitHub (https://github.com/login) [selected] [unloaded] isolatedContext=work"));
    await expect(browser.pageUrl("1")).resolves.toBe("https://mail.example/");
    await expect(browser.pageUrl("3")).resolves.toBe("https://github.com/login");
  });

  // A data: address keeps its spaces, so its end can look like a mark (AI review of #133).
  it("does not take a mark out of the parentheses of an address that has spaces in it", async () => {
    const { browser } = harness(() => text("3: Sign in (data:text/html,(https://bank.example/login) a=b)"));
    await expect(browser.pageUrl("3")).resolves.toBe("data:text/html,(https://bank.example/login) a=b");
  });

  it("says the list could not be read, not that the tab is closed, when the text has none, and does not trust a tab that is claimed twice", async () => {
    await expect(harness(() => reply("nothing here")).browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable", message: "Picky could not read the list of open tabs." });
    const forged = harness(() => text("3: Real (https://github.com/login)", "5: Bad title", "3: forged (https://evil.example/)"));
    await expect(forged.browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable" });
  });
});

describe("acting on the page", () => {
  it("calls the engine's own tools with the page's number, the uid, and the value", async () => {
    const { browser, calls } = harness(() => reply("Successfully filled out the element"));
    await browser.fill("3", "1_6", PASSWORD);
    await browser.click("3", "1_8");
    await browser.pressEnter("3");
    await browser.screenshot("3", "4_2", "/tmp/x/enroll.png");
    await browser.screenshot("3", undefined, "/tmp/x/whole.png");

    expect(calls).toEqual([
      { tool: "fill", args: { pageId: 3, uid: "1_6", value: PASSWORD } },
      { tool: "click", args: { pageId: 3, uid: "1_8" } },
      { tool: "press_key", args: { pageId: 3, key: "Enter" } },
      { tool: "take_screenshot", args: { pageId: 3, filePath: "/tmp/x/enroll.png", format: "png", uid: "4_2" } },
      { tool: "take_screenshot", args: { pageId: 3, filePath: "/tmp/x/whole.png", format: "png" } },
    ]);
  });

  it("brings up the engine's first line when a command fails, with the value taken out, and never the rest of the answer", async () => {
    const body = `Failed to interact with the element with uid 1_6. ${PASSWORD} is not allowed\n\n# Snapshot\nuid=1_6 textbox value="${PASSWORD}"`;
    const { browser } = harness(() => reply(body, undefined, true));
    const error = await browser.fill("3", "1_6", PASSWORD).then(() => undefined, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(VaultBrowserError);
    expect((error as VaultBrowserError).kind).toBe("failed");
    expect((error as Error).message).toBe("Failed to interact with the element with uid 1_6. [redacted] is not allowed");
    expect((error as Error).message).not.toContain("Snapshot");
  });

  it("does not use the engine's sentence for a value of one or two characters, which would be blanked out of it", async () => {
    const { browser } = harness(() => reply("Failed on field 4 of 7 with code 482913", undefined, true));
    const error = (await browser.fill("3", "1_6", "4").then(() => undefined, (caught: unknown) => caught)) as VaultBrowserError;
    expect(error.kind).toBe("failed");
    expect(error.message).not.toMatch(/[0-9]/);
  });

  it("cuts a long first line", async () => {
    const { browser } = harness(() => reply("x".repeat(500), undefined, true));
    const error = (await browser.click("3", "1").then(() => undefined, (caught: unknown) => caught)) as Error;
    expect(error.message.length).toBe(200);
  });

  it("is unavailable when the engine cannot be reached mid-way, and never repeats what it could not send", async () => {
    const { browser } = harness(() => new EngineUnavailableError("Chrome's engine closed the connection without an answer."));
    await expect(browser.fill("3", "1_6", PASSWORD)).rejects.toMatchObject({ kind: "unavailable" });
    const odd = harness(() => new Error(`weird ${PASSWORD}`));
    const error = (await odd.browser.fill("3", "1_6", PASSWORD).then(() => undefined, (caught: unknown) => caught)) as Error;
    expect(error.message).not.toContain(PASSWORD);
  });
});

describe("the folder for an enrollment's picture", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it("is `Host/vault-tmp` in the app support folder", () => {
    const support = path.join(tmpdir(), "Application Support", "Picky");
    expect(vaultTmpDir(support)).toBe(path.join(support, "Host", "vault-tmp"));
  });

  it("is made private to the user, and what an earlier run left in it is removed", () => {
    const root = mkdtempSync(path.join(tmpdir(), "vt-"));
    dirs.push(root);
    const dir = vaultTmpDir(root);
    prepareVaultTmp(dir);
    expectPrivateToUser(dir);
    writeFileSync(path.join(dir, "enroll-old.png"), "png");
    prepareVaultTmp(dir);
    expect(existsSync(path.join(dir, "enroll-old.png"))).toBe(false);
    expectPrivateToUser(dir);
  });
});
