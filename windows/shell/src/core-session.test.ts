/** The shell's end of the pipe, against a stand-in for client-core that is a real process and against client-core's own end. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it } from "vitest";
import { isPidAlive } from "@src/platform/process-control";
import { StdioShell } from "../../../web/client-core/src/shell/stdio";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import type { ToShell } from "../../../web/client-core/src/shell/stdio";
import { CoreSession, type CoreSessionOptions } from "./core-session";
import { answerCall } from "./shell-port";

const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function until(what: string, test: () => boolean): Promise<void> {
  for (const end = Date.now() + 15_000; !test();) {
    if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Says ready with its pid as the port, answers `issueLink`, crashes when told `retryHost`, beeps when told `dockShown`, and ends as `ending` says. */
const program = (ending: string): string => `
  const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
  const url = "http://127.0.0.1:" + process.pid;
  say({ type: "ready", protocol: 1, url, link: url + "/first" });
  process.stderr.write("its log\\n");
  let buffer = "", links = 0;
  process.stdin.on("data", (chunk) => {
    const lines = (buffer + chunk).split("\\n");
    buffer = lines.pop();
    for (const line of lines) {
      const message = JSON.parse(line);
      if (message.type === "issueLink") say({ type: "link", id: message.id, link: url + "/" + (links += 1) });
      if (message.type === "retryHost") process.exit(7);
      if (message.type === "dockShown") say({ type: "beep" });
      if (message.type === "shutdown") { ${ending} }
    }
  });
  setInterval(() => {}, 1000);`;

function start(ending = "process.exit(0)", options: Partial<CoreSessionOptions> = {}) {
  const folder = mkdtempSync(join(tmpdir(), "picky-shell-"));
  const script = join(folder, "core.mjs");
  writeFileSync(script, program(ending));
  const ready: string[] = [];
  const log: string[] = [];
  let lost = 0;
  const session = new CoreSession({
    command: { node: process.execPath, arguments: [script], environment: process.env, folder },
    onReady: ({ link }) => ready.push(link), onLost: () => { lost += 1; }, onCall: () => {}, onBeep: () => {}, onUnacknowledged: () => {}, onLog: (line) => log.push(line), log: (event) => log.push(event),
    timing: { backoffMs: () => 20, stopGraceMs: 300 },
    ...options,
  });
  cleanups.push(async () => {
    await session.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  session.start();
  return { session, ready, log, lost: () => lost };
}

it("starts client-core again when it dies, and a window that waited gets a link of the new one", async () => {
  const { session, ready, log, lost } = start();
  // Asked before it is there.
  const early = session.issueLink();
  expect((await early).link).toBe(`${(await early).origin}/1`);
  await until("its log arrived", () => log.includes("its log"));
  const first = session.pid!;
  session.send({ type: "retryHost" });
  await until("it was lost", () => lost() === 1);
  const waiting = session.issueLink();
  const next = await waiting;
  expect(session.pid).not.toBe(first);
  expect(next).toEqual({ origin: `http://127.0.0.1:${session.pid}`, link: `http://127.0.0.1:${session.pid}/1` });
  expect(ready).toHaveLength(2);
});

it.each([["ends when it is asked", "process.exit(0)"], ["is ended when it does not", ""]])("client-core %s, and is not started again", async (_name, ending) => {
  const { session, lost } = start(ending);
  await session.issueLink();
  const pid = session.pid!;
  await session.stop();
  expect(isPidAlive(pid)).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect([session.pid, lost()]).toEqual([undefined, 0]);
});

it("the system's warning sound plays once for each time client-core asks for it", async () => {
  let beeps = 0;
  const { session } = start(undefined, { onBeep: () => { beeps += 1; } });
  await session.issueLink();
  expect(beeps).toBe(0);
  for (const isShown of [true, false]) session.send({ type: "dockShown", isShown });
  // Its answer comes after both.
  await session.issueLink();
  expect(beeps).toBe(2);
});

it("every question of client-core's end is answered, with a refusal where the shell refuses", async () => {
  const [toCore, toShell] = [new PassThrough(), new PassThrough()];
  const asked: unknown[] = [];
  const port: ShellPort = {
    openWindow: async (window) => { asked.push(window); if (window.kind !== "hub") throw new Error("no such window"); },
    showNotice: (notice) => { asked.push(notice); }, withdrawNotice: (id) => { asked.push(id); },
    openUrl: async (url) => { asked.push(url); }, openFile: async (path) => { asked.push(path); }, revealFile: async (path) => { asked.push(path); },
    chooseFolder: async ({ startIn }) => startIn ?? null, chooseFile: async ({ extensions }) => extensions.join(), chooseFiles: async ({ extensions, use }) => [...extensions, use],
    readClipboardText: async () => "한글\n둘째 줄", writeClipboardText: async (text) => { asked.push(text); }, playSound: (sound) => { asked.push(sound); },
    permissions: async () => [{ id: "microphone", isGranted: false }], requestPermission: async (id) => { asked.push(id); },
  };
  toShell.setEncoding("utf8").on("data", (lines: string) => {
    for (const line of lines.trim().split("\n")) {
      const message = JSON.parse(line) as ToShell;
      if (message.type === "call") void answerCall(port, message, (answer) => toCore.write(`${JSON.stringify(answer)}\n`));
    }
  });
  const core = new StdioShell(toCore, toShell, { onMessage: () => {}, onEnd: () => {}, onUnreadable: (reason) => { throw new Error(reason); } });
  core.listen();
  await core.openWindow({ kind: "hub", page: "vault" });
  await expect(core.openWindow({ kind: "review", sessionId: "s" })).rejects.toThrow("no such window");
  await core.openUrl("https://example.com");
  await core.openFile("C:\\a.pdf");
  await core.revealFile("C:\\b.pdf");
  await core.writeClipboardText("copied");
  expect(await core.chooseFolder({})).toBeNull();
  expect(await core.chooseFolder({ startIn: "C:\\x" })).toBe("C:\\x");
  expect(await core.chooseFile({ extensions: ["csv", "json"] })).toBe("csv,json");
  expect(await core.chooseFiles({ extensions: ["m4a", "txt"], use: "meetingImport" })).toEqual(["m4a", "txt", "meetingImport"]);
  expect(await core.readClipboardText()).toBe("한글\n둘째 줄");
  core.showNotice({ id: "n", title: "t", body: "b", about: { kind: "session", sessionId: "s" } });
  core.withdrawNotice("n");
  core.playSound("alarm");
  await until("the notices arrived", () => asked.length === 9);
  expect(asked).toEqual([{ kind: "hub", page: "vault" }, { kind: "review", sessionId: "s" }, "https://example.com", "C:\\a.pdf", "C:\\b.pdf", "copied", { id: "n", title: "t", body: "b", about: { kind: "session", sessionId: "s" } }, "n", "alarm"]);
});
