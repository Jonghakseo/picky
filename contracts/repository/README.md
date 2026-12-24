# Repository scenarios

Step 3a-2 of `docs/multi-platform-plan.md` (section 7) moves the Mac's git review work into the Host, in TypeScript.
Each file in `scenarios/` seeds a repository and asks questions about it. The answers were recorded from the Swift code
the Mac had until step 3a-3c (`PickyGitRepositoryStatus`, `PickyReviewGitService`, `PickyUnifiedDiffParser`, the folder
walk), so they describe what the Mac did then, including defects. That code is deleted: the recorded answers are the spec
now, and the TypeScript runner replays them. The app's side is the conversion tests over the same answers
(`PickyReviewHostDocumentsTests`, `PickyGitRepositoryStatusHostTests`), which read a recorded document into the app's models
and write it back with `PickyTests/PickyRepositoryOracleDocuments.swift`. The TypeScript service must give the same answers.

## Scenario file

```json
{
  "description": "what the scenario covers",
  "repository": "repository | plain | none",
  "folderName": "work",
  "steps": [ ... ]
}
```

- `repository`: `repository` (default) runs `git init -b main` in the folder and pins the local config below. `plain`
  makes the folder without Git. `none` does not create it.
- `folderName` (default `work`): the repository folder lives at `<random temporary parent>/<folderName>`, so folder-name
  fallbacks (the chip's repository name) are stable. The parent is resolved with `realpath`.
- `steps` run in order. A step with `query` asks a question; every other step builds state.

### Placeholders

Text in build steps and in queries may use `$ROOT` (the repository folder), `$PARENT` (its temporary parent, where the
bare origin `$ORIGIN` = `$PARENT/origin.git`, extra worktrees and clones live) and `$<label>` / `$<label>:short` (the
full or abbreviated hash of a commit labelled by a build step). Recorded answers use the same placeholders: a path
inside the repository is written `$ROOT/...`, a labelled hash `$label`. A commit nobody labelled would print as a raw
hash, so label every commit a query can return.

### Build steps

| `op` | fields | effect |
|---|---|---|
| `write` | `path`, `text` or `base64` | write a file (creates folders) |
| `generate` | `path`, `bytes`, `line?` | a file of `bytes` bytes, repeating `line` (default `0123456789abcdef\n`) |
| `writeMany` | `pattern` (printf `%03d`), `count`, `text?` | `count` small files |
| `symlink` | `path`, `target` | symlink; `target` is stored verbatim |
| `chmod` | `path`, `mode` (octal string) | |
| `mkdir`, `remove` | `path` | |
| `rename` | `from`, `to` | move on disk, no Git |
| `hide` | `path` | set the macOS hidden flag (`chflags hidden`, `UF_HIDDEN`); use it only in steps marked `platforms: ["darwin"]` |
| `git` | `args`, `in?`, `label?` | run Git (`in` defaults to the repository folder) |
| `commit` | `message`, `in?`, `label?` | `git add -A`, then `git commit --allow-empty` |

### Platform-specific steps

A scenario or a step may carry `"platforms": ["darwin"]` (values of Node's `process.platform`). Where the platform is not
listed, the step is not performed, and a query step is not asked: the TypeScript runner skips its test with the reason
(the Linux agentd check, `scripts/check-agentd-linux.sh`, must not fail on what only macOS does), and it does not
affect the steps around it. Today this marks what the folder walk does only on
macOS: the hidden flag and packages (`not-a-repository`).

The recorded answers hold on Windows too. There the runner writes the platform's `\` in an answer's folder paths back as
`/`, sets an execute bit with `git update-index --chmod` and denies reads with an access rule, because NTFS has no mode
bits. A build step Windows cannot perform at all (a file name with `"`, `\`, or a tab; a symlink without the right to
make one) ends that scenario: the questions after it are skipped with the reason (`notExpressibleHere` in
`agentd/src/host/repository/__tests__/scenario-workspace.ts`).

Relative paths are relative to the repository folder. Every `git` and `commit` step advances a fake clock by 60 s
(starting at 1700000000) and uses it as author and committer date, with the identity `Picky Fixture
<fixture@example.com>`, so commit hashes are the same on every machine. Build commands run with `GIT_CONFIG_NOSYSTEM=1`,
`GIT_CONFIG_GLOBAL` pointing at an empty file, no `GIT_*` variable inherited, hooks off and no signing.

The code under test inherits the test process's Git configuration (a developer's `~/.gitconfig`), so a scenario
repository pins in its local config every setting that changes diff, status or log output: `core.autocrlf`, `core.eol`,
`core.quotePath`, `core.abbrev`, `core.fsmonitor`, `core.untrackedCache`, `core.excludesFile`, `core.attributesFile`,
`core.filemode`, `core.symlinks`, `diff.noprefix`, `diff.mnemonicPrefix`, `diff.renames`, `diff.algorithm`,
`diff.context`, `diff.interHunkContext`, `diff.indentHeuristic`, `diff.relative`, `diff.ignoreSubmodules`,
`diff.submodule`, `diff.wsErrorHighlight`, `status.showUntrackedFiles`, `status.branch`, `status.short`,
`log.showSignature`, `log.showRoot`, `log.follow`, `log.decorate`, `log.abbrevCommit`, `color.ui`, `commit.gpgsign`,
`core.hooksPath`. The Swift test file lists them in `pinnedConfig`; the TypeScript runner must pin the same ones.

### Query steps

```json
{ "note": "optional", "knownIssue": "optional", "query": {...}, "cwd": "sub", "digest": true, "expect": {...} }
```

- `cwd`: the folder asked about, relative to the repository folder (or an absolute path with a placeholder). Default:
  the repository folder.
- `digest: true`: every `lines` array in the answer, in a hunk or in a file read, is replaced by
  `{ "count": n, "sha256": hex of the lines joined with "\n" }`, so a large file is pinned without storing it.
- `note` explains an unusual recorded value. `knownIssue` marks a recorded value that is a defect to be fixed in its own
  commit (plan 7.2 "Moving rules"); the TypeScript service must match the recorded value until that commit changes both
  the scenario and the code.
- `expect` is compared as JSON values (key order does not matter, number types do not matter beyond integer or not).

### Paths compare after NFC

Foundation's folder walk returns decomposed (NFD) names where Node returns the stored form (usually NFC), and APFS treats
both as one name. So file paths (`files.paths`, `diff.files[].path` and `previousPath`) are compared after NFC
normalization and a bytewise re-sort, in both runners, on the recorded and the actual side. Only the comparison changes:
an answer stays as the side that produced it, and a recorded value may be in either form (`not-a-repository` still holds
Swift's decomposed `Ünï`).

## Queries and answer documents

One query kind per `PickyReviewLoading` method, plus `summary` for the HUD chip. Every answer has `kind`. A failure is
`{ "kind", "error": { "code" } }`; the message text is not recorded. Codes: `folderMissing` (the folder does not exist,
where Swift returns nil), `notGitRepository`, `noBranchBase` (branch scope with no base ref), `gitFailed` (including a
revision that is not a commit).

Absent optional fields are omitted, never `null`. Dates are Unix seconds (integers). Paths inside a repository are
relative to its root, `/`-separated and unquoted. Commit-list order and branch order are git's own.

| query | answer |
|---|---|
| `{ "kind": "summary" }` | `repositoryName`, `branchName`, `hasUncommittedChanges`, `insertions`, `deletions`, `aheadCount`, `behindCount`, `branchDiff?: { insertions, deletions }`, `remoteWebURL?`, `branchWebURL?` (`PickyGitRepositoryStatus`). A folder that is not a repository answers `notGitRepository` |
| `{ "kind": "probe" }` | `root` (the Git top level, or the folder itself outside a repository), `isGitRepository`, `branchName?`, `baseRef?` (`origin/HEAD` shown as the branch it points at), `baseCommit?` (`PickyReviewRepository`) |
| `{ "kind": "diff", "scope": S, "limits"?: L }` | `oldSideCommit`, `files: RepositoryFileDiff[]` (below), `filesTruncated?: true` (only when `limits` left files out). `S` is `{kind: "uncommitted"}`, `{kind: "branch"}`, `{kind: "commit", hash}` or `{kind: "range", from, to?}` (no `to`: through the working tree). `L` is below |
| `{ "kind": "commits", "branch"? }` | `commits: [{ hash, shortHash, subject, author, date, isInBase, filesChanged, additions, deletions }]`, newest first, first parents only, at most 100 (`branch` is a local branch name) |
| `{ "kind": "commitHashes", "branch"? }` | `hashes: string[]`, the hashes of `commits` |
| `{ "kind": "branches" }` | `branches: [{ name, tipCommit, committerDate, worktreePath? }]`, newest commit first. Outside a repository: an empty list, not an error |
| `{ "kind": "workingTreeSummary" }` | `filesChanged`, `additions`, `deletions`: the working tree against `HEAD` (the empty tree before the first commit), untracked files included |
| `{ "kind": "files", "revision"? }` | `paths` (bytewise sorted, see below), `isTruncated`. `revision` is `{kind: "commit", hash}`; absent means the working tree. A folder that is not a repository is walked (hidden entries and the folders `node_modules`, `.build`, `build`, `DerivedData`, `Pods`, `.git` skipped at any depth; a symlink to a folder is listed as a file). On macOS, hidden also means the hidden flag, and packages (`.app`, `.rtfd`, ...) are neither listed nor entered, as in Swift's enumerator; elsewhere only dot names are hidden (`agentd/src/platform/plain-folder-walk.ts`) |
| `{ "kind": "file", "path", "revision"? }` | `state` is `text` (with `lines`, CR stripped, and `isTruncated`), `binary`, `missing` or `unreadable` (a path that leaves the root, a symlink that leaves it, a directory, no read access, a committed file over 32 MiB) |
| `{ "kind": "pullRequest", "repositoryURL", "branch", "artifactURLs" }` | `pullRequest?: { number, title, url, state }` with `state` one of `draft`, `open`, `merged`, `closed`: the PR badge (`PickyGitHubPullRequestStatus`, step 3a-6). `cwd` is the session's folder and the query runs `gh pr list` there (six seconds, the `summary` lane); `repositoryURL` is the chip's remote web URL and `branch` its branch. The cases of `pull-requests.json` pin which row is chosen. Absent when there is none, and also when `gh` is missing, fails, runs out of time, or prints something unreadable. A branch that could read as a `gh` option and an address that is not an http(s) URL answer `gitFailed` before `gh` starts; a folder that is gone answers `folderMissing` |

### The diff document

```ts
interface RepositoryFileDiff {
  path: string;
  previousPath?: string;       // renames
  status: "added" | "modified" | "deleted" | "renamed";
  isBinary: boolean;
  isTruncated: boolean;        // an untracked file over the 1 MiB read cap
  isUnreadable: boolean;       // an untracked file without read access
  oldMode?: string;            // as Swift sets them: the old side for a deletion or mode change, ...
  newMode?: string;            // ... the new side for an addition or mode change
  hunks: { header: string; oldStart: number; newStart: number; lines: string[] }[];
  additions: number;
  deletions: number;
}
```

`lines` carry their marker (`+`, `-` or a space for context) and are exactly the lines Swift keeps: the `\ No newline at
end of file` marker is dropped and a trailing CR is stripped. The same path appears once: a type change (file to
symlink) is one `modified` entry holding both sides' hunks, the deletion first. Tracked files come from `git diff
--find-renames`, followed (only for the working-tree scopes) by untracked files from `ls-files --others
--exclude-standard`, at most 500, a symlink shown as its target text and never followed.

### Where the Swift model reorders, and how the files compare

The review window sorts diff files into sidebar order and file lists with `localizedStandardCompare`. The scenarios
record `diff.files` and `files.paths` sorted by the bytes of the path (UTF-8), which is not an order the Mac shows. The
TypeScript service may emit Git's order (tracked files, then untracked); a test compares after the same bytewise sort.
The fingerprint contract (plan decision 6) needs a fixed order on the TypeScript side and takes it from Git, not from
these files. Everything else is compared as recorded: `commits`, `commitHashes` and `branches` keep Git's order, and
`hunks` and `lines` keep diff order.

## Scenarios

| file | covers |
|---|---|
| `basic-working-tree` | edits, a deletion, a staged new file, untracked and ignored files, file reads in both versions |
| `crlf-and-no-newline` | CRLF and missing final newline, tracked and untracked |
| `quoted-paths` | quote, backslash, tab, space and non-ASCII names, a rename of a quoted path, a root commit |
| `rename-and-mode-change` | pure rename, rename with an edit, mode-only change, as working tree, commit and range |
| `type-change-symlink` | file to symlink and symlink to file coalesced into one entry |
| `binary-files` | tracked and untracked binary files, a NUL after the 8,000-byte probe counts as text |
| `non-utf8-content` | Latin-1 and `0xFF` bytes without NUL, decoded with U+FFFD |
| `untracked-symlinks` | symlinks shown as target text, never followed; reads that escape the root |
| `large-untracked-file` | one hundred bytes over 1 MiB is cut and flagged, exactly 1 MiB is not |
| `many-untracked-files` | 600 untracked files, counted up to 500 |
| `unreadable-untracked-file` | an untracked file without read access |
| `untracked-nested-repository` | an untracked folder holding its own repository: one entry with a trailing slash, unreadable |
| `empty-repository` | no `HEAD`: empty-tree base, empty lists, a missing commit |
| `detached-head` | branch name is the short hash, no branch base |
| `subfolder-cwd` | the Pickle folder is a subfolder (known untracked miscount in the chip) |
| `not-a-repository` | file-browser walk with its skipped folders, every Git query refused; macOS-only steps for the hidden flag, packages, a `.framework` folder and a file named `build` |
| `missing-folder` | every query answers `folderMissing` |
| `branch-scope-origin-head` | base from `origin/HEAD` (shown as `origin/trunk`), commit lists with base marks, another branch, commit and range scopes |
| `branch-scope-origin-main-only` | no `origin/HEAD`, base falls back to `origin/main` |
| `no-base-ref` | no origin, then an origin that was never fetched |
| `ahead-behind` | two commits ahead, one behind the upstream |
| `branches-and-worktrees` | branch order, a slash in a name, a branch checked out in another worktree, asked from inside it |
| `commit-and-range-scopes` | root, plain and merge commits (first parent), ranges, a range through the working tree, files at a commit |
| `file-reads` | text, empty, binary, over 2 MiB, CRLF, missing, deleted, directory, escaping and wandering paths |
| `remote-urls` | web links from scp-style SSH, HTTPS, `ssh://` with a port, `git://`, HTTP, a local path, a slash in the branch |

## Pull request cases

`pull-requests.json` (beside the scenarios, not one of them) records the HUD's PR badge: what `gh pr list` printed, the
repository and branch, the session's artifact links, and the one pull request the badge shows, or none. It also records the
arguments `gh` is started with. No repository is needed, because the policy is pure (step 3a-6). The cases were recorded
from the Swift policy, which step 3a-3c deleted with the rest of the app's `gh` code; the TypeScript policy replays them in
`agentd/src/domain/repository/pull-request.test.ts`.

## Intended differences from Swift

The service answers some inputs differently from the Swift code it replaced, on purpose. The scenarios do not record these (or record
the TypeScript answer in a unit test); each is a decision of plan 7.2 or of the step 3a-2 review.

- A git command that ends by timeout, cancellation, or the output cap fails the whole query (`gitFailed`,
  `resultTooLarge`). Swift answered from what was left. A partly filled answer would carry a fingerprint, and the 10
  second check would compare against a wrong base.
- A revision that starts with `-` is refused, so it can never read as a git option (`--output=file`).
- A commit whose subject ends in CR keeps its changed-file counts. Swift splits the log by Character, where `"\r\n"` is
  one character and not a separator, so that commit lost its `--numstat` rows and counted 0 files. The TypeScript parser
  splits on `"\n"`; `git-output.test.ts` pins it.
- On macOS the walk of a folder that is not a repository skips what Swift's enumerator skips (hidden flag, packages), by
  asking `/usr/bin/find`; a listing cut at 50,000 files keeps the first 50,000 paths in byte order, where Swift kept the
  first it met.

## Limits for small clients

The Mac reads whole diffs and sends no `limits`. A client that can only take a small answer, the phone, sends
`limits: { maxFileBytes, maxTotalBytes, maxFiles }` (positive integers; the phone's numbers are 204800, 2097152 and
200) with a `diff` query. The service still gathers the whole answer (the 64 MiB cap below applies to that) and then
trims it, in file order:

- A file's size is its hunk text: every hunk header and every line, with its marker, counts its UTF-8 bytes plus one
  for the newline. A file over `maxFileBytes` keeps its first whole lines up to the limit and is marked `isTruncated`.
  A header that does not fit takes its hunk with it. `additions` and `deletions` still describe the whole change.
- Files are added while fewer than `maxFiles` are in and the running total of the kept files' sizes has not passed
  `maxTotalBytes`. The file that carries the total past it is kept, so the answer can be up to one file over. When a
  file is left out the document says `filesTruncated: true`; the field is absent otherwise, also when the count or the
  total was only reached.

`diff-limits-file` and `diff-limits-total-and-count` record these answers. They are the one place the app's
conversion tests skip: a step whose query carries `limits` is the phone's question, not the window's.

## Answer size and who may choose `cwd`

An answer may not pass 64 MiB of JSON (`MAX_DOCUMENT_BYTES`). The query counts the text it gathers (patch, untracked
file text, file listings, file reads) and answers `resultTooLarge` as soon as the total passes the limit, before reading
the remaining files; the exact check on the serialized text stays. Commit and branch lists are bounded by their row
limits and are not counted.

The Host answers any absolute `cwd` for the clients it authenticated. Those are local clients that already run anything
as this user, so asking a repository question widens nothing. A client that acts for someone with less access must
restrict `cwd` itself: the gateway will allow only the folder of a room the phone can see (step 3a-5). The service does
no check of its own.

## Recorded answers changed on purpose

The answers were recorded from the Swift code that step 3a-3c deleted. Step 3a-5a changed these on purpose, in a commit
of their own each, and re-recorded the steps:

- The chip's `repositoryName` for an origin that is not a web URL (a local path, an unusual host) is the origin's last
  path segment without `.git` (`/srv/git/not-web.git` is `not-web`), as the daemon's old summary named it. It was the
  folder name (`work`). With no origin the folder name stays. The Mac chip shows the new name too. Steps changed:
  `remote-urls` 16, `branch-scope-origin-head` 25, `ahead-behind` 14, `branch-scope-origin-main-only` 11,
  `no-base-ref` 11 (`work` to `origin` or `not-web`).
- The chip's untracked lines, asked from a subfolder, count every untracked file of the repository, as from the root
  folder: `git ls-files --others` now runs at the repository root. It listed only the subfolder's files, relative to
  the subfolder, and the count joined them to the root, so it added nothing (`subfolder-cwd` step 7: `insertions` 1 to
  6). The review window's working-tree reads already run at the root and were right.

## Known issues recorded as they are

- `empty-repository`: the chip misses staged files without a `HEAD`, the review window's summary does not (`note`).
- `remote-urls`: an `ssh://` URL keeps its port in the web link (`note`).
- `file-reads`: `dir/..` is normalized for the working tree but not for a commit (`note`).
- Not recorded because it comes from the temporary folder, not from the code: Foundation's path handling under
  `/var` (a symlink to `/private/var`) mangles the path of a dangling symlink in the file-browser walk.
