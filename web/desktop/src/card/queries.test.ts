import { describe, expect, it } from "vitest";
import type { PickyToolActivity } from "@src/protocol";
import type { RemoteQuery } from "@src/remote/protocol";
import { RecordedSource } from "../page/source";
import { roomQuery, toolHistory } from "./queries";

const FAILED = { code: "rejected", message: "no" } as const;

describe("questions about the repository", () => {
  const ask = async (request: RemoteQuery, probe: object, cwd: string | undefined = "/shop/web") => {
    const source = new RecordedSource({});
    source.answer = (_name, args) => ({ ok: true, value: { document: (args as { query: { kind: string } }).query.kind === "probe" ? probe : { kind: "answer" }, fingerprint: "f" } }) as never;
    const answer = await roomQuery(source, request, { cwd, tools: { items: [], older: 0 } }, () => FAILED);
    return { answer, asked: source.sent.map(({ args }) => args as { cwd: string; query: Record<string, unknown> }) };
  };
  const REPOSITORY = { kind: "probe", isGitRepository: true, root: "/shop", baseRef: "origin/main", baseCommit: "abc1234" };

  // parity: P06-019
  it("carry the probe's facts and its root, so the Host starts no git to find them again", async () => {
    const { answer, asked } = await ask({ type: "session.diff", sessionId: "s", scope: "branch" }, REPOSITORY);
    expect(answer).toEqual({ ok: true, data: { kind: "answer" } });
    expect(asked.map(({ cwd, query }) => [cwd, query.kind])).toEqual([["/shop/web", "probe"], ["/shop", "diff"]]);
    expect(asked[1]!.query).toMatchObject({ scope: { kind: "branch" }, repository: { isGitRepository: true, baseRef: "origin/main", baseCommit: "abc1234" } });
    expect((await ask({ type: "session.commitDiff", sessionId: "s", hash: "abc1234" }, REPOSITORY)).asked[1]!.query.scope).toEqual({ kind: "commit", hash: "abc1234" });
  });

  it("outside a repository answer for themselves, and without a folder not at all", async () => {
    const outside = await ask({ type: "session.commits", sessionId: "s" }, { kind: "probe", isGitRepository: false });
    expect([outside.answer, outside.asked.length]).toEqual([{ ok: true, data: { kind: "commits", error: { code: "notGitRepository" } } }, 1]);
    expect(roomQuery(new RecordedSource({}), { type: "session.gitSummary", sessionId: "s" }, { cwd: undefined, tools: { items: [], older: 0 } }, () => FAILED)).toBeUndefined();
  });
});

describe("the tool calls of a turn", () => {
  const call = (toolCallId: string, startedAt?: string): PickyToolActivity => ({ toolCallId, name: "bash", status: "succeeded", preview: "ok", ...(startedAt ? { startedAt } : {}) });
  const items = [call("before", "2026-01-01T00:00:00Z"), call("first", "2026-01-01T00:01:00Z"), call("next turn", "2026-01-01T00:02:00Z"), call("no time")];

  // parity: P03-085, P01-126
  it("are those that started in it, and a list the topic cut says so", () => {
    const turn = toolHistory({ items, older: 0 }, { start: "2026-01-01T00:01:00Z", end: "2026-01-01T00:02:00Z" }, "/shop");
    expect(turn).toEqual({ entries: [{ toolCallId: "first", name: "bash", status: "succeeded", resultPreview: "ok", startedAt: "2026-01-01T00:01:00Z" }], cwd: "/shop" });
    expect(toolHistory({ items, older: 3 }, {}, undefined)).toMatchObject({ toolsIncomplete: true, entries: items.map(({ toolCallId }) => ({ toolCallId })) });
  });
});
