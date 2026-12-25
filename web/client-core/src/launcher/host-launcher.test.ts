/** The launcher's rules on a scripted process: what each exit means, and when it stops trying. A real Host is in `product-e2e.test.ts`. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isPidAlive } from "@src/platform/process-control";
import type { HostServiceState } from "../page/protocol";
import { until } from "../testing/fake-host";
import { HostLauncher, type HostLauncherOptions, type LauncherTiming } from "./host-launcher";
import { findHostProgram, nodeHostStarter, type HostExit, type HostProcess, type HostStarter } from "./host-program";

/** Above every pid of these systems: nobody runs behind it. */
const NOBODY = 2 ** 30;
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

class FakeProcess implements HostProcess {
  pid = NOBODY;
  private output: (stream: "stdout" | "stderr", chunk: Buffer) => void = () => {};
  private exit: (exit: HostExit) => void = () => {};
  onOutput(listener: typeof this.output): void { this.output = listener; }
  onExit(listener: typeof this.exit): void { this.exit = listener; }
  says(text: string | Buffer, stream: "stdout" | "stderr" = "stdout"): void { this.output(stream, Buffer.from(text)); }
  ends(code: number | null): void { this.exit({ code, signal: code === null ? "SIGKILL" : null }); }
}

async function launcher(timing: Partial<LauncherTiming> = {}, files = true, real?: HostStarter, more: Pick<HostLauncherOptions, "portOwner"> & { environment?: NodeJS.ProcessEnv } = {}) {
  const root = await mkdtemp(join(tmpdir(), "picky-launcher-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  if (files) {
    await mkdir(join(root, "dist", "host"), { recursive: true });
    await writeFile(join(root, "package.json"), "{}");
    await writeFile(join(root, "dist", "host", "index.js"), "");
  }
  const states: HostServiceState[] = [];
  const started: Array<{ process: FakeProcess; environment: NodeJS.ProcessEnv }> = [];
  const copied: string[] = [];
  let refuses = false;
  const made = new HostLauncher({
    supportDir: join(root, "support"),
    agentdRoot: root,
    portOwner: async () => undefined,
    ...more,
    environment: { PATH: "/bin", PICKY_AGENTD_SESSION_ID: "leaked", ...more.environment },
    onState: (state) => void states.push(state),
    onClipboard: (text) => void copied.push(text),
    starter: () => real ?? ({
      start: async (environment) => {
        if (refuses) throw new Error("no");
        const process = new FakeProcess();
        started.push({ process, environment });
        return process;
      },
    }),
    timing: { backoffMs: () => 1, otherHostSettleMs: 50, stopGraceMs: 50, terminateGraceMs: 50, ...timing },
  });
  cleanups.push(() => made.stop());
  const nextRun = async (count: number): Promise<FakeProcess> => {
    await until(`run ${count} started`, () => started.length === count);
    // The launcher listens to it in the same turn that it got it.
    await new Promise((resolve) => setImmediate(resolve));
    return started[count - 1]!.process;
  };
  return { made, root, states, started, copied, nextRun, refuse: () => { refuses = true; } };
}

const failure = (made: HostLauncher) => (made.state.status === "failed" ? made.state.failure : undefined);

describe("the Host's process", () => {
  // parity: P21-047, P21-048, P21-049, P21-052, P20-219, P21-042
  it("runs once it says where it listens, however its output is cut, tied to this process", async () => {
    const { made, started, nextRun } = await launcher();
    made.start();
    const host = await nextRun(1);
    host.says("noise\npicky-host listen");
    expect(made.state).toEqual({ status: "starting" });
    host.says("ing on 127.0.0.1:4321\r\n");
    expect(made.state).toEqual({ status: "running", pid: NOBODY, port: 4321 });
    expect(started[0]!.environment).toMatchObject({ PICKY_HOST_LIFETIME: "app", PICKY_AGENTD_PARENT_PID: String(process.pid), PICKY_AGENTD_MODE: "primary", PICKY_AGENTD_PORT: "17631" });
    expect(started[0]!.environment.PICKY_AGENTD_TOKEN).toMatch(/^[\w-]{43}$/);
    expect(started[0]!.environment).not.toHaveProperty("PICKY_AGENTD_SESSION_ID");
  });

  // parity: P21-061, P21-063, P21-065, P21-038
  it("starts again after a crash, later each time, and gives up after five until the user asks", async () => {
    const delays: number[] = [];
    const { made, root, states, nextRun, started } = await launcher({ backoffMs: (attempt) => { delays.push(attempt); return 1; } });
    made.start();
    for (let run = 1; run <= 6; run += 1) (await nextRun(run)).ends(1);
    await until("it gave up", () => made.state.status === "failed");
    expect(delays).toEqual([1, 2, 3, 4, 5]);
    expect(failure(made)).toMatchObject({ cause: "repeatedCrash", restartAttempts: 5, lastExitCode: 1 });
    expect(states.filter(({ status }) => status === "restarting")).toHaveLength(5);
    expect(JSON.parse(await readFile(join(root, "support", "Logs", "agentd.status.json"), "utf8"))).toMatchObject({ state: "failed", attempts: 5, lastFailureKind: "repeatedCrash" });
    made.retry();
    const host = await nextRun(7);
    host.says("picky-host listening on 127.0.0.1:1\n");
    made.retry();
    expect(made.state.status).toBe("running");
    expect(started).toHaveLength(7);
  });

  // parity: P21-062
  // parity: P21-050
  it("gets the settings as they are at each start", async () => {
    const { made, root, started, nextRun } = await launcher();
    const save = async (settings: object): Promise<void> => {
      await mkdir(join(root, "support", "Settings"), { recursive: true });
      await writeFile(join(root, "support", "Settings", "settings.json"), JSON.stringify(settings));
    };
    await save({ mainAgentDisplayName: "Juno", archivedPickleAutoDeleteEnabled: true });
    made.start();
    const first = await nextRun(1);
    await save({ mainAgentDisplayName: "Mina", archivedPickleAutoDeleteEnabled: false });
    first.ends(1);
    await nextRun(2);
    expect(started.map(({ environment }) => [environment.PICKY_MAIN_AGENT_DISPLAY_NAME, environment.PICKY_ARCHIVED_PICKLE_AUTO_DELETE])).toEqual([["Juno", "1"], ["Mina", "0"]]);
  });

  it("forgets earlier crashes after a run that lasted", async () => {
    const { made, nextRun } = await launcher({ stableAfterMs: 0 });
    made.start();
    for (let run = 1; run <= 8; run += 1) (await nextRun(run)).ends(1);
    await nextRun(9);
    expect(made.state.status).toBe("starting");
  });

  // parity: P21-067
  it("stays down when somebody asked it to stop", async () => {
    const { made, nextRun, started } = await launcher();
    made.start();
    (await nextRun(1)).ends(0);
    await until("it is told", () => failure(made)?.cause === "hostStopped");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toHaveLength(1);
  });

  // parity: P21-068
  it("is replaced at once when it retires, three times, then like one that crashed", async () => {
    const { made, states, nextRun } = await launcher();
    made.start();
    for (let run = 1; run <= 4; run += 1) {
      expect(states.some(({ status }) => status === "restarting")).toBe(false);
      (await nextRun(run)).ends(75);
    }
    await nextRun(5);
    expect(states.filter(({ status }) => status === "restarting")).toHaveLength(1);
  });

});

describe("which Host runs", () => {
  // parity: P21-053, P21-054, P20-221
  it("is the sources of a checkout or what was compiled, on the Node that is named, and never another one in silence", async () => {
    const { root } = await launcher();
    expect(findHostProgram(root, {})).toMatchObject({ node: process.execPath, arguments: [join(root, "dist", "host", "index.js")], folder: root });
    await mkdir(join(root, "src", "host"), { recursive: true });
    await writeFile(join(root, "src", "host", "index.ts"), "");
    expect(findHostProgram(root, {}).arguments).toEqual(["--import=tsx", join(root, "src", "host", "index.ts")]);
    const named = join(root, "node");
    await writeFile(named, "");
    expect(findHostProgram(root, { PICKY_NODE_PATH: ` ${named} ` }).node).toBe(named);
    const gone = join(root, "gone");
    expect(() => findHostProgram(root, { PICKY_NODE_PATH: gone })).toThrow(`Node was not found at ${gone}.`);
    expect(() => findHostProgram(gone, {})).toThrow(`picky-agentd was not found at ${gone}.`);
  });

  // parity: P21-060, P20-220
  it("is ended when it does not answer a stop, while this process goes on", async () => {
    const stuck = nodeHostStarter({ node: process.execPath, arguments: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('picky-host listening on 127.0.0.1:1')"], folder: tmpdir(), build: {} as never, isFromSources: false });
    const { made } = await launcher({ stopGraceMs: 100, terminateGraceMs: 300 }, true, stuck);
    made.start();
    await until("it runs", () => made.state.status === "running", 20_000);
    const { pid } = made.state as Extract<HostServiceState, { status: "running" }>;
    let turns = 0;
    const timer = setInterval(() => { turns += 1; }, 10);
    await made.stop();
    clearInterval(timer);
    expect(isPidAlive(pid)).toBe(false);
    expect(turns).toBeGreaterThan(5);
  }, 30_000);
});

describe("what keeps the Host from running", () => {
  // parity: P21-055, P21-056, P21-064
  it("says what is wrong when trying again cannot help, or did not", async () => {
    const old = await launcher();
    old.made.start();
    const host = await old.nextRun(1);
    host.says("PICKY_UNSUPPORTED_NODE:20.1.0:required=22.19.0\n", "stderr");
    host.ends(2);
    await until("the Node is too old", () => failure(old.made)?.cause === "nodeUnsupported");
    expect(failure(old.made)!.message).toContain("22.19.0");

    const missing = await launcher({}, false);
    missing.made.start();
    expect(failure(missing.made)?.cause).toBe("filesMissing");

    for (const [line, cause] of [["Error: listen EADDRINUSE: address already in use 127.0.0.1:17631", "portInUse"], ["Error: listen EACCES: permission denied 127.0.0.1:17631 (the system reserves this port)", "portReserved"]] as const) {
      const taken = await launcher();
      taken.made.start();
      for (let run = 1; run <= 6; run += 1) {
        const process = await taken.nextRun(run);
        process.says(`${line}\n`, "stderr");
        process.ends(1);
      }
      await until("the port is told", () => failure(taken.made)?.cause === cause);
      expect(failure(taken.made)!.port).toBe(17631);
    }
    const refused = await launcher();
    refused.refuse();
    refused.made.start();
    await until("it cannot be started", () => failure(refused.made)?.cause === "launchFailed");
  });

  // parity: P19-004, P19-005, P19-006
  it("names the program that has the port when the system answers, unless the user tried again meanwhile", async () => {
    const asked: Array<{ port: number; answer: (owner?: { pid: number; name: string }) => void }> = [];
    const { made, nextRun, states } = await launcher({}, true, undefined, { portOwner: (port) => new Promise((answer) => { asked.push({ port, answer }); }) });
    let runs = 0;
    const loseThePort = async () => {
      for (let run = 1; run <= 6; run += 1) {
        const process = await nextRun(runs += 1);
        process.says("Error: listen EADDRINUSE: address already in use 127.0.0.1:17631\n", "stderr");
        process.ends(1);
      }
      await until("the port is told", () => failure(made)?.cause === "portInUse");
    };
    made.start();
    await loseThePort();
    expect([asked.map(({ port }) => port), failure(made)!.portOwner]).toEqual([[17631], undefined]);
    made.retry();
    await loseThePort();
    asked[0]!.answer({ pid: 7, name: "Late" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(failure(made)!.portOwner).toBeUndefined();
    asked[1]!.answer({ pid: 8, name: "Proxy" });
    await until("it has a name", () => failure(made)?.portOwner?.name === "Proxy");
    expect(failure(made)).toMatchObject({ cause: "portInUse", port: 17631, restartAttempts: 5 });
    expect(JSON.stringify(states)).not.toContain("Late");
  });

  // parity: P19-009, P19-010
  it("knows a developer's own Node from an install that broke", async () => {
    const outcome = async (environment: NodeJS.ProcessEnv, sources = false) => {
      const { made, root, nextRun } = await launcher({}, true, undefined, { environment });
      if (sources) {
        await mkdir(join(root, "src", "host"), { recursive: true });
        await writeFile(join(root, "src", "host", "index.ts"), "");
      }
      made.start();
      if (made.state.status !== "failed") {
        const host = await nextRun(1);
        host.says("PICKY_UNSUPPORTED_NODE:20.1.0:required=22.19.0\n", "stderr");
        host.ends(2);
        await until("it failed", () => failure(made) !== undefined);
      }
      return [failure(made)!.cause, failure(made)!.isDevelopment];
    };
    expect(await outcome({ PICKY_NODE_PATH: "/nowhere/node" })).toEqual(["filesMissing", true]);
    expect(await outcome({ PICKY_NODE_PATH: process.execPath })).toEqual(["nodeUnsupported", true]);
    expect(await outcome({}, true)).toEqual(["nodeUnsupported", true]);
    expect(await outcome({})).toEqual(["nodeUnsupported", undefined]);
  });

  // parity: P21-069, P21-070, P21-071
  it("never fights another Picky's Host: it waits for one that is leaving and names one that stays", async () => {
    const leaving = await launcher();
    leaving.made.start();
    const beside = await leaving.nextRun(1);
    beside.says(`picky-host-already-running {"pid":${NOBODY}}\n`, "stderr");
    beside.ends(73);
    await leaving.nextRun(2);

    const staying = await launcher();
    staying.made.start();
    const process2 = await staying.nextRun(1);
    process2.says(`picky-host-already-running {"pid":${process.pid},"lifetime":"app"}\n`, "stderr");
    process2.ends(73);
    await until("it gave up", () => failure(staying.made)?.cause === "otherHostRunning");
    expect(failure(staying.made)!.holder).toEqual({ pid: process.pid, lifetime: "app" });
    staying.made.stopOtherHostAndStart();
    expect(staying.made.state.status, "only its own app may end that one").toBe("failed");
    expect(staying.started).toHaveLength(1);
  });

  // parity: P21-057, P21-058, P21-041
  it("puts a tool's copy on the clipboard, and only logs what an earlier run still writes", async () => {
    const { made, root, copied, nextRun } = await launcher();
    const copy = (text: string) => `\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`;
    made.start();
    const first = await nextRun(1);
    first.says(copy("mine"));
    first.ends(1);
    const second = await nextRun(2);
    second.says("picky-host listening on 127.0.0.1:2\n");
    first.says(`${copy("late")}picky-host listening on 127.0.0.1:1\n`);
    expect(copied).toEqual(["mine"]);
    expect(made.state).toMatchObject({ port: 2 });
    expect(await readFile(join(root, "support", "Logs", "agentd.stdout.log"), "utf8")).toContain("127.0.0.1:1\n");
  });

  it("does not come back after a stop, whatever was under way", async () => {
    const { made, nextRun, started } = await launcher({ backoffMs: () => 20 });
    made.start();
    (await nextRun(1)).ends(1);
    await until("it waits", () => made.state.status === "restarting");
    await made.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect([made.state.status, started.length]).toEqual(["stopped", 1]);
  });
});
