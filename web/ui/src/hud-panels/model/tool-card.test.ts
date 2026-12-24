/** The cases of PickyTests/PickyToolCallCardTests.swift: arguments as JSON, the text the model read, and Pi's details. */
import { describe, expect, it } from "vitest";
import { bodySection, factMarks, noteText, placeholderText, subjectText, titleText } from "./tool-card-text";
import { buildToolCard, toolCardCopyText, type ToolCard } from "./tool-card";

const place = { home: "/Users/kim", cwd: "/work/app" };
interface Extra { details?: unknown; failed?: boolean }
const card = (name: string, args: unknown, result?: string, { details, failed = false }: Extra = {}): ToolCard =>
  buildToolCard({ name, arguments: JSON.stringify(args), result, details: details === undefined ? undefined : JSON.stringify(details), failed, place });
const text = (value: string) => ({ kind: "text", text: value });
const code = (...lines: string[]) => ({ kind: "code", lines });

describe("commands", () => {
  // parity: P08-019, P08-020, P08-021, P08-022
  it("move a leading cd beside the command and read the exit code from Pi's note", () => {
    const made = card("bash", { command: "cd /work/app/agentd && pnpm test\nnpm run lint", title: "Run the  tests" }, "FAIL src/a.test.ts\n  expected 1\n\nCommand exited with code 1", { failed: true });
    expect(made).toMatchObject({ icon: "terminal", title: text("Run the tests"), workingDirectory: "/work/app/agentd", command: ["pnpm test", "npm run lint"], facts: [{ kind: "exitCode", code: 1 }], body: code("FAIL src/a.test.ts", "  expected 1") });
    expect(card("bash", { command: "cd agentd; pnpm test" }, "ok")).toMatchObject({ workingDirectory: "/work/app/agentd", command: ["pnpm test"], facts: [{ kind: "lines", count: 1 }] });
    expect(card("bash", { command: "cd '/Users/kim/my app' && ls" }).workingDirectory).toBe("~/my app");
  });

  // parity: P08-027, P08-019
  it("without output say so instead of showing an empty box", () => {
    const made = card("bash", { command: "\n  touch   x" }, "(no output)");
    expect(made).toMatchObject({ placeholder: "noOutput", body: { kind: "none" }, title: text("touch x") });
  });

  // parity: P08-023
  it("point to the full log when Pi trimmed the output", () => {
    const made = card("bash", { command: "cat big.log" }, "line 75\nline 76\n\n[Showing lines 75-76 of 76 (50.0KB limit). Full output: /tmp/pi-bash-1.log]");
    expect(made).toMatchObject({ note: { kind: "outputTrimmed", skippedLines: 74, logPath: "/tmp/pi-bash-1.log" }, openablePath: "/tmp/pi-bash-1.log", body: code("line 75", "line 76") });
    expect(card("bash", { command: "cat min.js" }, "xyz\n\n[Showing last 50.0KB of line 7 (line is 80.0KB). Full output: C:\\Temp\\pi-bash-3.log]")).toMatchObject({ note: { skippedLines: 6, logPath: "C:\\Temp\\pi-bash-3.log" }, body: code("xyz") });
  });

  // parity: P08-017
  it("lose terminal colors, tabs, and the block for the model's scope", () => {
    expect(card("bash", { command: "node x.js" }, "\u001b[90m    at run (x.js:1:2)\u001b[39m\nname\tvalue\n<!--PI_DYNAMIC_SCOPE_START-->\nrules\n<!--PI_DYNAMIC_SCOPE_END-->").body).toEqual(code("    at run (x.js:1:2)", "name    value"));
    expect(card("bash", { command: "dir" }, "a\r\nb\r\n\r\nCommand exited with code 2").body).toEqual(code("a", "b"));
  });

  // parity: P08-024
  it("in the background say that their result comes later", () => {
    const made = card("bash_async", { action: "start", command: "./setup.sh", cwd: "/work/other", title: "Setup" }, "Started background job 1 (running): Setup\nDo not call sleep or poll status.", { details: { jobId: "1", logPath: "/tmp/job.log" } });
    expect(made).toMatchObject({ placeholder: "runsInBackground", facts: [{ kind: "background" }], body: { kind: "none" }, workingDirectory: "/work/other", openablePath: "/tmp/job.log" });
    const running = card("bash", { command: "pnpm dev", runInBackground: true }, "Started background job b6 (running) and is still running after 10s: dev\nLog: /tmp/b6.log", { details: { jobId: "b6", status: "running", logPath: "/tmp/b6.log" } });
    expect(running).toMatchObject({ placeholder: "runsInBackground", facts: [{ kind: "background" }] });
  });

  // parity: P08-025
  it("that finished inside the wait show their output and exit code", () => {
    const done = card("bash", { command: "pnpm lint" }, "[b3] succeeded (exit 0) in 1.2s\nall clean\nLog: /tmp/jobs/b3.log", { details: { jobId: "b3", status: "succeeded", exitCode: 0, logPath: "/tmp/jobs/b3.log" } });
    expect(done).toMatchObject({ body: code("all clean"), facts: [{ kind: "lines", count: 1 }], openablePath: "/tmp/jobs/b3.log" });
    expect(done.placeholder).toBeUndefined();
    const failed = card("bash", { command: "sed -i s/a/b/ x" }, "[b4] failed (exit 1) in 80ms\n(showing the last 200 of 900 lines; read the log below for the full output)\nsed: 1: bad\n\n[macOS hint] Use sed -i ''.\nLog: /tmp/jobs/b4.log", { details: { jobId: "b4", status: "failed", exitCode: 1, logPath: "/tmp/jobs/b4.log" } });
    expect(failed).toMatchObject({ facts: [{ kind: "exitCode", code: 1 }], body: code("sed: 1: bad"), note: { kind: "outputTrimmed", skippedLines: 700, logPath: "/tmp/jobs/b4.log" } });
    const preview = card("bash", { command: "pnpm lint" }, "[b5] killed in 3.0s\n(no output)\nLog: /tmp/b5.log");
    expect(preview).toMatchObject({ facts: [{ kind: "aborted" }], placeholder: "noOutput", openablePath: "/tmp/b5.log" });
  });

  // parity: P08-021, P08-022
  it("take their status lines off the end in any order", () => {
    const timedOut = card("bash", { command: "pnpm e2e" }, "step 1\n\n[Showing lines 2-3 of 3. Full output: /tmp/a.log]\n\nCommand timed out after 30 seconds. The shell exited with code 0 after 2 seconds.", { details: { fullOutputPath: "/tmp/full.log" }, failed: true });
    expect(timedOut).toMatchObject({ facts: [{ kind: "timedOut", seconds: 30 }], body: code("step 1"), note: { skippedLines: 1, logPath: "/tmp/full.log" } });
    expect(card("bash", { command: "date" }, "date: illegal\n\nCommand exited with code 1\n\n[macOS hint] BSD date.", { failed: true })).toMatchObject({ facts: [{ kind: "exitCode", code: 1 }], body: code("date: illegal") });
    expect(card("bash", { command: "./server" }, "booting\n\nCommand terminated without an exit code", { failed: true })).toMatchObject({ facts: [{ kind: "failed" }], body: code("booting") });
    expect(card("bash", { command: "x" }, "half\n\nCommand aborted", { failed: true }).facts).toEqual([{ kind: "aborted" }]);
    expect(card("bash", { command: "pnpm test" }, "out 3\n\n[Showing lines 3-4 of 4. Full output: /tmp/2.log]\n\nCommand exited with code 2", { failed: true })).toMatchObject({ facts: [{ kind: "exitCode", code: 2 }], note: { skippedLines: 2 } });
  });

  // parity: P08-026
  it("typed in the composer read their status prefix", () => {
    const typed = (result: string) => buildToolCard({ name: "bash", arguments: "$ ls", result, failed: false, place });
    expect(typed("ok: a\nb")).toMatchObject({ command: ["ls"], body: code("a", "b"), facts: [{ kind: "lines", count: 2 }] });
    expect(typed("exit 2: boom")).toMatchObject({ facts: [{ kind: "exitCode", code: 2 }], body: code("boom") });
    expect(typed("ok").placeholder).toBe("noOutput");
    expect(typed("cancelled").facts).toEqual([{ kind: "aborted" }]);
  });

  // parity: P08-045
  it("cut at the preview's limit still name the call", () => {
    const preview = `{"command":"cd /work/app && python3 - <<'EOF'\\nimport \\"json\\"\\n${"x".repeat(480)}...`;
    const made = buildToolCard({ name: "bash", arguments: preview, failed: false, place: {} });
    expect(made).toMatchObject({ workingDirectory: "/work/app", title: text("python3 - <<'EOF'") });
    expect(made.command[1]).toBe('import "json"');
  });

  it("on Windows keep the folder of a cd in any notation", () => {
    const windows = { home: "C:\\Users\\kim", cwd: "D:\\work\\app" };
    const folder = (command: string) => buildToolCard({ name: "bash", arguments: JSON.stringify({ command }), failed: false, place: windows }).workingDirectory;
    expect(folder("cd /c/Users/kim/app && ls")).toBe("~/app");
    expect(folder('cd "C:\\Users\\kim\\my app" && dir')).toBe("~\\my app");
    expect(folder("cd web && ls")).toBe("D:\\work\\app\\web");
  });
});

describe("files", () => {
  // parity: P08-028
  it("say which lines of how many, numbered from the offset", () => {
    const made = card("read", { path: "/work/app/src/Composer.tsx", offset: 200, limit: 3 }, "a\nb\nc\n\n[711 more lines in file. Use offset=203 to continue.]");
    expect(made).toMatchObject({ title: text("Composer.tsx"), context: "src", subject: "src/Composer.tsx", facts: [{ kind: "readRange", start: 200, end: 202, total: 913 }], body: { kind: "code", lines: ["a", "b", "c"], firstLineNumber: 200 } });
    for (const notice of ["[Showing lines 1-2 of 5000. Use offset=3 to continue.]", "[Showing lines 1-2 of 5000 (50.0KB limit). Use offset=3 to continue.]"]) {
      expect(card("read", { path: "big.ts" }, `a\nb\n\n${notice}`)).toMatchObject({ facts: [{ start: 1, end: 2, total: 5000 }], body: { lines: ["a", "b"], firstLineNumber: 1 } });
    }
  });

  // parity: P08-029
  it("that are images show the image, not its JSON", () => {
    expect(card("read", { path: "/tmp/shot.png" }, 'Read image file [image/png]\n\n{"type": "image", "omitted": true}')).toMatchObject({ icon: "image", body: { kind: "image", path: "/tmp/shot.png" }, facts: [{ kind: "image", type: "PNG" }] });
    expect(card("read", { path: "assets/image/logo.webp" }, "Read image file assets/image/logo.webp [image/webp]").facts).toEqual([{ kind: "image", type: "WEBP" }]);
  });

  // parity: P08-030
  it("without a line to show say why, and nothing while the read runs", () => {
    expect(card("read", { path: "a/min.js", offset: 4 }, "[Line 4 is 2.3MB, exceeds 50.0KB limit. Use bash: sed -n '4p' min.js | head -c 51200]")).toMatchObject({ note: { kind: "lineTooLong", line: 4 }, body: { kind: "none" }, facts: [] });
    expect(card("read", { path: "empty.ts" }, "")).toMatchObject({ facts: [{ kind: "lines", count: 0 }], body: { kind: "none" } });
    expect(card("read", { path: "a.ts" }).facts).toEqual([]);
  });

  // parity: P08-031
  it("that failed show Pi's reason, never content that was not read or written", () => {
    const reason = "EACCES: permission denied, open '/etc/hosts'";
    for (const [name, args] of [["read", { path: "/etc/hosts" }], ["write", { path: "/etc/hosts", content: "127.0.0.1 x" }], ["edit", { path: "/etc/hosts", edits: [{ oldText: "a", newText: "b" }] }]] as const) {
      expect(card(name, args, reason, { failed: true })).toMatchObject({ body: { kind: "prose", lines: [reason] }, facts: [{ kind: "failed" }], failed: true });
    }
  });

  // parity: P08-032
  it("show Pi's diff with its line numbers", () => {
    const made = card("edit", { path: "p.ts", edits: [{ oldText: "old", newText: "new" }] }, "ok", { details: { diff: "      ...\n   34 import a\n-  35 old\n+  35 new\n+  36 more" } });
    expect(made.facts).toEqual([{ kind: "diff", added: 2, removed: 1 }]);
    expect(made.body).toEqual({ kind: "diff", lines: [{ kind: "gap", number: "", text: "" }, { kind: "context", number: "34", text: "import a" }, { kind: "removed", number: "35", text: "old" }, { kind: "added", number: "35", text: "new" }, { kind: "added", number: "36", text: "more" }] });
    expect(factMarks(made.facts[0]!)).toEqual([{ text: "+2", tone: "added" }, { text: "\u22121", tone: "removed" }]);
  });

  // parity: P08-033
  it("without a recorded diff compare the lines of each block", () => {
    const made = card("edit", { path: "p.ts", edits: [{ oldText: "keep\nold", newText: "keep\nnew" }, { oldText: "a\nb\nc\nd", newText: "a\nc\nx\nd" }] }, "ok");
    expect(made.body).toEqual({ kind: "diff", lines: [{ kind: "removed", number: "", text: "old" }, { kind: "added", number: "", text: "new" }, { kind: "gap", number: "", text: "" }, { kind: "removed", number: "", text: "b" }, { kind: "added", number: "", text: "x" }] });
  });

  // parity: P08-034
  it("that were written show their text from line 1", () => {
    const made = card("write", { path: "a.md", content: "# 제목\n\n본문\n" }, "ok");
    expect(made).toMatchObject({ body: { kind: "code", lines: ["# 제목", "", "본문"], firstLineNumber: 1 }, facts: [{ kind: "lines", count: 3 }] });
  });
});

describe("searches", () => {
  // parity: P08-035, P08-037
  it("in one file name it once and keep line numbers", () => {
    const made = card("grep", { pattern: "POST", path: "/work/app/log.tsv" }, "log.tsv:145: POST /a\nlog.tsv:146: POST /b\n\n[100 matches limit reached. Use limit=200 for more]");
    expect(made).toMatchObject({ title: text("\u201cPOST\u201d"), subject: "log.tsv", body: { kind: "matches", matches: [{ location: "145", text: "POST /a" }, { location: "146", text: "POST /b" }] }, note: { kind: "firstMatchesOnly", count: 100 } });
    expect(card("grep", { pattern: "x", path: "/work/app/src" }, "a.ts:1: x\n\n[50.0KB limit reached]")).toMatchObject({ subject: "src/a.ts", body: { matches: [{ location: "1", text: "x" }] } });
  });

  // parity: P08-035
  it("split a row at its file even when the text or the name looks like a line number", () => {
    const times = card("grep", { pattern: "start", path: "/work/app" }, "log.txt:8: start\nlog.txt-9- at 10:30:00 ok\nlog.txt-10- at 10:30: done");
    expect(times).toMatchObject({ body: { matches: [{ location: "8", text: "start" }, { location: "9", text: "at 10:30:00 ok" }, { location: "10", text: "at 10:30: done" }] }, facts: [{ kind: "matches", count: 1 }] });
    const dated = card("grep", { pattern: "y", path: "/work/app/notes" }, "2026-11-26-notes.md-3- intro\na.md:1: y\n2026-11-26-notes.md:4: y");
    expect(dated).toMatchObject({ body: { matches: [{ location: "2026-11-26-notes.md:3", text: "intro" }, { location: "a.md:1", text: "y" }, { location: "2026-11-26-notes.md:4", text: "y" }] }, facts: [{ kind: "matches", count: 2 }] });
    expect(card("grep", { pattern: "y", path: "/work/app/2026-11-26-notes.md" }, "2026-11-26-notes.md-3- intro\n2026-11-26-notes.md:4: y")).toMatchObject({ subject: "2026-11-26-notes.md", body: { matches: [{ location: "3" }, { location: "4" }] } });
  });

  // parity: P08-036, P08-037
  it("for names count items, and say an empty folder and nothing found", () => {
    expect(card("find", { pattern: "*.ts" }, "a.ts\nb.ts\n\n[1000 results limit reached. Use limit=2000 for more. 50.0KB limit reached]")).toMatchObject({ note: { kind: "firstMatchesOnly", count: 1000 }, facts: [{ kind: "items", count: 2 }] });
    expect(card("ls", { path: "/work/app/src" }, "a/\nb.ts\n\n[500 entries limit reached. Use limit=1000 for more]")).toMatchObject({ icon: "folder", title: text("src"), note: { kind: "firstItemsOnly", count: 500 }, facts: [{ kind: "items", count: 2 }] });
    expect(card("ls", { path: "/work/app/empty" }, "(empty directory)")).toMatchObject({ placeholder: "emptyFolder", facts: [], body: { kind: "none" } });
    expect(card("grep", { pattern: "x" }, "No matches found").placeholder).toBe("noMatches");
  });
});

describe("other tools", () => {
  // parity: P08-038
  it("list what is left of the tasks first", () => {
    const made = card("todo_write", { op: "patch" }, "left", { details: { tasks: [{ content: "Investigate", status: "completed" }, { content: "Ship", status: "in_progress" }, { content: "Tell", status: "pending" }] } });
    expect(made).toMatchObject({ title: { kind: "todoUpdated" }, body: { items: [{ status: "inProgress", text: "Ship" }, { status: "pending", text: "Tell" }, { status: "completed", text: "Investigate" }] }, facts: [{ kind: "progress", done: 1, total: 3 }] });
  });

  // parity: P08-039
  it("name what a script called and drop the runner's preamble", () => {
    const made = card("codemode", { code: "return 1" }, "Script completed\nWall time 0.1 seconds\nOutput:\n\ntrue", { details: { calls: [{ name: "mcp__orbitlab__slack_send" }] } });
    expect(made).toMatchObject({ title: { kind: "script", calls: ["slack_send"] }, commandIsShell: false, body: code("true") });
    expect(card("codemode", { code: "x()" }, "Script failed\nWall time 0.1 seconds\nScript error:\nboom", { failed: true })).toMatchObject({ facts: [{ kind: "failed" }], body: code("boom") });
  });

  // parity: P08-040
  it("name a subagent's role and task, and keep a batch's command", () => {
    const run = card("subagent", { command: 'subagent run worker --main -- "Fix the build"' }, "Started async subagent run #3 (worker). Do not poll.", { details: { launches: [{ agent: "worker", runId: 3 }] } });
    expect(run).toMatchObject({ icon: "agent", title: text("Fix the build"), subject: "worker", facts: [{ kind: "background", run: 3 }], body: { kind: "prose", lines: ["Fix the build"] }, command: [] });
    const command = 'subagent batch --agent verifier --task "run pnpm ct -- help"';
    expect(card("subagent", { command }, "Started async subagent run #4 (verifier).")).toMatchObject({ command: [command], title: text(command), facts: [{ kind: "background", run: 4 }] });
  });

  // parity: P08-041
  it("pair a question with its answer, and say when it was closed", () => {
    const args = { questions: [{ id: "scope", type: "radio", question: "Which scope?" }, { id: "rest", type: "checkbox", prompt: "What else?" }] };
    const made = card("ask_user_question", args, "| scope | Repo |", { details: { value: { scope: "Repo", rest: ["a", "b"] }, cancelled: false } });
    expect(made).toMatchObject({ title: { kind: "question" }, facts: [{ kind: "answers", count: 2 }], body: { answers: [{ question: "Which scope?", answer: "Repo" }, { question: "What else?", answer: "a, b" }] } });
    expect(card("ask_user_question", { ...args, title: "Scope" }, "", { details: { cancelled: true } })).toMatchObject({ title: text("Scope"), placeholder: "dismissed", body: { kind: "none" } });
  });

  // parity: P08-042
  it("list the sources of a web search by host", () => {
    const made = card("web_search", { queries: ["swift", "rust"] }, '## Query: "swift"\n\nSome text\nSource: Swift.org (https://www.swift.org/documentation/)\n', { details: { queries: ["swift", "rust"], totalResults: 4 } });
    expect(made).toMatchObject({ title: text("swift"), subject: "\u201cswift\u201d  \u201crust\u201d", body: { items: [{ title: "Swift.org", detail: "www.swift.org" }] }, facts: [{ kind: "results", count: 4 }] });
  });

  // parity: P08-043
  it("list what memory recalled with its scope and topic", () => {
    const made = card("memory_recall", { query: "release" }, "", { details: { matches: [{ title: "Release flow", scope: "project", topic: "ops" }, { title: "Bare" }] } });
    expect(made).toMatchObject({ title: text("\u201crelease\u201d"), body: { items: [{ title: "Release flow", detail: "project \u00b7 ops" }, { title: "Bare" }] }, facts: [{ kind: "items", count: 2 }] });
    expect(card("memory_recall", { id: "m1" }, "text").title).toEqual(text("m1"));
  });

  // parity: P08-044, P08-018
  it("of any other name show their first text argument and drop notes for the model", () => {
    const made = card("Task", { title: "Estimate costs", budget: 3 }, "task-1 queued\nAccepted. The result will arrive automatically as a later message; do not poll.");
    expect(made).toMatchObject({ title: text("Estimate costs"), context: "Task", body: { kind: "prose", lines: ["task-1 queued"] } });
    expect(card("Ping", {}, "")).toMatchObject({ title: text("Ping"), placeholder: "noOutput" });
  });
});

describe("the card in words", () => {
  // parity: P08-016, P08-059
  it("names its section by what the body is", () => {
    const section = (name: string, args: unknown, result: string, extra?: Extra) => bodySection(card(name, args, result, extra));
    expect(section("read", { path: "a" }, "x")).toBe("hud.toolCall.section.content");
    expect(section("write", { path: "a", content: "x" }, "")).toBe("hud.toolCall.section.written");
    expect(section("bash", { command: "a" }, "x")).toBe("hud.toolCall.section.output");
    expect(section("web_search", { query: "a" }, "Source: A (https://a.b/c)")).toBe("hud.toolCall.section.sources");
    expect(section("subagent", { command: "subagent run a -- b" }, "")).toBe("hud.toolCall.section.task");
    expect(section("bash", { command: "a" }, "")).toBeUndefined();
  });

  it("has words for every kind", () => {
    expect(titleText({ kind: "script", calls: [] })).toBe("hud.toolCall.title.script");
    expect(placeholderText("dismissed")).toBe("hud.toolCall.placeholder.dismissed");
    expect(noteText({ kind: "firstItemsOnly", count: 1 })).toBe("hud.toolCall.note.firstItemsOnly.one");
    expect(subjectText(card("subagent", { command: "subagent run a -- b" }, ""))).toBe("hud.toolCall.subject.agent");
    expect(factMarks({ kind: "image", type: "" })[0]!.text).toBe("hud.toolCall.fact.imageUnknown");
  });

  // parity: P08-050
  it("copies what the body shows", () => {
    expect(toolCardCopyText(card("edit", { path: "p" }, "", { details: { diff: " 1 a\n-2 b\n+2 c\n   ..." } }))).toBe("  a\n- b\n+ c\n...");
    expect(toolCardCopyText(card("todo_write", {}, "", { details: { tasks: [{ content: "가", status: "pending" }] } }))).toBe("- 가");
    expect(toolCardCopyText(card("ask_user_question", { questions: [{ id: "a", prompt: "Q" }] }, "", { details: { value: { a: "A" } } }))).toBe("Q: A");
    expect(toolCardCopyText(card("web_search", { query: "a" }, "Source: A (https://a.b/c)"))).toBe("A \u2014 a.b");
    expect(toolCardCopyText(card("grep", { pattern: "y" }, "a:1: y"))).toBe("1 y");
    expect(toolCardCopyText(card("bash", { command: "touch x" }, ""))).toBe("touch x");
  });
});
