import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { requestChildStop, stoppableSpawnOptions } from "./child-stop.js";

/** A child that needs a moment to finish its work once asked to stop, the way the gateway flushes its files. */
const LISTENER = `
const done = () => setTimeout(() => { console.log("saved"); process.exit(0); }, 50);
if (process.env.PICKY_STOP_ON_STDIN_END === "1") process.stdin.once("end", done).resume();
process.on("SIGTERM", done);
setInterval(() => {}, 1000);
console.log("ready");
`;

function start(platform: NodeJS.Platform): { child: ChildProcess; output: () => string } {
  const { stdin, env } = stoppableSpawnOptions(process.env, true, platform);
  const child = spawn(process.execPath, ["-e", LISTENER], { env, stdio: [stdin, "pipe", "inherit"] });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  return { child, output: () => output };
}

describe("asking a child to stop", () => {
  // The Windows request works on every system, so it is run on every system.
  it.each([...new Set<NodeJS.Platform>([process.platform, "win32"])])("lets the child finish its work first (%s)", async (platform) => {
    const { child, output } = start(platform);
    await once(child.stdout!, "data");
    requestChildStop(child, platform);
    const [code] = await once(child, "close");
    expect(code).toBe(0);
    expect(output()).toContain("saved");
  });

  it("keeps stdin closed and the environment unchanged on macOS and for a child that does not listen", () => {
    const env = { PATH: "/bin" };
    expect(stoppableSpawnOptions(env, true, "darwin")).toEqual({ stdin: "ignore", env });
    expect(stoppableSpawnOptions(env, false, "win32")).toEqual({ stdin: "ignore", env });
  });
});
