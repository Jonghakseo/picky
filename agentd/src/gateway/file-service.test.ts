import { mkdtemp, mkdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { linkFolder, tryLinkFile } from "../__tests__/test-links.js";
import type { PickyAgentSession } from "../protocol.js";
import { describeFile, resolveReferencedFile, resolveSessionPath } from "./file-service.js";
import { rm } from "node:fs/promises";

let root: string;
let home: string;
let fileLinked = false;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "picky-files-"));
  home = join(root, "home");
  await mkdir(join(root, "cwd", "docs"), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(root, "cwd", "docs", "plan.md"), "# plan\nbody");
  await writeFile(join(root, "cwd", "secret.txt"), "not referenced");
  await writeFile(join(root, "outside.txt"), "outside the cwd");
  await writeFile(join(home, "note.md"), "home note");
  fileLinked = tryLinkFile(join(root, "outside.txt"), join(root, "cwd", "escape.txt"));
  await mkdir(join(root, "elsewhere"));
  await writeFile(join(root, "elsewhere", "far.txt"), "behind a folder link");
  linkFolder(join(root, "elsewhere"), join(root, "cwd", "linked"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The spelling the phone gets: on Windows the real one, where the temporary folder may be given in its short form (`RUNNER~1`). */
async function shown(path: string): Promise<string> {
  return process.platform === "win32" ? await realpath(path) : path;
}

function session(text: string): PickyAgentSession {
  return {
    id: "s1",
    title: "demo",
    status: "running",
    cwd: join(root, "cwd"),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [{ id: "m1", kind: "agent_text", createdAt: "2026-01-01T00:00:00Z", text }],
  } as PickyAgentSession;
}

describe("path resolution mirrors the HUD link handler", () => {
  it("expands ~, joins relative paths onto cwd and standardizes", () => {
    const from = (raw: string, cwd?: string) => resolveSessionPath(raw, cwd, "/Users/me", "darwin");
    expect(from("~/note.md", "/work")).toBe("/Users/me/note.md");
    expect(from("docs/../docs/plan.md", "/work")).toBe("/work/docs/plan.md");
    expect(from("/abs/path")).toBe("/abs/path");
    expect(from("relative.md")).toBeUndefined();
  });

  it("does the same on Windows, for either slash and for a path Git Bash printed", () => {
    const from = (raw: string, cwd?: string) => resolveSessionPath(raw, cwd, "C:\\Users\\me", "win32");
    expect(from("~\\note.md", "C:\\work")).toBe("C:\\Users\\me\\note.md");
    expect(from("docs/../docs/plan.md", "~/work")).toBe("C:\\Users\\me\\work\\docs\\plan.md");
    expect(from("/c/work/plan.md")).toBe("C:\\work\\plan.md");
    expect(from("relative.md")).toBeUndefined();
  });
});

describe("only referenced files are readable", () => {
  it("allows a file the conversation linked", async () => {
    const result = await resolveReferencedFile("docs/plan.md", { session: session("see [plan](docs/plan.md)"), home });
    expect(result).toEqual({ ok: true, path: await shown(join(root, "cwd", "docs", "plan.md")) });
  });

  it("rejects a sibling file the conversation never mentioned", async () => {
    const result = await resolveReferencedFile("secret.txt", { session: session("see [plan](docs/plan.md)"), home });
    expect(result).toEqual({ ok: false, reason: "notReferenced" });
  });

  it("rejects `..` traversal out of the working directory", async () => {
    const result = await resolveReferencedFile("../outside.txt", { session: session("see [plan](docs/plan.md)"), home });
    expect(result).toEqual({ ok: false, reason: "notReferenced" });
  });

  it("rejects a symlink inside cwd that escapes to an unreferenced file", async (context) => {
    if (!fileLinked) context.skip();
    const result = await resolveReferencedFile("escape.txt", { session: session("see [plan](docs/plan.md)"), home });
    expect(result).toEqual({ ok: false, reason: "notReferenced" });
  });

  it("resolves a referenced symlink to its target, so both names open the same file", async (context) => {
    if (!fileLinked) context.skip();
    const result = await resolveReferencedFile("escape.txt", { session: session("see [escape](escape.txt)"), home });
    expect(result).toEqual({ ok: true, path: await shown(join(root, "outside.txt")) });
  });

  it("applies both rules to a file behind a linked folder", async () => {
    const open = (text: string) => resolveReferencedFile("linked/far.txt", { session: session(text), home });
    expect(await open("see [plan](docs/plan.md)")).toEqual({ ok: false, reason: "notReferenced" });
    expect(await open("see [far](linked/far.txt)")).toEqual({ ok: true, path: await shown(join(root, "elsewhere", "far.txt")) });
  });

  it("reports a missing file instead of leaking whether it is referenced", async () => {
    const result = await resolveReferencedFile("docs/gone.md", { session: session("see [gone](docs/gone.md)"), home });
    expect(result).toEqual({ ok: false, reason: "missing" });
  });
});

describe("file description", () => {
  it("classifies markdown and returns its text", async () => {
    const description = await describeFile(join(root, "cwd", "docs", "plan.md"));
    expect(description.kind).toBe("markdown");
    expect(description.name).toBe("plan.md");
    expect(description.text).toContain("# plan");
    expect(description.truncated).toBe(false);
  });

  it("classifies a PNG by its magic bytes, not its name", async () => {
    const png = join(root, "cwd", "not-an-image.txt");
    await writeFile(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
    expect((await describeFile(png)).kind).toBe("image");
  });
});
