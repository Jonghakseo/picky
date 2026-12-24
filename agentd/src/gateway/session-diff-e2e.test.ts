/**
 * The phone's `session.diff` through a real Host (mock runtime, free ports, throwaway directories): the gateway probes the
 * room's own folder, asks the Host's `diff` query for one of the Mac review window's two scopes with the phone's limits, and
 * returns the Host's document. The query has no folder in it; the room's Pickle is the only place the folder can come from.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeQuery } from "./command-executor.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayServer } from "./server.js";
import { startDevHost, type DevHost } from "./dev/host-process.js";
import { StandInHub } from "./dev/stand-in-hub.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hubToken = randomBytes(24).toString("base64url");
const daemonToken = randomBytes(24).toString("base64url");

let host: DevHost;
let gateway: GatewayServer;
let hub: StandInHub;
let supportDir: string;
let gatewayDir: string;
let folder: string;
let sessionId = "";

interface FileDocument {
  path: string;
  previousPath?: string;
  status: string;
  additions: number;
  deletions: number;
  isTruncated: boolean;
  hunks: Array<{ header: string; lines: string[] }>;
}
interface DiffDocument {
  kind: "diff";
  files: FileDocument[];
  filesTruncated?: boolean;
  error?: { code: string; message?: string };
}

const git = (...args: string[]): void => {
  execFileSync("git", ["-c", "user.name=Phone Test", "-c", "user.email=phone@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd: folder,
    stdio: "ignore",
  });
};

const ask = async (scope: "uncommitted" | "branch"): Promise<DiffDocument> =>
  (await executeQuery(gateway.core.commandContext(), { type: "session.diff", sessionId, scope })) as DiffDocument;
const fileOf = (document: DiffDocument, path: string): FileDocument | undefined => document.files.find((file) => file.path === path);

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-diff-e2e-agentd-"));
  gatewayDir = await mkdtemp(join(tmpdir(), "picky-diff-e2e-gateway-"));
  // The Pickle's folder: a plain folder first, a repository once a test makes it one.
  folder = await realpath(await mkdtemp(join(tmpdir(), "picky-diff-e2e-folder-")));

  host = await startDevHost({ packageRoot, token: daemonToken, supportDir, hostPort: 0, cwd: supportDir });
  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: hubToken,
        PICKY_APP_SUPPORT_DIR: gatewayDir,
        PICKY_GATEWAY_WEB_ROOT: join(gatewayDir, "web"),
      },
      entryDir: join(packageRoot, "dist", "gateway"),
    }),
  });
  const port = await gateway.start();
  hub = new StandInHub({ gatewayUrl: `ws://127.0.0.1:${port}`, hubToken, host, daemonToken, cwd: folder, print: () => {} });
  await hub.start();
  await until(() => gateway.core.hub.connected, "the stand-in hub did not connect");
  await hub.seed(["diff test"]);
  await until(() => gateway.core.rooms().rooms.some((room) => room.kind === "pickle"), "no Pickle reached the room list");
  sessionId = gateway.core.rooms().rooms.find((room) => room.kind === "pickle")?.id ?? "";
  expect(gateway.core.session(sessionId)?.cwd).toBe(folder);
}, 120_000);

afterAll(async () => {
  hub?.stop();
  await gateway?.stop();
  await host?.stop();
  for (const directory of [supportDir, gatewayDir, folder]) await rm(directory, { recursive: true, force: true }).catch(() => {});
});

// Each question starts several git processes on the Host, which takes seconds on a busy Windows machine.
describe("session.diff through the Host", { timeout: 60_000 }, () => {
  it("answers 'not a repository' for a room whose folder is not one, and does not know a room it never saw", async () => {
    await expect(ask("uncommitted")).resolves.toEqual({ kind: "diff", error: { code: "notGitRepository" } });
    await expect(executeQuery(gateway.core.commandContext(), { type: "session.diff", sessionId: "nope", scope: "uncommitted" }))
      .rejects.toMatchObject({ code: "notFound" });
  });

  it("shows the working tree against HEAD for the uncommitted scope, an untracked file as added", async () => {
    git("init", "-q", "-b", "main");
    await writeFile(join(folder, "base.txt"), "base\n");
    await writeFile(join(folder, "keep.txt"), "keep\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    await expect(ask("uncommitted")).resolves.toMatchObject({ kind: "diff", files: [] });

    await writeFile(join(folder, "base.txt"), "base\nmore\n");
    await writeFile(join(folder, "new.txt"), "new\n");
    const document = await ask("uncommitted");
    expect(fileOf(document, "base.txt")).toMatchObject({ status: "modified", additions: 1, deletions: 0 });
    expect(fileOf(document, "base.txt")?.hunks[0]?.lines).toContain("+more");
    expect(fileOf(document, "new.txt")).toMatchObject({ status: "added", additions: 1, deletions: 0 });
    expect(document.files).toHaveLength(2);
  });

  it("answers the Host's 'noBranchBase' for the branch scope while the repository has no base", async () => {
    await expect(ask("branch")).resolves.toEqual({ kind: "diff", error: { code: "noBranchBase" } });
  });

  it("shows the working tree against the merge-base for the branch scope once there is a base", async () => {
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("add", "base.txt");
    git("commit", "-q", "-m", "feature work");

    // What was committed since the base is no longer uncommitted, but it is still on the branch.
    const uncommitted = await ask("uncommitted");
    expect(uncommitted.files.map((file) => file.path)).toEqual(["new.txt"]);
    const branch = await ask("branch");
    expect(branch.files.map((file) => file.path).sort()).toEqual(["base.txt", "new.txt"]);
    expect(fileOf(branch, "base.txt")).toMatchObject({ status: "modified", additions: 1 });
  });

  it("applies the phone's per-file limit on the Host, keeping the file's real counts", async () => {
    const lines = 40_000;
    await writeFile(join(folder, "big.txt"), "0123456789abcdef\n".repeat(lines));
    const big = fileOf(await ask("uncommitted"), "big.txt");
    expect(big).toMatchObject({ status: "added", additions: lines, isTruncated: true });
    const kept = big?.hunks.reduce((count, hunk) => count + hunk.lines.length, 0) ?? 0;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(lines);
    await rm(join(folder, "big.txt"));
  });

  it("applies the phone's file-count limit on the Host and says files were left out", async () => {
    await mkdir(join(folder, "many"));
    for (let index = 0; index < 205; index += 1) await writeFile(join(folder, "many", `f-${String(index).padStart(3, "0")}.txt`), `${index}\n`);
    const document = await ask("uncommitted");
    expect(document.files).toHaveLength(200);
    expect(document.filesTruncated).toBe(true);
  });
});

async function until(condition: () => boolean, message: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(message);
}
