import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openPiSessionForResume } from "./pi-session-resume.js";

const ID = "01a1cd8c-bfce-7226-8c7f-ad6e90cc69b7";
const dirs: string[] = [];

async function sessionPath(): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), "picky-pi-session-resume-"));
  dirs.push(dir);
  return { dir, path: join(dir, `2026-11-12T02-18-35-855Z_${ID}.jsonl`) };
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("openPiSessionForResume", () => {
  it("keeps the Pi session id and path of a session whose file Pi never wrote", async () => {
    const { dir, path } = await sessionPath();

    const manager = openPiSessionForResume(path, dir);

    expect(manager.getSessionId()).toBe(ID);
    expect(manager.getSessionFile()).toBe(path);
    // A second resume (another restart before the first turn) reads the same id back.
    expect(openPiSessionForResume(path, dir).getSessionId()).toBe(ID);
  });

  it("keeps the id of an empty session file", async () => {
    const { dir, path } = await sessionPath();
    await writeFile(path, "");

    expect(openPiSessionForResume(path, dir).getSessionId()).toBe(ID);
  });

  it("reads a written session file's own id", async () => {
    const { dir, path } = await sessionPath();
    const written = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await writeFile(path, `${JSON.stringify({ type: "session", version: 3, id: written, timestamp: "2026-01-01T00:00:00.000Z", cwd: dir })}\n`);

    expect(openPiSessionForResume(path, dir).getSessionId()).toBe(written);
  });
});
