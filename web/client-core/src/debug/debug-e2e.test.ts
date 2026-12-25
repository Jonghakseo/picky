/** `scripts/picky-debug`'s own program against client-core through a real Host and its primary, with a fake native helper. */
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { startDevHost } from "@src/gateway/dev/host-process";
import { connectInProcess } from "../bridge/in-process";
import { ClientCore } from "../client-core";
import { until } from "../testing/fake-host";
import { FakeNative } from "../testing/fake-native";
import { FakeShell } from "../testing/fake-shell";

const WAIT = 90_000;
const AGENTD = fileURLToPath(new URL("../../../../agentd/", import.meta.url));

// parity: P23-160, P26-178, P26-180, P26-181, P26-182, P26-186, P26-187
it("answers the developer's command line: a snapshot, a request that is timed, the talk key, and a refusal with its reason", async () => {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-debug-core-"));
  const host = await startDevHost({ packageRoot: AGENTD, token: randomBytes(24).toString("base64url"), supportDir, hostPort: 0, env: { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" } });
  const core = new ClientCore({ supportDir, seedHostStores: true, shell: new FakeShell(), presenter: { onUnacknowledged: () => {} } });
  const page = connectInProcess(core);
  for (const topic of ["connection", "voice"] as const) page.client.subscribe(topic, () => {});
  const debug = async (...args: string[]) => {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, ["--import=tsx", join(AGENTD, "src", "debug-cli.ts"), ...args], { cwd: AGENTD, env: { ...process.env, PICKY_APP_SUPPORT_DIR: supportDir }, timeout: WAIT });
      return { answer: JSON.parse(stdout) as Record<string, unknown>, stderr: "" };
    } catch (error) {
      return { answer: {} as Record<string, unknown>, stderr: String((error as { stderr?: string }).stderr) };
    }
  };
  try {
    core.nativeEvents.attach(new FakeNative());
    core.start();
    await until("the client is ready", () => page.client.state("connection")?.sessions === "complete" && page.client.state("voice")?.status === "on", WAIT);
    const snapshot = await debug("state");
    expect(snapshot.answer.result, snapshot.stderr).toMatchObject({ schemaVersion: 1, voice: { state: "idle" }, availability: { daemonChannelAvailable: true } });
    const text = await debug("text", "SECRET question", "--execute");
    expect(text.answer.result, text.stderr).toMatchObject({ accepted: true, textLength: 15, completesTurn: false });
    const { inputId } = text.answer.result as { inputId: string };
    let names: string[] = [];
    const deadline = Date.now() + WAIT;
    while (!names.includes("agent.submit.sent") && Date.now() < deadline) {
      const { answer } = await debug("trace", "--limit", "500");
      const records = (answer.records as Array<{ name: string; source: string; commandId?: string; contextId?: string }> | undefined) ?? [];
      names = records.filter(({ source }) => source === "app").map(({ name }) => name);
      expect(JSON.stringify(answer)).not.toContain("SECRET");
    }
    expect(names).toEqual(expect.arrayContaining(["debug.textInjected", "interaction.textSubmitted", "agent.submit.sent"]));
    const timeline = await debug("timeline", "--input", inputId);
    expect(JSON.stringify(timeline.answer)).toContain("interaction.textContextCaptured");
    const latency = await debug("latency", "--last", "1");
    expect(JSON.stringify(latency.answer), latency.stderr).toContain("packetSent");
    const press = await debug("ptt", "press", "--execute");
    expect(press.answer.result, press.stderr).toMatchObject({ applied: true, inputStarted: true });
    expect((await debug("text", "hello", "--execute")).stderr).toContain("push-to-talk is held");
    expect((await debug("ptt", "release", "--execute")).answer.result).toMatchObject({ applied: true, pushToTalkHeld: false });
  } finally {
    await core.stop();
    await host.stop();
    await rm(supportDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 300_000);
