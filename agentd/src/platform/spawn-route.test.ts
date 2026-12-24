import childProcess from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { launcherImport, writeWindowsNodeLauncher } from "./node-launcher.js";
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

it("replaces nothing on a Mac", () => {
  const before = childProcess.spawn;
  restore = routeSpawn(() => true, "darwin");
  expect(childProcess.spawn).toBe(before);
});
