/**
 * The process a shell starts (`main.ts`), as a real one, with a real Host in mock runtime as its child: its words on stdio, a Host that
 * crashes, another Host on the folder, and an end that leaves nothing behind.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import WebSocket from "ws";
import { connectionInfoPath } from "@src/connection-info-store";
import { devHostEnvironment, freePort } from "@src/gateway/dev/host-process";
import { RegistryStore, registryEntries, registryPath } from "@src/host/registry";
import { hostOfFolder } from "@src/host/lifetime";
import { forceKill, isPidAlive, requestTermination } from "@src/platform/process-control";
import { findHostProgram, nodeHostStarter } from "./launcher/host-program";
import type { ToShell } from "./shell/stdio";
import { until } from "./testing/fake-host";

const WAIT = 90_000;
const AGENTD = fileURLToPath(new URL("../../../agentd/", import.meta.url));
const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const daemonPids = (supportDir: string): number[] => {
  const recorded = new RegistryStore(registryPath(supportDir)).read();
  return recorded ? registryEntries(recorded).map(({ pid }) => pid) : [];
};

async function folders() {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-product-"));
  const pages = await mkdtemp(join(tmpdir(), "picky-pages-"));
  await writeFile(join(pages, "index.html"), "<!doctype html><title>Picky</title>");
  cleanups.push(async () => {
    for (const pid of daemonPids(supportDir)) if (isPidAlive(pid)) forceKill(pid);
    for (const folder of [supportDir, pages]) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const environment = devHostEnvironment(process.env, { NODE_ENV: "development", PICKY_AGENTD_RUNTIME: "mock", PICKY_AGENTD_PORT: String(await freePort()), PICKY_APP_SUPPORT_DIR: supportDir, PI_CODING_AGENT_DIR: join(supportDir, "pi-agent") });
  return { supportDir, pages, environment };
}

function startMain({ supportDir, pages, environment }: Awaited<ReturnType<typeof folders>>) {
  const child: ChildProcess = spawn(process.execPath, ["--import=tsx", join(PACKAGE, "src", "main.ts"), "--support-dir", supportDir, "--pages", pages, "--agentd", AGENTD, "--product"], { cwd: PACKAGE, env: environment, stdio: ["pipe", "pipe", "pipe"] });
  const lines: ToShell[] = [];
  let [buffer, log] = ["", ""];
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    const parts = (buffer + chunk).split("\n");
    buffer = parts.pop()!;
    // Nothing but the protocol is on stdout: anything else fails here.
    lines.push(...parts.map((line) => JSON.parse(line) as ToShell));
  });
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { log += chunk; });
  let exitCode: number | null | undefined;
  child.once("exit", (code) => { exitCode = code; });
  cleanups.push(() => { if (exitCode === undefined) child.kill("SIGKILL"); });
  const states = () => lines.flatMap((line) => (line.type === "host" ? [line.state] : []));
  return {
    lines,
    states,
    host: () => states().at(-1),
    say: (message: Record<string, unknown>) => child.stdin!.write(`${JSON.stringify(message)}\n`),
    hangUp: () => child.stdin!.end(),
    exitCode: () => exitCode,
    log: () => log,
    find: <T extends ToShell["type"]>(type: T) => lines.find((line) => line.type === type) as Extract<ToShell, { type: T }> | undefined,
  };
}

async function signIn(link: string): Promise<{ cookie: string; key: string }> {
  const response = await fetch(link);
  return { cookie: response.headers.get("set-cookie")!.split(";")[0]!, key: /setItem\("picky-page-key", "([^"]+)"\)/.exec(await response.text())![1]! };
}

/** One page over the loopback server, as a shell's window has it. */
async function openPage(url: string, link: string) {
  const { cookie, key } = await signIn(link);
  const socket = new WebSocket(`${url.replace("http", "ws")}/pages`, { headers: { Cookie: cookie, Origin: url } });
  const received: Array<{ type: string; id?: string; outcome?: { ok: boolean } }> = [];
  socket.on("message", (data) => received.push(JSON.parse(data.toString()) as (typeof received)[number]));
  socket.on("error", () => {});
  await new Promise((resolve) => socket.once("open", resolve));
  cleanups.push(() => socket.terminate());
  const send = (message: unknown) => socket.send(JSON.stringify(message));
  send({ type: "signIn", key });
  let next = 0;
  return async (name: string, args: unknown) => {
    const id = `c${(next += 1)}`;
    send({ type: "command", id, name, args });
    await until(`${name} was answered`, () => received.some((message) => message.type === "result" && message.id === id), WAIT);
    return received.find((message) => message.type === "result" && message.id === id)!.outcome!;
  };
}

// parity: P21-028, P21-029, P21-047, P21-061, P21-064, P21-089
it("serves pages, keeps its Host running through a crash, asks the shell, and leaves nothing behind", async () => {
  const at = await folders();
  const reports = join(at.supportDir, "GeneratedReports");
  await mkdir(reports);
  for (const [name, days] of [["old.md", 31], ["new.md", 1]] as const) {
    await writeFile(join(reports, name), "x");
    await utimes(join(reports, name), new Date(Date.now() - days * 86_400_000), new Date(Date.now() - days * 86_400_000));
  }
  const main = startMain(at);
  await until("it is ready", () => main.find("ready") !== undefined, WAIT);
  // parity: P07-168, P21-011
  await until("the reports of more than 30 days ago are gone", () => !existsSync(join(reports, "old.md")), WAIT);
  expect(await readdir(reports)).toEqual(["new.md"]);
  const { url, link } = main.find("ready")!;
  await until("the Host runs", () => main.host()?.status === "running", WAIT);
  const command = await openPage(url, link);
  main.say({ type: "issueLink", id: "w2", page: "hub.html" });
  await until("another window gets a link", () => main.find("link")?.id === "w2");
  expect(await (await fetch(main.find("link")!.link)).text()).toContain('location.replace("/hub.html")');

  await until("the primary is ready", () => daemonPids(at.supportDir).length > 0, WAIT);
  // parity: P21-008
  expect(existsSync(join(at.supportDir, "Workspace", "AGENTS.md"))).toBe(true);
  const created = async () => (await command("pickle.create", { cwd: at.supportDir })).ok;
  const deadline = Date.now() + WAIT;
  while (!(await created())) if (Date.now() > deadline) throw new Error(main.log());

  const opening = command("shell.openLink", { url: "picky://hub/inbox" });
  await until("the shell is asked", () => main.find("call") !== undefined);
  const call = main.find("call")!;
  expect(call).toMatchObject({ method: "openWindow", args: { kind: "hub", page: "inbox" } });
  main.say({ type: "answer", id: call.id });
  expect(await opening).toMatchObject({ ok: true });

  const first = main.host()!;
  if (first.status !== "running") throw new Error("the Host is not running");
  forceKill(first.pid);
  await until("another Host runs", () => { const host = main.host(); return host?.status === "running" && host.pid !== first.pid; }, WAIT);
  expect(main.states().some((state) => state.status === "restarting" && state.attempt === 1)).toBe(true);
  while (!(await created())) if (Date.now() > deadline + WAIT) throw new Error(main.log());

  const second = main.host()!;
  const pids = [...daemonPids(at.supportDir), ...(second.status === "running" ? [second.pid] : [])];
  expect(pids.length).toBeGreaterThan(2);
  main.say({ type: "shutdown" });
  await until("the process ended", () => main.exitCode() !== undefined, WAIT);
  expect(main.exitCode()).toBe(0);
  expect(main.lines.at(-1)).toEqual({ type: "stopped" });
  await until("no process is left", () => pids.every((pid) => !isPidAlive(pid)), 20_000);
}, 300_000);

// parity: P21-069, P21-071, P21-072
it("leaves another Picky's Host alone until the user has it stopped, and ends with its shell", async () => {
  const at = await folders();
  const other = await nodeHostStarter(findHostProgram(AGENTD)).start({ ...at.environment, PICKY_HOST_LIFETIME: "background" });
  let otherEnded = false;
  other.onOutput(() => {});
  other.onExit(() => { otherEnded = true; });
  cleanups.push(() => { if (!otherEnded) forceKill(other.pid); });
  await until("the other Host can be found", () => daemonPids(at.supportDir).length > 0, WAIT);
  const main = startMain(at);
  await until("it says who is there", () => { const host = main.host(); return host?.status === "failed"; }, WAIT);
  expect(main.host()).toMatchObject({ failure: { cause: "otherHostRunning", holder: { pid: other.pid, lifetime: "background" } } });
  expect(otherEnded).toBe(false);
  main.say({ type: "stopOtherHost" });
  await until("its own Host runs", () => main.host()?.status === "running", WAIT);
  expect(otherEnded).toBe(true);
  const host = main.host()!;
  main.hangUp();
  await until("it ended with the shell", () => main.exitCode() === 0, WAIT);
  await until("so did the Host", () => host.status === "running" && !isPidAlive(host.pid), 20_000);
}, 300_000);

// parity: P21-069, P21-073
it("is refused by the Host itself when the holder left no address", async () => {
  const at = await folders();
  const holder = await nodeHostStarter(findHostProgram(AGENTD)).start({ ...at.environment, PICKY_HOST_LIFETIME: "app", PICKY_AGENTD_TOKEN: "t".repeat(40), PICKY_AGENTD_PARENT_PID: String(process.pid), PICKY_DEFAULT_CWD: at.supportDir, PICKY_MAIN_AGENT_CWD: at.supportDir });
  let [output, ended] = ["", false];
  holder.onOutput((_stream, chunk) => { output += chunk.toString(); });
  holder.onExit(() => { ended = true; });
  cleanups.push(async () => {
    if (ended) return;
    await requestTermination(hostOfFolder(at.supportDir, holder.pid));
    await until("the holder ended", () => ended, 20_000);
  });
  await until("the holder is up", () => /picky-agentd listening/.test(output), WAIT);
  // The Host writes its address once more when its primary is ready. On a slow machine that is long after "listening": a second
  // without the file proved nothing there, the address came back, and client-core found the holder without starting a Host.
  await until("the holder's primary is ready", () => new RegistryStore(registryPath(at.supportDir)).read()?.primary?.ready === true, WAIT);
  for (let absent = 0; absent < 10; absent += 1) {
    if (existsSync(connectionInfoPath(at.supportDir))) absent = 0;
    await rm(connectionInfoPath(at.supportDir), { force: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const main = startMain(at);
  await until("it says who is there", () => main.host()?.status === "failed", WAIT);
  expect(main.host()).toMatchObject({ failure: { cause: "otherHostRunning", holder: { pid: holder.pid } } });
  expect(main.log()).toContain("code=73");
  expect(ended).toBe(false);
}, 300_000);
