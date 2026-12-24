/** A command a Pickle's shell runs ends with its daemon: a real Host with the real Pi runtime, and a `!` command, which needs no model. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { forceKill } from "../platform/process-control.js";
import { contextPacket, startRealHost, type RealHost } from "./__tests__/real-host.js";
import { isPidAlive } from "./process.js";

let host: RealHost | undefined;
let command: number | undefined;
afterEach(async () => {
  if (command !== undefined && isPidAlive(command)) forceKill(command);
  await host?.stop();
  host = undefined;
});

it("leaves no command behind when the Host is stopped while one runs", async () => {
  host = await startRealHost({ env: { PICKY_AGENTD_RUNTIME: "pi", PI_OFFLINE: "1" } });
  const script = join(host.supportDir, "long.mjs");
  writeFileSync(script, 'console.log(`pid=${process.pid};`);\nsetInterval(() => {}, 1_000);\n');
  const client = await host.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" });
  await client.request({ type: "createEmptyPickleSession", sessionId: "s1", context: contextPacket("c1", host.supportDir) }, 120_000);

  // Started by a shell of its own inside the command, as a build's or a dev server's processes are. Not on Windows yet: a program Git Bash
  // starts through another of its own processes has no living parent there, and Pi's `taskkill /T` does not find it.
  const program = `node "${script.replaceAll("\\", "/")}"`;
  client.fire({ type: "followUp", sessionId: "s1", text: process.platform === "win32" ? `!${program}` : `!bash -c '${program}; true'` });
  await client.waitFor((frame) => /pid=\d+;/.test(JSON.stringify(frame)), 0, 60_000);
  command = Number(/pid=(\d+);/.exec(client.frames.map((frame) => JSON.stringify(frame)).join("\n"))?.[1]);
  expect(isPidAlive(command)).toBe(true);

  await host.terminate();
  expect((await host.exited).code).toBe(0);
  await expect.poll(() => isPidAlive(command as number), { timeout: 5_000 }).toBe(false);
}, 300_000);
