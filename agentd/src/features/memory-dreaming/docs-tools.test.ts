import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkFolder, tryLinkFile } from "../../__tests__/test-links.js";
import { docsTools, type DocsToolset } from "./docs-tools.js";

const GITHUB_TOKEN = `ghp_${"B".repeat(36)}`;
let base: string;
let repo: string;
let docs: DocsToolset;
let fileLinked = false;

const run = (name: string, args: Record<string, unknown>) => docs.tools.find((tool) => tool.name === name)!.execute(args, undefined);

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "picky-docs-")));
  repo = path.join(base, "repo");
  const outside = path.join(base, "outside");
  await fs.mkdir(path.join(repo, "docs"), { recursive: true });
  await fs.mkdir(path.join(repo, "node_modules", "lib"), { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(repo, "docs", "release.md"), `# 릴리즈\n배포 규칙: 금요일 금지\n토큰 ${GITHUB_TOKEN}\n`);
  await fs.writeFile(path.join(repo, ".env"), "RULE=금요일 금지\n");
  await fs.writeFile(path.join(repo, "settings.json"), "{\"rule\": \"금요일 금지\"}\n");
  await fs.writeFile(path.join(repo, "id_rsa"), "금요일 금지\n");
  await fs.writeFile(path.join(repo, "node_modules", "lib", "README.md"), "금요일 금지\n");
  await fs.writeFile(path.join(outside, "secret.md"), "금요일 금지 outside\n");
  fileLinked = tryLinkFile(path.join(outside, "secret.md"), path.join(repo, "link.md"));
  linkFolder(outside, path.join(repo, "linked"));
  docs = (await docsTools([repo, path.join(base, "missing")]))!;
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe("docsTools", () => {
  it("searches only documentation files inside the folder, skipping dependencies and links, with secrets masked", async () => {
    const result = await run("docs_search", { pattern: "금요일" });

    expect(result.split("\n")).toEqual([`${path.join(repo, "docs", "release.md")}:2: 배포 규칙: 금요일 금지`]);
    expect(await run("docs_search", { pattern: "토큰" })).toContain("토큰 [redacted]");
    expect(docs.checked()).toBe(true);
  });

  it("reads a document, but refuses configuration files, files without an extension, and anything outside the folder", async () => {
    expect(await run("docs_read", { path: "docs/release.md", offset: 2, limit: 1 })).toBe("2: 배포 규칙: 금요일 금지\n(4 lines in total)");
    await expect(run("docs_read", { path: ".env" })).rejects.toThrow(/Only documentation files/);
    await expect(run("docs_read", { path: "settings.json" })).rejects.toThrow(/Only documentation files/);
    await expect(run("docs_read", { path: "id_rsa" })).rejects.toThrow(/Only documentation files/);
    if (fileLinked) await expect(run("docs_read", { path: "link.md" })).rejects.toThrow(/outside the folders/);
    await expect(run("docs_read", { path: "linked/secret.md" })).rejects.toThrow(/outside the folders/);
    await expect(run("docs_read", { path: path.join(base, "outside", "secret.md") })).rejects.toThrow(/outside the folders/);
    await expect(run("docs_read", { path: "../outside/secret.md" })).rejects.toThrow(/outside the folders/);
  });

  it("lists folders and documents only", async () => {
    expect(await run("docs_list", {})).toBe(`${repo}\ndocs/`);
    expect(docs.checked()).toBe(false); // listing alone is not a check
  });
});
