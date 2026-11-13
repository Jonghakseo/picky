/**
 * The page side of the Vault's browser routes (`vault-browser.ts`): the engine tool calls it makes (their names and argument shapes are
 * the engine's contract) and what it lets out when one fails. The engine is a fake that answers the way chrome-devtools-mcp 1.12.0 does.
 */
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
    await expect(harness(() => reply("", {})).browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(harness(() => new EngineUnavailableError("Chrome's engine is not reachable (ENOENT).")).browser.pageUrl("3")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(harness(() => reply("boom", undefined, true)).browser.pageUrl("3")).rejects.toMatchObject({ kind: "failed" });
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
    expect(vaultTmpDir("/Users/me/Library/Application Support/Picky")).toBe("/Users/me/Library/Application Support/Picky/Host/vault-tmp");
  });

  it("is made private to the user, and what an earlier run left in it is removed", () => {
    const root = mkdtempSync(path.join(tmpdir(), "vt-"));
    dirs.push(root);
    const dir = vaultTmpDir(root);
    prepareVaultTmp(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    writeFileSync(path.join(dir, "enroll-old.png"), "png");
    prepareVaultTmp(dir);
    expect(existsSync(path.join(dir, "enroll-old.png"))).toBe(false);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});
