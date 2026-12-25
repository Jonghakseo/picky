import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../__tests__/test-dir.js";
import { DEFAULT_WORKSPACE_AGENTS_MARKDOWN } from "./default-workspace-agents.js";
import { seedDefaultWorkspace } from "./default-workspace.js";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
let supportDir: string;
const agentsFile = () => join(supportDir, "Workspace", "AGENTS.md");

beforeEach(() => { supportDir = mkdtempSync(join(tmpdir(), "picky-workspace-")); });
afterEach(() => removeTestDir(supportDir));

describe("the default workspace", () => {
  // parity: P21-008, P19-194, P19-195
  it("is made with a starter AGENTS.md, which stays as the user leaves it", () => {
    seedDefaultWorkspace(supportDir);
    rmSync(agentsFile());
    // Deleted, the default comes back with the next start.
    seedDefaultWorkspace(supportDir);
    expect(readFileSync(agentsFile(), "utf8")).toBe(DEFAULT_WORKSPACE_AGENTS_MARKDOWN);
    expect(readdirSync(join(supportDir, "Workspace"))).toEqual(["AGENTS.md"]);
    for (const own of ["# my own\n", `${DEFAULT_WORKSPACE_AGENTS_MARKDOWN}!`, ""]) {
      writeFileSync(agentsFile(), own);
      seedDefaultWorkspace(supportDir);
      expect(readFileSync(agentsFile(), "utf8")).toBe(own);
    }
  });

  // parity: P21-008, P19-196
  it("gets the current text in place of a complete one an earlier release wrote, but not of an edited one", () => {
    const fixtures = join(repository, "PickyTests", "Fixtures", "Workspace");
    const earlier = readdirSync(fixtures).filter((name) => name.endsWith(".md"));
    expect(earlier).toHaveLength(8);
    mkdirSync(join(supportDir, "Workspace"));
    for (const name of earlier) {
      const text = readFileSync(join(fixtures, name), "utf8");
      writeFileSync(agentsFile(), text);
      seedDefaultWorkspace(supportDir);
      expect(readFileSync(agentsFile(), "utf8"), name).toBe(DEFAULT_WORKSPACE_AGENTS_MARKDOWN);
      writeFileSync(agentsFile(), `${text}!`);
      seedDefaultWorkspace(supportDir);
      expect(readFileSync(agentsFile(), "utf8"), name).toBe(`${text}!`);
    }
  });

  it("starts with the same text as the Mac app's", () => {
    const swift = readFileSync(join(repository, "Picky", "App", "PickyWorkspaceSeeder.swift"), "utf8");
    const literal = swift.split('static let defaultAgentsMarkdown: String = """\n')[1]!.split('\n    """')[0]!;
    expect(DEFAULT_WORKSPACE_AGENTS_MARKDOWN).toBe(literal.replaceAll(/^ {4}/gm, ""));
  });

  it("does not stop Picky from starting when it cannot be made", () => {
    writeFileSync(join(supportDir, "Workspace"), "a file where the folder belongs");
    const events: string[] = [];
    seedDefaultWorkspace(supportDir, (event) => events.push(event));
    expect(events).toEqual(["default workspace not written"]);
    expect(existsSync(agentsFile())).toBe(false);
  });
});
