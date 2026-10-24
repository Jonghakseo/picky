/**
 * The phone's `session.diff` query against a stand-in repository client: what the gateway asks the Host (the probe first, then the
 * diff with the probe's facts, its root, and the phone's limits) and what the phone is told when a question fails. Real
 * repositories are in `session-diff-e2e.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { AuditLog } from "./audit.js";
import { executeQuery, type CommandContext } from "./command-executor.js";
import type { DaemonLink } from "./daemon-link.js";
import { RepositoryClientError } from "./repository-client.js";

const PROBE = { kind: "probe", root: "/work/picky", isGitRepository: true, branchName: "feat", baseRef: "origin/main", baseCommit: "a".repeat(40) };
const DIFF = { kind: "diff", oldSideCommit: "b".repeat(40), files: [] };

function harness(options: { folders?: Record<string, { cwd?: string }>; answers?: Record<string, unknown>; fails?: Error } = {}) {
  const asked: Array<{ cwd: string; query: { kind: string } & Record<string, unknown> }> = [];
  const context: CommandContext = {
    hubConnected: true,
    hubRequest: async () => undefined,
    daemon: () => ({}) as DaemonLink,
    resolveUploads: async () => [],
    waitForSession: async () => true,
    sessionFolder: (id) => options.folders?.[id],
    queryRepository: async (cwd, query) => {
      asked.push({ cwd, query: query as never });
      if (options.fails) throw options.fails;
      return { document: options.answers?.[query.kind] ?? (query.kind === "probe" ? PROBE : DIFF), fingerprint: "f" };
    },
    audit: { record: () => {} } as unknown as AuditLog,
    onMainSend: () => {},
    onMainSettled: () => {},
  };
  return { context, asked };
}

const diffOf = (sessionId: string, scope: "uncommitted" | "branch" = "uncommitted") => ({ type: "session.diff", sessionId, scope }) as const;
const ROOM = { room1: { cwd: "/work/picky/packages/app" } };

describe("session.diff", () => {
  it("probes the room's folder, then asks the diff with the probe's facts, its root, and the phone's limits", async () => {
    const { context, asked } = harness({ folders: ROOM });
    await expect(executeQuery(context, diffOf("room1", "branch"))).resolves.toEqual(DIFF);
    expect(asked).toEqual([
      { cwd: "/work/picky/packages/app", query: { kind: "probe" } },
      {
        cwd: "/work/picky",
        query: {
          kind: "diff",
          scope: { kind: "branch" },
          repository: { isGitRepository: true, baseRef: "origin/main", baseCommit: "a".repeat(40) },
          limits: { maxFileBytes: 200 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxFiles: 200 },
        },
      },
    ]);
  });

  it("sends no base for a repository that has none, so the Host answers noBranchBase", async () => {
    const { context, asked } = harness({
      folders: ROOM,
      answers: { probe: { kind: "probe", root: "/work/picky", isGitRepository: true }, diff: { kind: "diff", error: { code: "noBranchBase" } } },
    });
    await expect(executeQuery(context, diffOf("room1", "branch"))).resolves.toEqual({ kind: "diff", error: { code: "noBranchBase" } });
    expect(asked[1]?.query.repository).toEqual({ isGitRepository: true });
  });

  it("answers 'not a repository' without a diff question for a folder the probe says is not one", async () => {
    const { context, asked } = harness({ folders: ROOM, answers: { probe: { kind: "probe", root: "/work/picky", isGitRepository: false } } });
    await expect(executeQuery(context, diffOf("room1"))).resolves.toEqual({ kind: "diff", error: { code: "notGitRepository" } });
    expect(asked.map((entry) => entry.query.kind)).toEqual(["probe"]);
  });

  it("does not ask for a room without a folder or a folder that is not absolute", async () => {
    for (const folders of [{ room1: {} }, { room1: { cwd: "relative/dir" } }]) {
      const { context, asked } = harness({ folders });
      await expect(executeQuery(context, diffOf("room1"))).resolves.toEqual({ kind: "diff", error: { code: "notGitRepository" } });
      expect(asked).toEqual([]);
    }
  });

  it("passes a failure of the probe or the diff on as its code only, never the Host's text", async () => {
    const leak = { message: "fatal: bad object in /Users/secret/elsewhere" };
    for (const failing of ["probe", "diff"]) {
      const { context } = harness({
        folders: ROOM,
        answers: { [failing]: { kind: failing, error: { code: "gitFailed", ...leak } } },
      });
      await expect(executeQuery(context, diffOf("room1"))).resolves.toEqual({ kind: "diff", error: { code: "gitFailed" } });
    }
  });

  it("maps the client's failures to the phone's error codes", async () => {
    for (const code of ["macOffline", "timeout", "rejected"] as const) {
      const { context } = harness({ folders: ROOM, fails: new RepositoryClientError(code, "text") });
      await expect(executeQuery(context, diffOf("room1"))).rejects.toMatchObject({ code });
    }
  });
});
