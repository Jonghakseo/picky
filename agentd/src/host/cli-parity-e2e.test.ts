/**
 * The `picky` CLI's newer commands as a terminal runs them: the real CLI entry point against a real Host with its primary and
 * Pickle children (mock runtime, Node only, no Picky.app). What a fake daemon cannot show is checked here: that each command's
 * frames are routed to the daemon that answers them, and that the steps of `pickle-create --thinking` add up to a Pickle whose
 * first message is the instructions.
 */
import { execFile } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

interface CliResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Runs `picky <args>` as a terminal would: not a Pickle's shell, not the main agent, not a Task worker. */
function picky(real: RealHost, args: string[]): Promise<CliResult> {
  return new Promise((done) => {
    execFile("node", ["--import", "tsx", join(packageRoot, "src", "cli.ts"), ...args], {
      cwd: packageRoot,
      env: { ...process.env, PICKY_APP_SUPPORT_DIR: real.supportDir, PICKY_CLI_CONTEXT: "", PI_SESSION_ID: "", PICKY_TASK_WORKER: "" },
      timeout: 120_000,
    }, (error, stdout, stderr) => done({ stdout, stderr, code: error ? (typeof error.code === "number" ? error.code : 1) : 0 }));
  });
}

async function json<T>(real: RealHost, args: string[]): Promise<T> {
  const result = await picky(real, [...args, "--json"]);
  // Standard error holds at most the line naming the Pickle that latest or a title stood for.
  expect(result, `picky ${args.join(" ")}`).toMatchObject({ code: 0, stderr: expect.stringMatching(/^(picky: (latest|".*") is \S+ \(.*\)\n)?$/) });
  return JSON.parse(result.stdout) as T;
}

interface ShownPickle {
  id: string;
  title: string;
  status: string;
  model?: string;
  thinkingLevel?: string;
  lastSummary?: string;
  queuedFollowUps: Array<{ id?: string; text: string }>;
}

describe("the picky CLI's Pickle commands against a real Host", () => {
  // parity: P23-159
  it("starts a Pickle on a chosen thinking level, then shows, re-models, queues, stops, and waits on it by id, title, or latest", async () => {
    host = await startRealHost();

    // Created blank, set to the level, named, then given the instructions: the mock runtime keeps them queued as the first message.
    const created = await json<{ sessionId: string; thinkingLevel?: string }>(host, ["pickle-create", "Model pickle", "--instructions", "say hi", "--thinking", "high", "--cwd", host.supportDir]);
    expect(created).toMatchObject({ sessionId: expect.any(String), thinkingLevel: "high" });
    const id = created.sessionId;

    const shown = (await json<{ pickle: ShownPickle }>(host, ["pickle-show", "model pick"])).pickle;
    expect(shown).toMatchObject({ id, title: "Model pickle", status: "running", thinkingLevel: "high" });
    expect(shown.queuedFollowUps.map((item) => item.text)).toEqual(["say hi"]);

    // The Pickle's own daemon lists its models and takes the change.
    const options = await json<{ models: Array<{ pattern: string }>; thinkingLevels: string[] }>(host, ["pickle-model", "latest"]);
    expect(options.models.length).toBeGreaterThan(1);
    const other = options.models.find((model) => model.pattern !== shown.model)!.pattern;
    expect(await json(host, ["pickle-model", id, "--model", other, "--thinking", "low"])).toMatchObject({ id, model: other, thinkingLevel: "low", changed: ["model", "thinkingLevel"] });

    const queue = await json<{ queuedFollowUps: Array<{ id?: string }> }>(host, ["pickle-queue", id]);
    expect(queue.queuedFollowUps).toHaveLength(1);

    // It asked nothing, so there is nothing to answer.
    const answer = await picky(host, ["pickle-answer", id, "yes"]);
    expect(answer).toMatchObject({ code: 1, stderr: expect.stringContaining("is not waiting for an answer") });

    // The mock runtime never finishes a turn by itself: stop it, and the wait reports how it ended.
    expect(await picky(host, ["pickle-abort", "Model pickle"])).toMatchObject({ code: 0, stdout: `Abort requested for ${id}\n`, stderr: `picky: "Model pickle" is ${id} (Model pickle)\n` });
    const waited = await picky(host, ["pickle-wait", id, "--json"]);
    expect(waited.code).toBe(1);
    expect(JSON.parse(waited.stdout)).toMatchObject({ schemaVersion: 1, id, status: "cancelled" });
  }, 300_000);

  it("answers the question a Pickle asks, pinned to that question, and the Pickle finishes with the answer", async () => {
    host = await startRealHost();

    // The mock runtime asks a yes-or-no question for an input with this marker, and its turn waits for the answer.
    const created = await json<{ sessionId: string }>(host, ["pickle-create", "Asking pickle", "--instructions", "ask me first [mock:ask]", "--cwd", host.supportDir, "--no-context"]);
    const id = created.sessionId;
    let question: { id: string; method: string } | undefined;
    for (let attempt = 0; attempt < 60 && !question; attempt += 1) {
      question = (await json<{ pickle: { pendingQuestion?: { id: string; method: string } } }>(host, ["pickle-show", id])).pickle.pendingQuestion;
      if (!question) await new Promise((done) => setTimeout(done, 250));
    }
    expect(question).toMatchObject({ method: "confirm" });
    const requestId = question!.id;

    const shown = await picky(host, ["pickle-show", id]);
    expect(shown.stdout).toContain(`Waiting for an answer:\n  Question ${requestId} (confirm): Mock question\n`);
    expect(shown.stdout).toContain(`Answer: picky pickle-answer ${id} --request ${requestId} yes|no`);

    const stale = await picky(host, ["pickle-answer", id, "--request", "an-older-question", "yes"]);
    expect(stale).toMatchObject({ code: 1, stderr: expect.stringContaining(`Question ${requestId} (confirm)`) });

    expect(await picky(host, ["pickle-answer", id, "--request", requestId, "yes"])).toMatchObject({ code: 0, stdout: `Answered ${requestId} of ${id} (Mock question): yes\n` });
    const waited = await json<{ status: string; reply: string }>(host, ["pickle-wait", id, "--timeout", "1m"]);
    expect(waited).toMatchObject({ status: "completed", reply: expect.stringContaining('Mock answer: {"confirmed":true}') });

    expect(await picky(host, ["pickle-answer", id, "--request", requestId, "yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("is not waiting for an answer") });
  }, 300_000);

  it("creates a blank Pickle that runs nothing, and reports what waits, with no Picky.app connected", async () => {
    host = await startRealHost();

    const blank = await json<{ sessionId: string }>(host, ["pickle-create", "--empty", "--cwd", host.supportDir, "--no-context"]);
    const shown = (await json<{ pickle: ShownPickle }>(host, ["pickle-show", blank.sessionId])).pickle;
    expect(shown).toMatchObject({ status: "waiting_for_input", lastSummary: "Ready for instructions", queuedFollowUps: [] });

    // A blank Pickle waits for a first message, not for an answer, so it is not counted as waiting for the user.
    const status = await json<{ main: { name: string; working: boolean }; pickles: { running: number; waitingForYou: number; needsYou: unknown[] }; unavailable: unknown[] }>(host, ["status"]);
    expect(status).toMatchObject({ main: { working: false }, pickles: { waitingForYou: 0, needsYou: [] }, unavailable: [] });

    // Without the app there is no window to open; the main agent is still stopped and reset, by the daemon.
    expect(await picky(host, ["open", "meetings"])).toMatchObject({ code: 1, stderr: expect.stringContaining("Picky app is not connected") });
    expect(await json(host, ["stop"])).toMatchObject({ action: "stopMain", handledBy: "daemon" });
    expect(await json(host, ["main-new"])).toMatchObject({ action: "newMainConversation", handledBy: "daemon" });

    // A new-Pickle default the CLI could only read before.
    expect(await picky(host, ["settings-set", "notifications.newPicklesNotifyMacOSOnCompletion", "on"])).toMatchObject({ code: 0, stdout: "Updated notifications.newPicklesNotifyMacOSOnCompletion=true\n" });
    expect(await picky(host, ["settings-get", "notifications.newPicklesNotifyMacOSOnCompletion"])).toMatchObject({ code: 0, stdout: "notifications.newPicklesNotifyMacOSOnCompletion=true\n" });
  }, 300_000);
});
