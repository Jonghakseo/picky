/**
 * `picky pr-auto-manage` with real processes (mock runtime, Node only): the CLI reads what a Pickle follows from the Host, turns
 * auto-management on with the popover's own `githubSetAutoManage`, and the change is what the Host keeps in picky.db.
 * `gh` sees an empty home here, so the Host stays signed out and never reads GitHub.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SessionStore } from "../session-store.js";
import { newFollowedRecord, SqliteGithubFollowStore } from "./github/follow-store.js";
import { PickyDatabase, pickyDatabasePath } from "./picky-db.js";
import { startRealHost, type RealHost } from "./__tests__/real-host.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SESSION = "session-pr-owner";
const REPO = "example-org/example-repo";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

async function seed(supportDir: string): Promise<void> {
  await new SessionStore(supportDir).save({
    id: SESSION, revision: 0, title: "PR owner", status: "completed", cwd: supportDir, createdAt: "2026-12-16T00:00:00.000Z", updatedAt: "2026-12-16T00:00:00.000Z",
    logs: ["manual pickle: a Pickle of the primary's own home"], tools: [], artifacts: [], changedFiles: [],
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
  } as never);
  const database = new PickyDatabase(pickyDatabasePath(supportDir));
  new SqliteGithubFollowStore(database).saveFollowed({ ...newFollowedRecord({ repo: REPO, number: 812, sessionId: SESSION, origin: "auto", nowMs: Date.now() }), lastTitle: "Ship it" });
  database.close();
  await mkdir(join(supportDir, "gh-home", ".config"), { recursive: true });
}

function picky(real: RealHost, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((done) => {
    execFile("node", ["--import", "tsx", join(packageRoot, "src", "cli.ts"), ...args], {
      cwd: packageRoot,
      env: { PATH: process.env.PATH, HOME: real.supportDir, PICKY_APP_SUPPORT_DIR: real.supportDir },
      timeout: 120_000,
    }, (error, stdout, stderr) => done({ stdout, stderr, code: error ? (typeof error.code === "number" ? error.code : 1) : 0 }));
  });
}

describe("picky pr-auto-manage through the Host", () => {
  it("shows the Pickle's pull request, turns auto-management on with a style, and the Host keeps it", async () => {
    const supportDir = await mkdtemp(join(tmpdir(), "picky-pr-auto-manage-"));
    const ghHome = join(supportDir, "gh-home");
    host = await startRealHost({ supportDir, seed, env: { HOME: ghHome, XDG_CONFIG_HOME: join(ghHome, ".config") } });
    const real = host;

    const before = await picky(real, ["pr-auto-manage", "PR owner"]);
    expect(before, before.stderr).toMatchObject({ code: 0 });
    expect(before.stdout).toContain(`${REPO}#812\topen\tShip it\n  auto-manage: off\n  style: ask (Ask first)\n`);

    const turned = await picky(real, ["pr-auto-manage", SESSION, "on", "--style", "actAndMerge", "--note", "Run e2e", "--json"]);
    expect(turned, turned.stderr).toMatchObject({ code: 0 });
    expect(JSON.parse(turned.stdout)).toMatchObject({ sessionId: SESSION, changed: true, pullRequests: [{ repo: REPO, number: 812, autoManage: true, autoManagePaused: false, responseStyleId: "actAndMerge", note: "Run e2e" }] });

    const control = await real.open();
    const kept = await control.requestRaw({ type: "githubFollowedPullRequests", sessionId: SESSION }, 30_000);
    expect(kept).toMatchObject({ type: "githubFollowedPullRequests", pullRequests: [{ autoManage: true, responseStyleId: "actAndMerge", note: "Run e2e" }] });

    const missing = await picky(real, ["pr-auto-manage", SESSION, "on", "--pr", "#5"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(`does not watch #5. It watches:\n${REPO}#812`);
  }, 300_000);
});
