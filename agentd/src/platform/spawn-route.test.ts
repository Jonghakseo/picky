import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { launcherImport, writeWindowsNodeLauncher } from "./node-launcher.js";
import { isPidAlive } from "./process-control.js";
import { routeSpawn } from "./spawn-route.js";

let restore: (() => void) | undefined;
afterEach(() => restore?.());

/** Starts a command as a library does: Node's own `spawn`, without a shell. */
async function output(command: string, args: string[]): Promise<string> {
  const child = childProcess.spawn(command, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; });
  await once(child, "close");
  return text;
}

it("lets a library that calls Node's spawn start a Windows launcher, line breaks included, and touches no other call", async () => {
  const root = await mkdtemp(join(tmpdir(), "picky-spawn-route-"));
  try {
    const entry = join(root, "entry.mjs");
    await writeFile(entry, "console.log(JSON.stringify(process.argv.slice(2)));");
    const launcher = await writeWindowsNodeLauncher({ binDir: join(root, "bin"), name: "pi", execPath: process.execPath, body: launcherImport(entry) });
    restore = routeSpawn((command) => command === launcher, "win32");

    expect(JSON.parse(await output(launcher, ["-p", "first\nsecond & more"]))).toEqual(["-p", "first\nsecond & more"]);
    expect((await output(process.execPath, ["-p", "1 + 1"])).trim()).toBe("2");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("starts a launcher with a task longer than a Windows command line, and leaves no file behind", async () => {
  const root = await mkdtemp(join(tmpdir(), "picky-spawn-route-"));
  try {
    const entry = join(root, "entry.mjs");
    await writeFile(entry, 'import { createHash } from "node:crypto"; console.log(process.argv.length, process.argv[2], createHash("sha256").update(process.argv[3]).digest("hex"));');
    const launcher = await writeWindowsNodeLauncher({ binDir: join(root, "bin"), name: "pi", execPath: process.execPath, body: launcherImport(entry) });
    restore = routeSpawn((command) => command === launcher, "win32");
    const files = async () => (await readdir(tmpdir())).filter((file) => /^picky-launcher-.*\.json$/.test(file));
    const before = await files();

    const task = 'say "한글" & C:\\x\n'.repeat(10_000);
    expect((await output(launcher, ["-p", task])).trim()).toBe(`4 -p ${createHash("sha256").update(task).digest("hex")}`);
    expect((await files()).filter((file) => !before.includes(file))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

// Windows ends a process without telling it, so nobody else would stop what the child started.
it.runIf(process.platform === "win32")("ends what a launcher's program started when the library kills it", async () => {
  const root = await mkdtemp(join(tmpdir(), "picky-spawn-route-"));
  try {
    const entry = join(root, "entry.mjs");
    await writeFile(entry, `
import { spawn } from "node:child_process";
const tool = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
console.log(tool.pid);
setInterval(() => {}, 1000);
`);
    const launcher = await writeWindowsNodeLauncher({ binDir: join(root, "bin"), name: "pi", execPath: process.execPath, body: launcherImport(entry) });
    restore = routeSpawn((command) => command === launcher, "win32");
    const child = childProcess.spawn(launcher, [], { stdio: ["ignore", "pipe", "ignore"] });
    const closed = once(child, "close");
    const [line] = await once(child.stdout, "data") as [Buffer];
    const tool = Number(line.toString());
    expect(isPidAlive(tool)).toBe(true);

    expect(child.kill("SIGTERM")).toBe(true);
    await closed;
    await vi.waitFor(() => expect(isPidAlive(tool)).toBe(false), { timeout: 10_000 });
    expect(child.kill("SIGKILL")).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it("replaces nothing on a Mac", () => {
  const before = childProcess.spawn;
  restore = routeSpawn(() => true, "darwin");
  expect(childProcess.spawn).toBe(before);
});
