/**
 * The phone's `session.gitSummary` query: the folder comes from the room, the answer is the Host's summary document, and a
 * failure never shows the phone more than a code.
 */
import { describe, expect, it } from "vitest";
import type { AuditLog } from "./audit.js";
import { executeQuery, RemoteCommandError, type CommandContext } from "./command-executor.js";
import type { DaemonLink } from "./daemon-link.js";
import { RepositoryClientError } from "./repository-client.js";

const SUMMARY = {
  kind: "summary",
  repositoryName: "picky",
  branchName: "main",
  hasUncommittedChanges: true,
  insertions: 5,
  deletions: 1,
  aheadCount: 1,
  behindCount: 0,
  branchDiff: { insertions: 19, deletions: 3 },
};

function harness(options: {
  folders?: Record<string, { cwd?: string }>;
  answer?: unknown;
  fails?: Error;
  hostUp?: boolean;
} = {}) {
  const asked: Array<{ cwd: string; query: unknown }> = [];
  const context: CommandContext = {
    hubConnected: true,
    hubRequest: async () => undefined,
    daemon: () => (options.hostUp === false ? undefined : ({} as DaemonLink)),
    resolveUploads: async () => [],
    waitForSession: async () => true,
    sessionFolder: (sessionId) => options.folders?.[sessionId],
    queryRepository: async (cwd, query) => {
      asked.push({ cwd, query });
      if (options.fails) throw options.fails;
      return { document: options.answer ?? SUMMARY, fingerprint: "f" };
    },
    audit: { record: () => {} } as unknown as AuditLog,
    onMainSend: () => {},
    onMainSettled: () => {},
  };
  return { context, asked };
}

const summaryOf = (sessionId: string) => ({ type: "session.gitSummary", sessionId }) as const;

describe("session.gitSummary", () => {
  it("asks the Host about the room's own folder and returns its summary document", async () => {
    const { context, asked } = harness({ folders: { room1: { cwd: "/work/picky" } } });
    await expect(executeQuery(context, summaryOf("room1"))).resolves.toEqual(SUMMARY);
    expect(asked).toEqual([{ cwd: "/work/picky", query: { kind: "summary" } }]);
  });

  it("answers 'not a repository' without asking when the room has no folder", async () => {
    const { context, asked } = harness({ folders: { room1: {} } });
    await expect(executeQuery(context, summaryOf("room1"))).resolves.toEqual({ kind: "summary", error: { code: "notGitRepository" } });
    expect(asked).toEqual([]);
  });

  it("does not hand a folder that is not absolute to the Host", async () => {
    const { context, asked } = harness({ folders: { room1: { cwd: "relative/dir" } } });
    await expect(executeQuery(context, summaryOf("room1"))).resolves.toMatchObject({ error: { code: "notGitRepository" } });
    expect(asked).toEqual([]);
  });

  it("refuses a room the gateway does not know, without asking", async () => {
    const { context, asked } = harness({ folders: {} });
    await expect(executeQuery(context, summaryOf("nope"))).rejects.toMatchObject({ code: "notFound" });
    expect(asked).toEqual([]);
  });

  it("passes a failure of the question on as its code only, never the Host's text", async () => {
    const { context } = harness({
      folders: { room1: { cwd: "/work/picky" } },
      answer: { kind: "summary", error: { code: "gitFailed", message: "fatal: bad object in /Users/secret/elsewhere" } },
    });
    const answer = await executeQuery(context, summaryOf("room1"));
    expect(answer).toEqual({ kind: "summary", error: { code: "gitFailed" } });
  });

  it("maps the client's failures to the phone's error codes", async () => {
    for (const code of ["macOffline", "timeout", "rejected"] as const) {
      const { context } = harness({ folders: { room1: { cwd: "/work/picky" } }, fails: new RepositoryClientError(code, "text") });
      await expect(executeQuery(context, summaryOf("room1"))).rejects.toMatchObject({ code });
    }
  });

  it("says the Mac is away while the Host link is down, without asking", async () => {
    const { context, asked } = harness({ folders: { room1: { cwd: "/work/picky" } }, hostUp: false });
    const error = await executeQuery(context, summaryOf("room1")).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RemoteCommandError);
    expect(error).toMatchObject({ code: "macOffline" });
    expect(asked).toEqual([]);
  });
});
