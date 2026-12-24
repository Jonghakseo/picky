// Test support: builds the temporary repositories of contracts/repository/scenarios/ and turns the
// service's answers into the form the scenario files record.
//
// The only builder now. The recorded answers were made from the Swift side,
// PickyTests/PickyRepositoryScenarioOracleTests.swift, which built the same repositories (pinned
// config, fake clock, placeholders) and replayed them against the Swift git code; both were
// deleted in step 3a-3c. contracts/repository/README.md is the format.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { toForwardSlashes } from "../../../platform/paths.js";
import { windowsSystemProgram } from "../../../platform/spawn.js";
import { canonicalJson } from "../repository-document.js";
import type { RepositoryQuery } from "../repository-types.js";

/** A recorded question: what a client asks before it adds the facts its probe answered. */
export type ScenarioQuestion = RepositoryQuery extends infer Query ? (Query extends unknown ? Omit<Query, "repository"> : never) : never;

export interface ScenarioStep {
  op?: string;
  query?: Record<string, unknown>;
  cwd?: string;
  digest?: boolean;
  expect?: Record<string, unknown>;
  /** `process.platform` values this step applies to; absent means every platform (README, "Platform-specific steps"). */
  platforms?: string[];
  note?: string;
  knownIssue?: string;
  [field: string]: unknown;
}

export interface ScenarioFile {
  description?: string;
  platforms?: string[];
  repository?: "repository" | "plain" | "none";
  folderName?: string;
  steps: ScenarioStep[];
}

const CLOCK_START = 1_700_000_000;

/** Settings that change diff, status, or log output, pinned so a developer's own git configuration cannot change an answer. */
const PINNED_CONFIG: ReadonlyArray<readonly [string, string]> = [
  ["user.name", "Picky Fixture"], ["user.email", "fixture@example.com"],
  ["commit.gpgsign", "false"], ["tag.gpgsign", "false"],
  ["core.hooksPath", "/dev/null"], ["core.autocrlf", "false"], ["core.safecrlf", "false"],
  ["core.eol", "lf"], ["core.quotePath", "true"], ["core.abbrev", "7"],
  ["core.fsmonitor", "false"], ["core.untrackedCache", "false"],
  ["core.excludesFile", "/dev/null"], ["core.attributesFile", "/dev/null"],
  ["core.precomposeUnicode", "true"], ["core.filemode", process.platform === "win32" ? "false" : "true"], ["core.symlinks", "true"],
  ["diff.noprefix", "false"], ["diff.mnemonicPrefix", "false"], ["diff.renames", "true"],
  ["diff.algorithm", "myers"], ["diff.context", "3"], ["diff.interHunkContext", "0"],
  ["diff.indentHeuristic", "true"], ["diff.relative", "false"], ["diff.ignoreSubmodules", "none"],
  ["diff.submodule", "short"], ["diff.wsErrorHighlight", "none"],
  ["status.showUntrackedFiles", "normal"], ["status.branch", "false"], ["status.short", "false"],
  ["log.showSignature", "false"], ["log.showRoot", "true"], ["log.follow", "false"],
  ["log.decorate", "no"], ["log.abbrevCommit", "false"],
  ["color.ui", "never"], ["gc.auto", "0"], ["advice.detachedHead", "false"],
];

/** The settings as git's own file holds them. Written at once: a `git config` for each took several seconds per repository on Windows. */
const PINNED_CONFIG_TEXT = PINNED_CONFIG.map(([key, value]) => {
  const dot = key.indexOf(".");
  return `[${key.slice(0, dot)}]\n\t${key.slice(dot + 1)} = ${value}\n`;
}).join("");

/**
 * Removes git's repository-local environment variables (`git rev-parse --local-env-vars`) from
 * `process.env`, as `.githooks/pre-push` does. Inside a hook or a linked worktree `GIT_DIR` points
 * at this repository, and every temporary repository a test makes would otherwise be this one.
 */
export function clearGitLocalEnvironment(): void {
  const withoutGitVariables = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const names = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8", env: withoutGitVariables })
    .split("\n")
    .filter((name) => name !== "");
  for (const name of names) Reflect.deleteProperty(process.env, name);
}

export class ScenarioWorkspace {
  readonly parent: string;
  readonly root: string;
  private readonly emptyConfig: string;
  private readonly labels = new Map<string, { hash: string; short: string }>();
  private clock = CLOCK_START;

  constructor(private readonly scenario: ScenarioFile) {
    // realpath so Git's top level and the paths in the answers read the same as the paths built here.
    this.parent = realpathSync.native(mkdtempSync(path.join(tmpdir(), "picky-repository-scenario-")));
    this.root = path.join(this.parent, scenario.folderName ?? "work");
    this.emptyConfig = path.join(this.parent, ".empty-gitconfig");
    writeFileSync(this.emptyConfig, "");
  }

  /** The build steps of the scenario, in order (for tests that make their own small repository). */
  scenarioSteps(): ScenarioStep[] {
    return this.scenario.steps;
  }

  cleanUp(): void {
    // Worktrees and clones live inside `parent`, so removing it removes them too.
    rmSync(this.parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  /** Creates the repository folder the scenario asks for. */
  prepare(): void {
    switch (this.scenario.repository ?? "repository") {
      case "none":
        return;
      case "plain":
        mkdirSync(this.root, { recursive: true });
        return;
      case "repository":
        mkdirSync(this.root, { recursive: true });
        this.git(["init", "-q", "-b", "main"], this.root);
        appendFileSync(path.join(this.root, ".git", "config"), PINNED_CONFIG_TEXT);
    }
  }

  // MARK: Build steps

  perform(step: ScenarioStep, index: number): void {
    const op = step.op ?? "";
    if (op === "git" || op === "commit") this.performGit(step, op);
    else this.performFileOp(step, index, op);
  }

  private performGit(step: ScenarioStep, op: "git" | "commit"): void {
    const directory = typeof step.in === "string" ? this.resolve(step.in) : this.root;
    this.clock += 60;
    if (op === "git") {
      this.git((step.args as string[]).map((argument) => this.substitute(argument)), directory);
    } else {
      this.git(["add", "-A"], directory);
      this.git(["commit", "-q", "--allow-empty", "-m", typeof step.message === "string" ? step.message : "commit"], directory);
    }
    this.label(step, directory);
  }

  private performFileOp(step: ScenarioStep, index: number, op: string): void {
    switch (op) {
      case "write":
        this.writeFile(this.resolve(requireText(step.path, index, "path")), step);
        return;
      case "generate": {
        const size = Number(step.bytes);
        const pattern = Buffer.from(typeof step.line === "string" ? step.line : "0123456789abcdef\n");
        const bytes = Buffer.alloc(size);
        for (let position = 0; position < size; position += 1) bytes[position] = pattern[position % pattern.length] as number;
        this.writeBytes(this.resolve(requireText(step.path, index, "path")), bytes);
        return;
      }
      case "writeMany": {
        const pattern = requireText(step.pattern, index, "pattern");
        const text = Buffer.from(typeof step.text === "string" ? step.text : "x\n");
        for (let number = 0; number < Number(step.count); number += 1) {
          this.writeBytes(this.resolve(pattern.replace(/%0?(\d*)d/, (_, width: string) => String(number).padStart(Number(width || 0), "0"))), text);
        }
        return;
      }
      case "symlink": {
        const link = this.resolve(requireText(step.path, index, "path"));
        mkdirSync(path.dirname(link), { recursive: true });
        symlinkSync(this.substitute(requireText(step.target, index, "target")), link);
        return;
      }
      case "chmod":
        this.changeMode(requireText(step.path, index, "path"), Number.parseInt(requireText(step.mode, index, "mode"), 8));
        return;
      case "hide":
        // macOS only: the hidden flag (UF_HIDDEN) that `~/Library` has. Steps that use it carry `platforms: ["darwin"]`.
        execFileSync("chflags", ["hidden", this.resolve(requireText(step.path, index, "path"))]);
        return;
      case "mkdir":
        mkdirSync(this.resolve(requireText(step.path, index, "path")), { recursive: true });
        return;
      case "remove":
        rmSync(this.resolve(requireText(step.path, index, "path")), { recursive: true });
        return;
      case "rename": {
        const to = this.resolve(requireText(step.to, index, "to"));
        mkdirSync(path.dirname(to), { recursive: true });
        renameSync(this.resolve(requireText(step.from, index, "from")), to);
        return;
      }
      default:
        throw new Error(`step ${index} has no known op: ${op}`);
    }
  }

  /**
   * NTFS has no mode bits, but both changes the scenarios make have their Windows form: the execute bit is recorded in Git's index (what
   * a Windows user runs, and what `core.filemode=false` reads), and a file nobody may read has an access rule that denies it.
   */
  private changeMode(file: string, mode: number): void {
    const target = this.resolve(file);
    if (process.platform !== "win32") chmodSync(target, mode);
    else if (mode === 0) execFileSync(windowsSystemProgram("icacls.exe"), [target, "/deny", "*S-1-1-0:(RD)"], { stdio: "ignore" });
    else this.git(["update-index", `--chmod=${(mode & 0o100) === 0 ? "-x" : "+x"}`, "--", file], this.root);
  }

  private writeFile(file: string, step: ScenarioStep): void {
    this.writeBytes(file, typeof step.base64 === "string" ? Buffer.from(step.base64, "base64") : Buffer.from(typeof step.text === "string" ? step.text : ""));
  }

  private writeBytes(file: string, bytes: Uint8Array): void {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }

  private label(step: ScenarioStep, directory: string): void {
    if (typeof step.label !== "string") return;
    const hash = this.git(["rev-parse", "HEAD"], directory).trim();
    const short = this.git(["rev-parse", "--short", "HEAD"], directory).trim();
    this.labels.set(step.label, { hash, short });
  }

  /** A path in a step: absolute after placeholder substitution, or relative to the repository root. */
  resolve(text: string): string {
    const substituted = this.substitute(text);
    return path.isAbsolute(substituted) ? substituted : path.join(this.root, substituted);
  }

  substitute(text: string): string {
    let result = text
      .replaceAll("$ROOT", this.root)
      .replaceAll("$ORIGIN", path.join(this.parent, "origin.git"))
      .replaceAll("$PARENT", this.parent);
    const labels = [...this.labels].sort(([left], [right]) => right.length - left.length);
    for (const [label, value] of labels) {
      result = result.replaceAll(`$${label}:short`, value.short).replaceAll(`$${label}`, value.hash);
    }
    return result;
  }

  /** Runs git for building: no inherited `GIT_*`, no global or system config, a fixed identity and clock. */
  git(args: readonly string[], directory: string): string {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!key.startsWith("GIT_")) env[key] = value;
    }
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: this.emptyConfig,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Picky Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Picky Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com",
      GIT_AUTHOR_DATE: `${this.clock} +0000`,
      GIT_COMMITTER_DATE: `${this.clock} +0000`,
    });
    const result = spawnSync("git", args, { cwd: directory, env, maxBuffer: 256 * 1024 * 1024 });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr?.toString() ?? result.error?.message ?? ""}`);
    }
    return result.stdout.toString("utf8");
  }

  // MARK: Queries

  /** The folder a query step asks about. */
  cwdFor(step: ScenarioStep): string {
    return step.cwd === undefined || step.cwd === "" ? this.root : this.resolve(step.cwd);
  }

  /** The query with the placeholders in its hashes replaced. Paths and branch names stay as written. */
  queryFor(step: ScenarioStep): ScenarioQuestion {
    const query = JSON.parse(JSON.stringify(step.query)) as Record<string, unknown>;
    const substituteHashes = (holder: Record<string, unknown> | undefined): void => {
      if (!holder) return;
      for (const key of ["hash", "from", "to"]) {
        if (typeof holder[key] === "string") holder[key] = this.substitute(holder[key]);
      }
    };
    substituteHashes(query.scope as Record<string, unknown> | undefined);
    substituteHashes(query.revision as Record<string, unknown> | undefined);
    return query as ScenarioQuestion;
  }

  /**
   * An answer in the form the scenario files record: no error messages, diff files and file lists in
   * byte order of the path, `lines` digested when asked, this run's paths and hashes as placeholders.
   */
  recordable(answer: unknown, digest: boolean): unknown {
    let value = withoutErrorMessages(answer);
    value = bytewiseOrdered(value);
    if (digest) value = digestLines(value);
    return this.placeholders(value);
  }

  private placeholders(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => this.placeholders(item));
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, this.placeholders(member)]));
    }
    if (typeof value !== "string") return value;
    for (const [label, hashes] of this.labels) {
      if (value === hashes.hash) return `$${label}`;
      if (value === hashes.short) return `$${label}:short`;
    }
    const replaced = value.replaceAll(this.root, "$ROOT").replaceAll(this.parent, "$PARENT");
    // A path in an answer is the platform's own; the recorded one has `/`.
    return replaced !== value && path.isAbsolute(value) ? toForwardSlashes(replaced) : replaced;
  }
}

function requireText(value: unknown, index: number, field: string): string {
  if (typeof value !== "string") throw new Error(`step ${index}: ${field} is missing`);
  return value;
}

/** The scenario files record error codes only; the message text is not part of the contract. */
function withoutErrorMessages(answer: unknown): unknown {
  if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return answer;
  const record = { ...(answer as Record<string, unknown>) };
  const error = record.error;
  if (error !== null && typeof error === "object") record.error = { code: (error as { code: unknown }).code };
  return record;
}

function bytewiseCompare(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

/** Diff files and file listings by the bytes of their paths, an order no locale changes (README, "Where the Swift model reorders"). */
function bytewiseOrdered(answer: unknown): unknown {
  if (answer === null || typeof answer !== "object") return answer;
  const record = { ...(answer as Record<string, unknown>) };
  if (record.kind === "diff" && Array.isArray(record.files)) {
    record.files = [...(record.files as Array<{ path: string }>)].sort((left, right) => bytewiseCompare(left.path, right.path));
  }
  if (record.kind === "files" && Array.isArray(record.paths)) {
    record.paths = [...(record.paths as string[])].sort(bytewiseCompare);
  }
  return record;
}

/** Replaces each `lines` array by its count and a SHA-256 of the lines joined with "\n". */
function digestLines(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(digestLines);
  if (value === null || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    if (key === "lines" && Array.isArray(member) && member.every((line) => typeof line === "string")) {
      const lines = member as string[];
      result[key] = { count: lines.length, sha256: createHash("sha256").update(lines.join("\n")).digest("hex") };
    } else {
      result[key] = digestLines(member);
    }
  }
  return result;
}

/** Whether a step (or a whole scenario) applies on this platform. */
export function appliesHere(holder: { platforms?: string[] }, platform: string = process.platform): boolean {
  return holder.platforms === undefined || holder.platforms.includes(platform);
}

/** Characters no Windows file name can hold, `\\` included: there it separates names. */
const WINDOWS_REFUSED_IN_NAME = /["<>|?*:\\\u0000-\u001f]/;

/** Whether this process may create symbolic links: on Windows that takes Developer Mode or an administrator. */
export function canCreateSymlinks(): boolean {
  const folder = mkdtempSync(path.join(tmpdir(), "picky-symlink-check-"));
  try {
    symlinkSync("target", path.join(folder, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Why this machine's file system cannot hold what a build step makes, or undefined when it can. The questions after such a step are not asked. */
export function notExpressibleHere(step: ScenarioStep, here: { platform: string; symlinks: boolean }): string | undefined {
  if (here.platform !== "win32" || step.op === undefined) return undefined;
  for (const field of ["path", "from", "to", "pattern"]) {
    const name = step[field];
    if (typeof name === "string" && WINDOWS_REFUSED_IN_NAME.test(name)) return `Windows has no file named ${JSON.stringify(name)}`;
  }
  if (step.op === "symlink" && !here.symlinks) return "this Windows user may not create symbolic links";
  return undefined;
}

/**
 * What two answers are compared by: key order does not matter, array order does, and file paths
 * compare after NFC normalization (README, "Paths compare after NFC"): Foundation's folder walk
 * returns decomposed (NFD) names where Node returns the stored form, and APFS treats both as one
 * name. Only the comparison changes; answers stay as each side produced them.
 */
export function comparable(value: unknown): string {
  return canonicalJson(pathsInNfc(value));
}

function pathsInNfc(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const record = { ...(value as Record<string, unknown>) };
  if (record.kind === "files" && Array.isArray(record.paths)) {
    record.paths = (record.paths as string[]).map((entry) => entry.normalize("NFC")).sort(bytewiseCompare);
  }
  if (record.kind === "diff" && Array.isArray(record.files)) {
    record.files = (record.files as Array<Record<string, unknown>>)
      .map((file) => ({
        ...file,
        path: typeof file.path === "string" ? file.path.normalize("NFC") : file.path,
        ...(typeof file.previousPath === "string" ? { previousPath: file.previousPath.normalize("NFC") } : {}),
      }))
      .sort((left, right) => bytewiseCompare(String(left.path), String(right.path)));
  }
  return record;
}

export function readScenario(file: string): ScenarioFile {
  return JSON.parse(readFileSync(file, "utf8")) as ScenarioFile;
}
