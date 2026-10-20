import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionInputUnavailableError } from "./domain/session-input-errors.js";
import { RuntimeWorkingDirectoryMissingError } from "./domain/working-directory.js";
import type { PickyAgentSession } from "./protocol.js";
import { MockRuntime, MockRuntimeSession } from "./runtime/mock-runtime.js";
import type { AgentRuntime, RuntimeCreateOptions } from "./runtime/types.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

type Commit = { commitSession(id: string, build: (current: PickyAgentSession) => PickyAgentSession): Promise<unknown> };

/**
 * A finished Pickle whose working folder was deleted while Picky was not running (for example a
 * git worktree removed after its PR merged). The daemon restarts with only the stored session.
 */
async function pickleWithDeletedFolder() {
  const root = await mkdtemp(join(tmpdir(), "picky-missing-cwd-")); roots.push(root);
  const storeDir = join(root, "store");
  const workDir = join(root, "worktree");
  const otherDir = join(root, "product");
  await mkdir(workDir); await mkdir(otherDir);
  const piSessionFilePath = join(root, "pi-session.jsonl");
  await writeFile(piSessionFilePath, `${JSON.stringify({ type: "session", version: 3, id: "pi-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: workDir })}\n`);
  const store = new SessionStore(storeDir);
  const first = new SessionSupervisor({ create: new MockRuntime().create, prewarm: async () => new MockRuntimeSession("session-1") }, store, { sessionIdFactory: () => "session-1" });
  await first.load();
  await first.createEmptyPickleSession({ id: "context-1", source: "text", capturedAt: new Date().toISOString(), cwd: workDir, screenshots: [], inkMarks: [], warnings: [] });
  await (first as unknown as Commit).commitSession("session-1", (current) => ({ ...current, status: "completed", piSessionFilePath }));
  await rm(workDir, { recursive: true });

  const resumes: Array<{ cwd?: string }> = [];
  const handles: MockRuntimeSession[] = [];
  const runtime: AgentRuntime = {
    create: new MockRuntime().create,
    // Mirrors PiSdkRuntime: a session cannot resume in a folder that does not exist.
    resume: async (_file: string, options: RuntimeCreateOptions) => {
      resumes.push({ cwd: options.cwd });
      if (options.cwd && !(await stat(options.cwd).then((entry) => entry.isDirectory(), () => false))) throw new RuntimeWorkingDirectoryMissingError(options.cwd);
      const handle = new MockRuntimeSession("session-1");
      handles.push(handle);
      return handle;
    },
  };
  const supervisor = new SessionSupervisor(runtime, store, { sessionIdFactory: () => "session-other" });
  await supervisor.load();
  return { supervisor, store, workDir, otherDir, resumes, handles, session: () => supervisor.get("session-1")! };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try { await promise; } catch (error) { return error; }
  throw new Error("Expected the promise to reject");
}

describe("continuing a Pickle whose working folder was deleted", () => {
  it("rejects input with a folder-missing code and stops retrying the refused resume", async () => {
    const f = await pickleWithDeletedFolder();

    const error = await rejection(f.supervisor.followUp("session-1", "가이드 어디 있어?"));
    await f.supervisor.listSlashCommands("session-1");
    const again = await rejection(f.supervisor.followUp("session-1", "가이드 어디 있어?"));

    expect(error).toBeInstanceOf(SessionInputUnavailableError);
    expect(error).toMatchObject({ code: "workingDirectoryMissing" });
    expect((error as Error).message).toContain(f.workDir);
    expect(again).toMatchObject({ code: "workingDirectoryMissing" });
    // One refusal is enough; HUD reads and later input do not resume again.
    expect(f.resumes).toEqual([{ cwd: f.workDir }]);
    // The card keeps its finished state; only the message was refused.
    expect(f.session().status).toBe("completed");
  });

  it("recreates the folder empty, resumes there, and tells the model once without showing it to the user", async () => {
    const f = await pickleWithDeletedFolder();

    await f.supervisor.workingDirectoryRecovery.recover("session-1");

    expect((await stat(f.workDir)).isDirectory()).toBe(true);
    expect(f.resumes).toEqual([{ cwd: f.workDir }]);
    expect(f.session().messages?.at(-1)).toMatchObject({ kind: "system", presentation: { code: "workingDirectoryRecreated", params: { detail: f.workDir } } });

    const followUp = vi.spyOn(f.handles[0]!, "followUp");
    await f.supervisor.followUp("session-1", "가이드 어디 있어?");
    await f.supervisor.followUp("session-1", "그리고?");

    const [first, second] = followUp.mock.calls.map(([prompt]) => prompt.text);
    expect(first).toContain("## Picky notice");
    expect(first).toContain("recreated it as an empty folder");
    expect(first).toContain("## User follow-up\n\n가이드 어디 있어?");
    expect(second).toBe("그리고?");
    // Pi echoes the prompt it received; the bubble must show only what the user typed.
    f.handles[0]!.emit({ type: "input_delivery", role: "user", text: first!, originatedBy: "user", queueKind: "followUp" });
    f.handles[0]!.emit({ type: "input_delivery", role: "user", text: second!, originatedBy: "user", queueKind: "followUp" });
    await vi.waitFor(() => expect(f.session().messages?.filter((message) => message.kind === "user_text").map((message) => message.text)).toEqual(["가이드 어디 있어?", "그리고?"]));
  });

  it("moves the Pickle to an existing folder and resumes it there", async () => {
    const f = await pickleWithDeletedFolder();

    await f.supervisor.workingDirectoryRecovery.recover("session-1", f.otherDir);

    expect(f.session().cwd).toBe(f.otherDir);
    expect((await f.store.loadReadOnly("session-1"))?.cwd).toBe(f.otherDir);
    expect(f.resumes).toEqual([{ cwd: f.otherDir }]);
    await expect(stat(f.workDir)).rejects.toThrow();
    expect(f.session().messages?.at(-1)).toMatchObject({ kind: "system", presentation: { code: "workingDirectoryMoved", params: { detail: f.otherDir } } });
  });

  it("settles on one folder when a recreate and a move arrive together", async () => {
    const f = await pickleWithDeletedFolder();

    const [recreate, move] = await Promise.allSettled([
      f.supervisor.workingDirectoryRecovery.recover("session-1"),
      f.supervisor.workingDirectoryRecovery.recover("session-1", f.otherDir),
    ]);

    expect(recreate.status).toBe("fulfilled");
    expect(move).toMatchObject({ status: "rejected", reason: { message: expect.stringContaining("available again") } });

    // The recreate ran first and attached the runtime there; the move then refuses to swap
    // the folder under a running runtime, so the stored folder and the resume agree.
    expect(f.session().cwd).toBe(f.workDir);
    expect((await f.store.loadReadOnly("session-1"))?.cwd).toBe(f.workDir);
    expect(f.resumes).toEqual([{ cwd: f.workDir }]);
  });

  it("refuses a folder that does not exist and keeps the stored folder", async () => {
    const f = await pickleWithDeletedFolder();

    await expect(f.supervisor.workingDirectoryRecovery.recover("session-1", join(f.otherDir, "gone"))).rejects.toThrow("Folder does not exist");

    expect(f.session().cwd).toBe(f.workDir);
    expect(f.resumes).toEqual([]);
  });
});
