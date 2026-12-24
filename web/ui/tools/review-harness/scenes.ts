/** What the harness shows: the reference pictures' review, the Host's recorded diffs, and generated large ones. */
import { diffFromDocument } from "../../src/review/model/documents";
import type { ReviewCommit } from "../../src/review/model/documents";
import type { FileContent, ReviewComment, ReviewDiff, ReviewRepository, ReviewScope } from "../../src/review/model/types";
import { EMPTY_TREE, lineAnchor, scopeKey } from "../../src/review/model/types";

declare const __RECORDED_DIFFS__: { scenario: string; scope: ReviewScope; document: DiffDocument }[];
type DiffDocument = Parameters<typeof diffFromDocument>[0];
type FileDocument = DiffDocument["files"][number];

export interface Scene {
  readonly repository?: ReviewRepository;
  /** By `scopeKey`. A scope without an entry shows no change. */
  readonly diffs: ReadonlyMap<string, ReviewDiff>;
  readonly scope: ReviewScope;
  readonly commits: readonly ReviewCommit[];
  readonly listing: readonly string[];
  readonly files: ReadonlyMap<string, FileContent>;
  readonly comments: readonly ReviewComment[];
  readonly viewed: readonly string[];
  readonly overallNote: string;
}

const file = (path: string, hunks: FileDocument["hunks"], more: Partial<FileDocument> = {}): FileDocument =>
  ({ path, status: "modified", isBinary: false, isTruncated: false, isUnreadable: false, hunks, additions: 0, deletions: 0, ...more });
const repository: ReviewRepository = { root: "/work/shop", isGitRepository: true, branchName: "fix/login-tests", baseRef: "origin/main", baseCommit: "base" };
const HEAD = "9d2e7f1c0ffee";
const HOUR = 3_600;
const commit = (hash: string, subject: string, hoursAgo: number, additions: number, deletions: number, isInBase = false): ReviewCommit =>
  ({ hash, shortHash: hash.slice(0, 7), subject, author: "Kim", date: Date.now() / 1000 - hoursAgo * HOUR - 5, isInBase, filesChanged: 1, additions, deletions });

/** `Fx` of the references' ReviewViewerMockup.swift. */
const LOGIN = [
  "import { expect, test } from \"@playwright/test\";", "", "test.describe(\"login\", () => {", ...Array.from({ length: 11 }, (_, index) => `  // step ${index + 1}`),
  "test(\"signs in with email and password\", async ({ page }) => {",
];
const reference: DiffDocument = {
  kind: "diff", oldSideCommit: HEAD, files: [
    file("src/auth/session.ts", [{
      header: "@@ -2,5 +2,6 @@", oldStart: 2, newStart: 2, lines: [
        ' import type { Request, Response } from "express";', ' import { store } from "./store";', " ", '-export const SESSION_COOKIE = "sid";', '+export const SESSION_COOKIE = "shop_sid";', "+const ONE_WEEK_SECONDS = 7 * 24 * 60 * 60;", " ",
      ],
    }]),
    file("tests/e2e/login.spec.ts", [{
      header: '@@ -16,8 +16,8 @@ test("signs in with email and password", async ({ page }) => {', oldStart: 16, newStart: 16, lines: [
        '   await page.getByLabel("Email").fill("you@example.com");', '   await page.getByLabel("Password").fill("correct-horse");', '   await page.getByRole("button", { name: "Sign in" }).click();', " ",
        '-  const cookie = (await page.context().cookies()).find((c) => c.name === "sid");', '+  const cookie = (await page.context().cookies()).find((c) => c.name === "shop_sid");',
        "   expect(cookie?.httpOnly).toBe(true);", '   await expect(page).toHaveURL("/account");', " });",
      ],
    }]),
    file("tests/fixtures/session.ts", [{
      header: "@@ -1,5 +1,5 @@", oldStart: 1, newStart: 1, lines: [
        ' import { createSession } from "../../src/auth/session";', " ", '-export const SESSION_COOKIE = "sid";', '+export const SESSION_COOKIE = "shop_sid";', " ", " export async function signedInCookie(userId: string) {",
      ],
    }]),
  ],
};
const note = "쿠키 이름을 바꾼 이유와, 이미 로그인한 사용자가 한 번 더 로그인해야 한다는 점을 PR 설명에도 적어 주세요. 테스트 이름도 새 쿠키 이름에 맞춰 주세요.";
const comments: ReviewComment[] = [
  { id: "login", anchor: lineAnchor({ path: "tests/e2e/login.spec.ts", side: "new", startLine: 20, endLine: 20 }), excerpt: "", text: "여기도 문자열 대신 SESSION_COOKIE 상수를 써 주세요.", isSent: false },
  { id: "fixture", anchor: lineAnchor({ path: "tests/fixtures/session.ts", side: "new", startLine: 3, endLine: 3 }), excerpt: "", text: "쿠키 이름이 바뀐 건 릴리즈 노트에도 적어 주세요.", isSent: false },
];

const nothing = { commits: [], listing: [], files: new Map(), comments: [], viewed: [], overallNote: "" };
const one = (diff: ReviewDiff): ReadonlyMap<string, ReviewDiff> => new Map([[scopeKey(diff.scope), diff]]);
const newSide = (document: FileDocument, before: readonly string[], after: readonly string[]): FileContent =>
  ({ state: "text", isTruncated: false, lines: [...before, ...document.hunks.flatMap((hunk) => hunk.lines.filter((line) => !line.startsWith("-")).map((line) => line.slice(1))), ...after] });

export function referenceScene(isReviewing: boolean): Scene {
  const diff = diffFromDocument(reference, { kind: "uncommitted" }, "ko");
  return {
    ...nothing, repository, diffs: one(diff), scope: { kind: "uncommitted" },
    commits: [commit(HEAD, "test: cover the signed-in redirect", 1, 12, 0), commit("base", "base", 30, 1, 1, true)],
    listing: ["README.md", "package.json", "src/auth/session.ts", "src/auth/store.ts", "tests/e2e/login.spec.ts", "tests/fixtures/session.ts"],
    files: new Map([
      ["src/auth/session.ts", newSide(reference.files[0]!, ["// session"], ["export function open() {}"])],
      ["tests/e2e/login.spec.ts", newSide(reference.files[1]!, LOGIN, ["});"])],
      ["tests/fixtures/session.ts", newSide(reference.files[2]!, [], ["  return createSession(userId);", "}"])],
      ["README.md", { state: "text", isTruncated: false, lines: ["# Shop", "", "Run `pnpm test`."] }],
    ]),
    ...(isReviewing ? { comments, viewed: ["src/auth/session.ts"], overallNote: note } : {}),
  };
}

/** Files of every kind the viewers draw differently, long enough to scroll. */
export function mixedScene(): Scene {
  const lines = (name: string, count: number): string[] => Array.from({ length: count }, (_, index) => (index % 9 === 4 ? "" : `const ${name}${index + 1} = compute("${name}", ${index + 1}, { depth: ${index % 7}, 이름: "값 ${index}" });`));
  const [app, wide] = [lines("app", 160), lines("wide", 60)];
  const long = `const table = [${Array.from({ length: 160 }, (_, index) => index * 37).join(", ")}];`;
  const readme = ["# Title", "", "Some **bold** text with `code`.", "", "| a | b |", "| - | - |", "| 1 | 2 |"];
  const hunk = (all: readonly string[], at: number, removed: string[], added: string[], oldShift = 0, section = ""): FileDocument["hunks"][number] => {
    const [before, after] = [all.slice(at - 4, at - 1), all.slice(at - 1 + added.length, at + 2 + added.length)];
    return { header: `@@ -${at - 3 + oldShift},${removed.length + 6} +${at - 3},${added.length + 6} @@${section}`, oldStart: at - 3 + oldShift, newStart: at - 3, lines: [...before.map((line) => ` ${line}`), ...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`), ...after.map((line) => ` ${line}`)] };
  };
  const appNew = [...app];
  appNew[29] = 'const app30 = compute("renamed", 30, { depth: 1, 이름: "값 29" });';
  appNew[79] = "const app80 = other();";
  appNew.splice(80, 0, "const inserted = true;");
  wide[20] = long;
  const document: DiffDocument = {
    kind: "diff", oldSideCommit: HEAD, files: [
      file("README.md", [{ header: "@@ -1,3 +1,7 @@", oldStart: 1, newStart: 1, lines: [" # Title", " ", "-Some text.", ...readme.slice(2).map((line) => `+${line}`)] }]),
      file("src/app.ts", [hunk(appNew, 30, [app[29]!], [appNew[29]!], 0, " function run() {"), hunk(appNew, 80, [app[79]!], [appNew[79]!, appNew[80]!], 0, " function tail() {")]),
      file("src/wide.ts", [hunk(wide, 21, ["const table = [];"], [long])]),
      file("assets/logo.png", [], { isBinary: true }),
      file("scripts/run.sh", [], { oldMode: "100644", newMode: "100755" }),
      file("yarn.lock", [{ header: "@@ -0,0 +1,2 @@", oldStart: 0, newStart: 1, lines: ["+a@1", "+b@2"] }], { status: "added" }),
      file("docs/old.md", [{ header: "@@ -1,2 +0,0 @@", oldStart: 1, newStart: 0, lines: ["-gone", "-away"] }], { status: "deleted" }),
      file("src/new/name.ts", [{ header: "@@ -1,3 +1,3 @@", oldStart: 1, newStart: 1, lines: [" one", "-two", "+TWO", " three"] }], { status: "renamed", previousPath: "src/old/name.ts" }),
      ...Array.from({ length: 8 }, (_, index) => file(`src/more/file${index + 1}.ts`, [{ header: "@@ -1,30 +1,30 @@", oldStart: 1, newStart: 1, lines: lines(`more${index}`, 30).map((line, at) => (at === 10 ? `+${line}` : at === 9 ? `-${line}` : ` ${line}`)) }])),
    ],
  };
  const diff = diffFromDocument(document, { kind: "uncommitted" }, "ko");
  return {
    ...nothing, repository, diffs: new Map([...one(diff), ["branch", diffFromDocument({ ...document, files: document.files.slice(0, 2) }, { kind: "branch" }, "ko")], [`commit:${HEAD}`, diffFromDocument({ ...document, files: document.files.slice(1, 2), oldSideCommit: "parent" }, { kind: "commit", hash: HEAD }, "ko")]]),
    scope: diff.scope, commits: [commit(HEAD, "feat: newest", 1, 12, 0), commit("aaaaaaa111", "fix: middle", 5, 3, 2), commit("bbbbbbb222", "chore: first of the branch", 26, 1, 1), commit("base", "base", 300, 1, 1, true)],
    listing: [...document.files.filter((item) => item.status !== "deleted").map((item) => item.path), "src/untouched/a.ts", "src/untouched/b.ts"],
    files: new Map<string, FileContent>([
      ["README.md", { state: "text", lines: readme, isTruncated: false }], ["src/app.ts", { state: "text", lines: appNew, isTruncated: false }], ["src/wide.ts", { state: "text", lines: wide, isTruncated: false }], ["assets/logo.png", { state: "binary" }], ["src/untouched/a.ts", { state: "text", lines: [], isTruncated: false }],
      ["src/untouched/b.ts", { state: "text", lines: ["cut"], isTruncated: true }],
    ]),
  };
}

export function recordedScene(index: number): Scene {
  const { scope, document } = __RECORDED_DIFFS__[index]!;
  return { ...nothing, repository, diffs: one(diffFromDocument(document, scope, "ko")), scope, commits: [], listing: document.files.map((item) => item.path) };
}
export const recordedCount = __RECORDED_DIFFS__.length;
export const recordedName = (index: number): string => `${__RECORDED_DIFFS__[index]!.scenario} ${scopeKey(__RECORDED_DIFFS__[index]!.scope)}`;

/** Line `index` of a generated file. Code-like, with Korean in some, so widths and colors are real work. */
export const generatedLine = (index: number, width: number): string => {
  const line = `  const value${index} = await compute(index + ${index}, "row ${index}"${index % 11 === 0 ? ', "한글 문자열"' : ""}); // note ${index % 97}`;
  return line.length >= width ? line : line + " x".repeat(Math.ceil((width - line.length) / 2));
};

/** A diff of `rows` changed lines over files small enough to start unfolded. */
export function generatedScene(rows: number, width: number, perFile = 780): Scene {
  const files: FileDocument[] = [];
  for (let start = 0; start < rows; start += perFile) {
    const count = Math.min(perFile, rows - start);
    const lines = Array.from({ length: count }, (_, index) => (index % 10 === 3 ? "-" : index % 10 === 4 ? "+" : " ") + generatedLine(start + index, width));
    files.push(file(`src/part${String(files.length).padStart(5, "0")}.ts`, [{ header: `@@ -1,${count} +1,${count} @@`, oldStart: 1, newStart: 1, lines }]));
  }
  const text = performance.now();
  const json = JSON.stringify({ kind: "diff", oldSideCommit: EMPTY_TREE, files });
  const parsed = performance.now();
  const document = JSON.parse(json) as DiffDocument;
  const decoded = performance.now();
  const diff = diffFromDocument(document, { kind: "uncommitted" }, "ko");
  Object.assign(globalThis, { generated: { bytes: json.length, stringify: parsed - text, parse: decoded - parsed, model: performance.now() - decoded } });
  return { ...nothing, repository, diffs: one(diff), scope: diff.scope };
}
