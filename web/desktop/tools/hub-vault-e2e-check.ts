#!/usr/bin/env tsx
/**
 * The Vault page as it ships, over client-core to the Host's own endpoint, Vault and value holder (client-core's `testing/vault-host.ts`:
 * the secret store is in memory, so this runs on any system), with a shell that answers what a test says.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { FakeShell } from "../../client-core/src/testing/fake-shell";
import { startVaultHost } from "../../client-core/src/testing/vault-host";
import { buildDesktop } from "../build.mjs";
import { ok, runChecks, same, type Page } from "./checks";

const SECRET = "sekret-1f2e3d";
const KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const pageRoot = await mkdtemp(join(tmpdir(), "picky-hub-vault-e2e-"));
const host = await startVaultHost();
const shell = new FakeShell();
const core = new ClientCore({ supportDir: host.supportDir, shell, verifyHost: async () => true, systemLanguages: () => ["en"], presenter: { onUnacknowledged: () => {} } });
const server = new PageServer(core, pageRoot);
const pictures = fileURLToPath(new URL("../../../agentd/src/host/__tests__/otp-qr/", import.meta.url));

const button = (title: string, inside = ".hb-dialog"): string => `[...document.querySelectorAll('${inside} button')].find((node) => (node.ariaLabel ?? node.textContent).trim() === ${JSON.stringify(title)})`;
async function press(page: Page, title: string, inside?: string): Promise<void> {
  await page.until(`"${title}" can be pressed`, `${button(title, inside)} && !${button(title, inside)}.disabled`);
  await page.evaluate(`${button(title, inside)}.click()`);
}
async function type(page: Page, label: string, text: string): Promise<void> {
  await page.until(`the field ${label}`, `document.querySelector('.hb-dialog [aria-label=${JSON.stringify(label)}]')`);
  await page.evaluate(`document.querySelector('.hb-dialog [aria-label=${JSON.stringify(label)}]').focus()`);
  await page.type(text);
}
const row = (label: string): string => `([...document.querySelectorAll('.vt-summary-row')].find((node) => node.firstChild.textContent === ${JSON.stringify(label)})?.children[1].textContent)`;
const says = (text: string): string => `document.querySelector('.hb-dialog')?.textContent.includes(${JSON.stringify(text)})`;

async function openVault(page: Page): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  // This Host has no settings, so the window takes the browser's language.
  await page.send("Emulation.setUserAgentOverride", { userAgent: await page.evaluate("navigator.userAgent"), acceptLanguage: "en-US" });
  await page.size(1020, 760);
  await page.open(server.issueLink()).catch(() => {});
  await page.until("the tab is signed in", "sessionStorage.length > 0 && location.pathname === '/'", 30_000);
  await page.open(`${await page.evaluate("location.origin")}/hub.html`);
  await page.until("the window is there and connected", "document.querySelector('.hb') && !document.querySelector('#hub-connection')", 30_000);
  await page.click("#hub-nav-vault");
  await page.until("the Vault", "document.querySelector('#hub-page-vault .vt-nothing, #hub-page-vault .vt-list')");
}
const openItem = async (page: Page, name: string): Promise<void> => {
  await page.until(`the item ${name}`, `document.querySelector('.vt-row[aria-label=${JSON.stringify(name)}]')`);
  await page.evaluate(`document.querySelector('.vt-row[aria-label=${JSON.stringify(name)}] .vt-row-open').click()`);
  await page.until("its dialog", "document.querySelector('.hb-dialog h2')");
};
const close = async (page: Page): Promise<void> => {
  await page.key("Escape");
  await page.until("the dialog is gone", "!document.querySelector('.hb-dialog')");
};
/** Gives the dialog a picture as a drop does. */
const drop = async (page: Page, bytes: Buffer | string, mime = "image/png"): Promise<void> => page.evaluate(`(() => { const bytes = Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString("base64"))}), (letter) => letter.charCodeAt(0)); const data = new DataTransfer(); data.items.add(new File([bytes], "a.png", { type: ${JSON.stringify(mime)} })); document.querySelector(".hb-drop").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data })); })()`);

try {
  await buildDesktop({ outDir: pageRoot });
  await server.start();
  core.start();
  await runChecks("Vault, end to end", [
    ["an item added on the page is used by an agent, and the use is in its log", async (page) => {
      // parity: P23-293, P23-300, P12-085
      await openVault(page);
      await press(page, "Add", "#hub-page-vault");
      await press(page, "API token");
      await type(page, "Name", "Deploy");
      await type(page, "Token", ` ${SECRET}`);
      host.folder.isBroken = true;
      await press(page, "Add");
      await page.until("the store's refusal, with the dialog as it was", `${says("Couldn't save")} && document.querySelector('.hb-dialog [aria-label=Name]').value === "Deploy"`);
      same(host.vault.snapshot().items, []);
      host.folder.isBroken = false;
      await press(page, "Add");
      await page.until("it is listed", "document.querySelector('.vt-row[aria-label=Deploy]') && !document.querySelector('.hb-dialog')");
      same([...host.folder.kept.values()], [SECRET]);
      const { id } = host.vault.snapshot().items[0]!;
      host.vault.updateItem(id, { approval: "direct", note: "For releases" });
      const used = await host.vault.begin("picky", { externalTurn: false, hasUI: true }, { route: "http", item: "Deploy", method: "GET", url: "https://api.example.com/v1", callId: "c" });
      same([used.status, host.sent], ["done", [`Bearer ${SECRET}`]]);
      same(await page.evaluate("(() => { const row = document.querySelector('.vt-row[aria-label=Deploy]'); return [row.textContent.includes('No set destination'), row.querySelector('[role=combobox]').textContent]; })()"), [true, "Both"]);
      await openItem(page, "Deploy");
      await page.until("the use", "document.querySelector('.vt-log')?.textContent.includes('GET api.example.com/v1')");
      same(await page.evaluate("[document.querySelector('.vt-log strong').textContent, document.querySelector('.vt-log .vt-badge').textContent]"), ["Picky", "Used"]);
      same(await page.evaluate(row("Purpose")), "For releases");
      ok(!(await page.evaluate("document.documentElement.outerHTML") as string).includes(SECRET), "the value is nowhere on the page");
      await close(page);
    }],
    ["a stored value shows only after the system verified the user", async (page) => {
      // parity: P12-095
      await openVault(page);
      await openItem(page, "Deploy");
      await press(page, "Show value");
      await page.until("it says that it could not", says("Couldn't save"));
      ok(!(await page.evaluate("document.documentElement.outerHTML") as string).includes(SECRET), "and shows nothing");
      shell.isVerified = true;
      await press(page, "Show value");
      await page.until("the value", `${row("Token")} === ${JSON.stringify(SECRET)}`);
      await press(page, "Hide value");
      await press(page, "Copy value");
      await page.until("it is copied", says("Copied."));
      same(shell.secret, SECRET);
      await press(page, "Replace");
      await type(page, "New token value", "another");
      await press(page, "Save");
      await page.until("it is replaced", says("Value replaced."));
      same([...host.folder.kept.values()], ["another"]);
      host.folder.kept.clear();
      await close(page);
      await openItem(page, "Deploy");
      await page.until("looking again finds none", says("No value on this"));
      await close(page);
    }],
    ["a file's logins come in turned off, and the file is asked for by the shell", async (page) => {
      // parity: P24-123, P24-124, P24-125
      const file = join(host.supportDir, "logins.csv");
      await writeFile(file, `url,username,password\nhttps://shop.example/,me,${SECRET}-1\nhttps://mail.example/,me,${SECRET}-2\n`);
      shell.file = file;
      await openVault(page);
      await press(page, "Import", "#hub-page-vault");
      await press(page, "Choose file");
      await page.until("the review", says("logins.csv"));
      await page.evaluate("document.querySelector('.hb-dialog [role=checkbox]').click()");
      await press(page, "Import (2)");
      await page.until("the result", says("Imported: 2"));
      same(host.vault.snapshot().items.filter(({ kind }) => kind === "login").map(({ enabled, subject, approval, notifySeconds }) => [enabled, subject, approval, notifySeconds]), [[false, "both", "notify", 5], [false, "both", "notify", 5]]);
      await press(page, "Done");
      ok(!(await page.evaluate("document.documentElement.outerHTML") as string).includes(SECRET), "no password reached the page");
    }],
    ["a one-time code comes from a picture, a paste or a typed key, and each thing that is none says why", async (page) => {
      // parity: P24-135, P24-136, P12-118
      const { id } = host.vault.createItem({ id: "gh", name: "GitHub", kind: "login", enabled: true, target: { hosts: ["github.com"], username: "me" } });
      await openVault(page);
      await openItem(page, "GitHub");
      await press(page, "Add OTP");
      await drop(page, "not a picture");
      await page.until("no picture", says("Couldn't open the image."));
      await drop(page, await page.evaluate("(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 40; canvas.getContext('2d').fillRect(0, 0, 40, 40); return canvas.toDataURL().split(',')[1]; })()").then((text) => Buffer.from(text as string, "base64")));
      await page.until("no QR code", says("Couldn't find a QR code in the image."));
      await drop(page, await readFile(join(pictures, "web-address.png")));
      await page.until("another QR code", says("That's not an OTP setup key or an otpauth link."));
      await press(page, "Paste");
      await page.until("an empty clipboard", says("The clipboard has no image or setup key."));
      await shell.writeClipboardText(KEY);
      await press(page, "Paste");
      await page.until("a key from text", says("Setup key read."));
      await press(page, "Use another key");
      await press(page, "QR image");
      // A capture that is pasted with text beside it: the picture counts.
      await page.evaluate(`(() => { const bytes = Uint8Array.from(atob(${JSON.stringify((await readFile(join(pictures, "setup.png"))).toString("base64"))}), (letter) => letter.charCodeAt(0)); const data = new DataTransfer(); data.items.add(new File([bytes], "a.png", { type: "image/png" })); data.setData("text/plain", ${JSON.stringify(KEY)}); document.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data })); })()`);
      await page.until("the pasted picture", `${says("QR code read.")} && ${row("Issuer")} === "Example Site"`);
      await press(page, "Use another image");
      await drop(page, await readFile(join(pictures, "setup.png")));
      await page.until("whose key it is", `${says("QR code read.")} && ${row("Issuer")} === "Example Site" && ${row("Account")} === "me@example.com"`);
      same(await page.evaluate(row("Type")), "Time-based \u00b7 6 digits \u00b7 every 30 s");
      same([host.folder.kept.has("gh.otp"), await page.evaluate(row("Current code"))], [false, undefined]);
      await press(page, "Add");
      await page.until("back at the item", `${button("Remove OTP")} && !${says("Example Site")}`);
      ok(host.folder.kept.has(`${id}.otp`), "the Host keeps the key");
      await press(page, "Remove OTP");
      await page.evaluate("document.querySelector('.vt-question .hb-button-danger').click()");
      await page.until("it says so", says("OTP removed."));
      await close(page);
    }],
    ["the setup is handed to the main agent, and its conversation opens", async (page) => {
      // parity: P24-140
      await openVault(page);
      await openItem(page, "GitHub");
      await press(page, "Add OTP");
      await press(page, "Hand to the main agent");
      await press(page, "Open conversation");
      await page.until("the conversation", "document.querySelector('#hub-page-conversation:not([data-hidden])')");
      const { context } = host.received.find(({ type: name }) => name === "routeTask") as unknown as { context: { displayTranscript: string } };
      same(context.displayTranscript, "Hand over OTP setup for \u201cGitHub\u201d");
    }],
  ]);
} finally {
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(pageRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
