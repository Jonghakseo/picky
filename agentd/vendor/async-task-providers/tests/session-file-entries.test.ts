import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it } from "vitest";
import {
	appendCompletionMarker,
	appendDisplayTaskUpdate,
	readPersistedSessionSnapshot,
} from "../packages/subagent/persisted-session.js";

// The provider writes two kinds of lines into Pi session files without going through Pi. Pi reopens a session at its
// last line, so these tests reopen the file with Pi's own SessionManager and read the conversation back.

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function sessionWithOneExchange(answer = "answer") {
	const dir = await mkdtemp(join(tmpdir(), "picky-subagent-session-file-"));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));
	const session = SessionManager.create(dir, dir);
	session.appendMessage({ role: "user", content: [{ type: "text", text: "question" }], timestamp: Date.now() });
	session.appendMessage({
		role: "assistant", content: [{ type: "text", text: answer }], api: "test", provider: "test", model: "test",
		usage, stopReason: "stop", timestamp: Date.now(),
	});
	return { dir, session, file: session.getSessionFile()! };
}

const roles = (session: SessionManager) => session.buildSessionContext().messages.map((message) => message.role);

it("keeps the Pickle's conversation when a display task update is the last line of its session file", async () => {
	const { dir, file } = await sessionWithOneExchange();

	appendDisplayTaskUpdate(file, { runId: 7, task: "long task text", displayTask: "Short label", startedAt: 1 });

	const reopened = SessionManager.open(file, dir);
	expect(roles(reopened)).toEqual(["user", "assistant"]);
	// The update is still found by the code that restores a run's label from the session's entries.
	expect(reopened.getEntries()).toContainEqual(expect.objectContaining({
		type: "custom", customType: "subagent-display-task", data: expect.objectContaining({ runId: 7, displayTask: "Short label" }),
	}));
});

it("finds the entry to follow when the session's last line is far longer than one read", async () => {
	// A long tool result or an image makes one line of megabytes; multi-byte text also splits across reads.
	const { dir, file } = await sessionWithOneExchange("가나다 ".repeat(120_000));

	appendDisplayTaskUpdate(file, { runId: 7, task: "long task text", displayTask: "Short label", startedAt: 1 });

	expect(roles(SessionManager.open(file, dir))).toEqual(["user", "assistant"]);
});

it("keeps the session Pi has in memory in line with the file after a display task update", async () => {
	const { dir, session, file } = await sessionWithOneExchange();

	appendDisplayTaskUpdate(file, { runId: 7, task: "long task text", displayTask: "Short label", startedAt: 1 });
	session.appendMessage({ role: "user", content: [{ type: "text", text: "next question" }], timestamp: Date.now() });

	expect(roles(SessionManager.open(file, dir))).toEqual(["user", "assistant", "user"]);
});

it("does not create a session file Pi has not written yet", async () => {
	const dir = await mkdtemp(join(tmpdir(), "picky-subagent-session-file-"));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, "not-written-yet.jsonl");

	appendDisplayTaskUpdate(file, { runId: 7, task: "long task text", displayTask: "Short label", startedAt: 1 });

	// Pi creates the file exclusively on its first write and fails when something else made it first.
	expect(existsSync(file)).toBe(false);
});

it("lets a finished run be continued with its conversation after the completion marker", async () => {
	const { dir, file } = await sessionWithOneExchange();

	appendCompletionMarker(file, { exitCode: 0, stopReason: "stop", runtime: "pi" });

	expect(readPersistedSessionSnapshot(file)).toMatchObject({ isTerminal: true, completionMarker: { exitCode: 0, stopReason: "stop" } });
	// `subagent continue` starts Pi again on the same file.
	const continued = SessionManager.open(file, dir);
	expect(roles(continued)).toEqual(["user", "assistant"]);
	continued.appendMessage({ role: "user", content: [{ type: "text", text: "continue" }], timestamp: Date.now() });
	expect(roles(SessionManager.open(file, dir))).toEqual(["user", "assistant", "user"]);
});

it("still marks a run finished when its child never wrote a session file", async () => {
	const dir = await mkdtemp(join(tmpdir(), "picky-subagent-session-file-"));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, "child-died-early.jsonl");

	appendCompletionMarker(file, { exitCode: 1, stopReason: "error", runtime: "pi" });

	expect(readPersistedSessionSnapshot(file)).toMatchObject({ isTerminal: true, completionMarker: { exitCode: 1, stopReason: "error" } });
});
