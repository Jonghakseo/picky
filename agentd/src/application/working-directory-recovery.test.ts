import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeWorkingDirectoryMissingError } from "../domain/working-directory.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RuntimeSessionHandle } from "../runtime/types.js";
import { WorkingDirectoryRecovery } from "./working-directory-recovery.js";

const ID = "session-restore";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe("the folder an explicit restore recreated", () => {
  it("is taken back only after a recovery the user started meanwhile has finished attaching", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-restore-recreate-")); roots.push(root);
    const gone = join(root, "worktree-deleted");
    const session = { id: ID, cwd: gone, status: "completed", logs: [] } as unknown as PickyAgentSession;
    let release!: () => void;
    const attaching = new Promise<void>((resolve) => { release = resolve; });
    let attachStarted!: () => void;
    const started = new Promise<void>((resolve) => { attachStarted = resolve; });
    const recovery = new WorkingDirectoryRecovery({
      session: () => session, isPickle: () => true, appendLog: async () => {}, attachedHandle: () => undefined, patch: async () => {},
      attachRuntime: async () => { attachStarted(); await attaching; return {} as RuntimeSessionHandle; },
      recordSystemMessage: async () => {},
    });
    recovery.noteResumeFailure(ID, new RuntimeWorkingDirectoryMissingError(gone));
    const recreation = await recovery.recreateForRestore(ID);
    expect(existsSync(gone)).toBe(true);

    const recovering = recovery.recover(ID);
    await started;
    const discarding = recreation!.discard();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(existsSync(gone)).toBe(true);

    release();
    await Promise.all([recovering, discarding]);
    expect(existsSync(gone)).toBe(false);
  });
});
