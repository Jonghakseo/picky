import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CommandOutcome } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import { folderSummary, prefetchGit } from "./git";

const URL = "https://github.com/acme/shop";
const summary = (branchName = "main") => ({ kind: "summary", isGitRepository: true, repositoryName: "shop", branchName, remoteWebURL: URL, ahead: 0, behind: 0, uncommitted: { insertions: 1, deletions: 0, files: 1 } });
const pull = { number: 7, title: "T", url: `${URL}/pull/7`, state: "open" };
const answered = (document: unknown): CommandOutcome => ({ ok: true, value: { document, fingerprint: "f", bytes: 1 } });
const LOST: CommandOutcome = { ok: false, error: { code: "noAnswer", message: "", uncertain: true } };

function repository(answers: { pullRequest?: () => CommandOutcome; summary?: () => CommandOutcome } = {}) {
  const source = new RecordedSource({});
  source.answer = (_name, args) => {
    const { kind } = (args as { query: { kind: "summary" | "pullRequest" } }).query;
    return answers[kind]?.() ?? answered(kind === "summary" ? summary() : { kind, pullRequest: pull });
  };
  const asked = () => source.sent.map(({ args }) => { const { cwd, query } = args as { cwd: string; query: { kind: string } }; return `${query.kind} ${cwd}`; });
  return { source, asked };
}

beforeEach(() => { vi.useFakeTimers({ now: Date.parse("2026-12-01T00:00:00Z") }); });
afterEach(() => { vi.useRealTimers(); });
const settle = () => vi.advanceTimersByTimeAsync(0);

// parity: P22-162
it("looks a folder and its branch's pull request up once before a card opens, one folder after another", async () => {
  const { source, asked } = repository();
  for (const cwd of ["/a", "/a", undefined, "/b"]) prefetchGit(source, cwd, { hasPullRequest: false });
  prefetchGit(source, "/followed", { hasPullRequest: true });
  await settle();
  expect(asked()).toEqual(["summary /a", "pullRequest /a", "summary /b", "pullRequest /b", "summary /followed"]);
  prefetchGit(source, "/a", { hasPullRequest: false });
  await settle();
  expect(asked()).toHaveLength(5);
});

it("asks again for a folder whose question got no answer, when it is asked for again", async () => {
  let isLost = true;
  const { source, asked } = repository({ summary: () => (isLost ? LOST : answered(summary())) });
  prefetchGit(source, "/a", { hasPullRequest: false });
  await settle();
  isLost = false;
  prefetchGit(source, "/a", { hasPullRequest: false });
  await settle();
  expect(asked()).toEqual(["summary /a", "summary /a", "pullRequest /a"]);
});

it("shares one question about a folder that several places ask within five seconds", async () => {
  const { source, asked } = repository();
  void folderSummary(source, "/a");
  void folderSummary(source, "/a");
  await vi.advanceTimersByTimeAsync(5_001);
  void folderSummary(source, "/a");
  expect(asked()).toHaveLength(2);
});
