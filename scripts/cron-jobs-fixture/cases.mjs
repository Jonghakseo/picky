// The Cron folders both sides read. `{cron}` is the folder itself and `{root}` the one around it; both are filled in where a case is laid out.
// Usage: node cases.mjs <output file>
import { writeFileSync } from "node:fs";

let seed = 20261225;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const chance = (share) => random() < share;
const pick = (list) => list[Math.floor(random() * list.length)];

const START = "2026-09-01T00:00:00.000Z";
const END = "2026-10-01T00:00:00.000Z";
const day = (index, ms = 0) => new Date(Date.UTC(2026, 7, 25 + index, 9, index % 60, 0, ms)).toISOString();
const logName = (iso) => `${iso.replace(/[:.]/g, "-")}.log`;
const job = (id, fields = {}) => ({ id, name: id, enabled: true, schedule: "0 9 * * *", ...fields });
const store = (jobs, history = [], version = 2) => JSON.stringify({ version, jobs, ...(version === 2 ? { history } : {}) });
const cases = [];
const add = (name, fields) => cases.push({ name, start: START, end: END, files: {}, folders: [], links: {}, instructions: [], createFolders: [], ...fields });

add("no file", {});
for (const [name, jobs] of Object.entries({
  "empty file": "", "no json": "{", "not an object": "[]", "no version": '{"jobs":[]}', "version 1": store([job("a")], [], 1), "empty version 1": store([], [], 1), "version 2": store([job("a")]),
  "version 2 without history": '{"version":2,"jobs":[]}', "empty version 2": store([]), "version 3": '{"version":3,"jobs":[],"history":[]}', "version as text": '{"version":"2","jobs":[],"history":[]}',
  "job without a name": '{"version":2,"jobs":[{"id":"a","enabled":true}],"history":[]}', "job without enabled": '{"version":2,"jobs":[{"id":"a","name":"a"}],"history":[]}',
  "wrong type in a field": store([job("a", { lastExitCode: "1" })]), "fraction as exit code": store([job("a", { lastExitCode: 1.5 })]), "nulls": store([job("a", { schedule: null, runAt: null, lastRunAt: null, running: null, guard: null, cwd: null })]),
  "unknown fields": store([job("a", { futureField: { deep: [1] } })]), "history only": store([], [job("done", { enabled: false, disabledReason: "completed_once", completedAt: day(3) })]),
})) add(name, { jobs });

// How a status, a blocker, and an order come out of the stored fields.
const status = [
  { running: true }, { running: true, lastExitCode: 1 }, { running: true, enabled: false }, { lastExitCode: 0 }, { lastExitCode: 7 }, { lastExitCode: -1 }, { disabledReason: "error" }, { disabledReason: "error", enabled: false },
  { disabledReason: "completed_once", enabled: false }, { completedAt: day(1) }, { completedAt: "yesterday" }, { completedAt: day(1), lastExitCode: 2 }, { enabled: false }, { enabled: false, disabledReason: "user_disabled" },
];
status.forEach((fields, index) => add(`status ${index}`, { jobs: store([job("a", fields)]) }));
const dates = ["2026-09-18T09:00:00.000Z", "2026-09-18T09:00:00Z", "2026-09-18T18:00:00+09:00", "2026-09-18T18:00:00.5+09:00", "2026-09-18T09:00:00", "2026-09-18", "2026-09-18 09:00:00Z", "", "2026-13-01T00:00:00Z", "2026-09-18T18:00:00+0900", " 2026-09-18T09:00:00Z"];
dates.forEach((at, index) => add(`date ${index}`, { jobs: store([job("a", { nextRunAt: at, lastRunAt: at, createdAt: at })]) }));
const blockers = [
  { cwd: "{root}/there" }, { cwd: "{root}/gone" }, { cwd: "{root}/file" }, { cwd: "relative/gone" }, { cwd: "" }, { cwd: "{root}/gone", enabled: false }, { cwd: "{root}/gone", running: true },
  { cwd: "{root}/gone", guard: "./check.sh", guardErrorStreak: 4, guardErrorSince: day(1), lastGuardAt: day(2), lastGuardError: "exit 2" }, { cwd: "{root}/there", guard: "./check.sh", guardErrorStreak: 3, lastGuardError: "exit 2" },
  { guard: "./check.sh", guardErrorStreak: 2, lastGuardError: "exit 2" }, { guard: "", guardErrorStreak: 9 }, { guardErrorStreak: 9 }, { cwd: "{root}/gone", guard: "./check.sh", guardErrorStreak: -2, lastGuardError: "old" }, { cwd: "{root}/gone/deeper" },
];
blockers.forEach((fields, index) => add(`blocker ${index}`, { jobs: store([job("a", fields)], [job("b", { ...fields, enabled: true })]), files: { "{root}/file": "x" }, folders: ["{root}/there"], createFolders: ["a", "b"] }));

// Names and prompts.
const names = ["Daily report", "daily-report", "daily_report-2", "report", "a.b", "-", "한글-이름", "two words-x", "tab\tx-y"];
const prompts = [
  "# Title\n\nText", "\n\n  # Title.  \n", "Text\n# Late", "#No space", "# ", "# ...", "# Title...", "## Second", `# ${"long ".repeat(60)}`, `# ${"👩‍👩‍👧‍👦".repeat(130)}`, "# 제목입니다.\r\nText", "", "   \n\t\n# After blanks", "#  Two  spaces ", "\u00a0# Wide", "# a\u2028b", "\ufeff# Marked",
  `${"\n".repeat(1100)}# Too late`, `# ${"가".repeat(500)}`,
];
names.forEach((name, index) => add(`name ${index}`, { jobs: store([job("a", { name, promptFile: "{cron}/prompts/a.md" })]), files: { "{cron}/prompts/a.md": "# From the prompt\n" } }));
prompts.forEach((text, index) => add(`prompt ${index}`, { jobs: store([job("a-b", { promptFile: "{cron}/prompts/a.md" })]), files: { "{cron}/prompts/a.md": text }, instructions: [{ id: "a-b" }] }));

// Which files may be opened.
const targets = ["{cron}/prompts/a.md", "{cron}/prompts/none.md", "{cron}/prompts", "{cron}", "{root}/outside.md", "{cron}/prompts/../prompts/a.md", "prompts/a.md", "{cron}/prompts/a.md/deeper", "{cron}/big.md", "{cron}/limit.md", "{cron}/folder.md", ""];
targets.forEach((promptFile, index) => add(`path ${index}`, {
  jobs: store([job("a-b", { promptFile })]), folders: ["{cron}/folder.md"], instructions: [{ id: "a-b" }],
  files: { "{cron}/prompts/a.md": "# Fine\n", "{root}/outside.md": "# Outside\n", ...(promptFile.includes("big") ? { "{cron}/big.md": { repeat: "x", count: 256 * 1024 + 1 } } : {}), ...(promptFile.includes("limit") ? { "{cron}/limit.md": { repeat: "x", count: 256 * 1024 } } : {}) },
}));
add("prompt is a link", { jobs: store([job("a-b", { promptFile: "{cron}/link.md" })]), files: { "{root}/outside.md": "# Outside\n" }, links: { "{cron}/link.md": "{root}/outside.md" }, instructions: [{ id: "a-b" }] });
add("prompt folder is a link", { jobs: store([job("a-b", { promptFile: "{cron}/prompts/a.md" })]), files: { "{root}/other/a.md": "# Outside\n" }, links: { "{cron}/prompts": "{root}/other" }, instructions: [{ id: "a-b" }] });
add("run folder is a link", { jobs: store([job("a")]), files: { [`{root}/other/${logName(day(20))}`]: "# cron run: a\nexitCode: 0\n" }, links: { "{cron}/runs/a": "{root}/other" } });
add("prompt is no text", { jobs: store([job("a-b", { promptFile: "{cron}/prompts/a.md" })]), files: { "{cron}/prompts/a.md": { hex: "23204120ff0a" } }, instructions: [{ id: "a-b" }] });

// Run logs.
const heads = [
  "# cron run: a\nstartedAt: x\nexitCode: 0\n\n## stdout\nexitCode: 9\n", "# cron run: a\nexitCode: 3\n", "# cron run: a\nexitCode: +4\n", "# cron run: a\nexitCode: x\n", "# cron run: a\nexitCode: 1\nexitCode: 2\n", "# cron run: a\n\nexitCode: 1\n", "# cron run: a",
  "# cron run: other\nexitCode: 0\n", "# cron run failure: a\nfailedAt: x\n", "# cron session delivery: a\noutcome: queued\n", "something else", "", "# cron run: a\r\nexitCode: 0\r\n",
];
heads.forEach((text, index) => add(`log ${index}`, { jobs: store([job("a")]), files: { [`{cron}/runs/a/${logName(day(20))}`]: text } }));
const ok = "# cron run: a\nexitCode: 0\n\n";
const links = [
  { lastRunLog: `{cron}/runs/a/${logName(day(20))}` }, { lastRunLog: `{cron}/runs/a/${logName(day(21))}` }, { lastRunLog: `{cron}/runs/b/${logName(day(20))}` }, { lastRunLog: `runs/a/${logName(day(20))}` }, { lastRunLog: `{cron}/runs/a/../a/${logName(day(20))}` },
  { lastRunLog: `{cron}/runs/a/named.log` }, { lastRunLog: `{cron}/runs/a/${logName(day(1))}` }, {}, { lastRunLog: `{root}/runs/a/${logName(day(20))}` },
];
links.forEach((fields, index) => add(`latest run ${index}`, {
  jobs: store([job("a", { ...fields, lastRunAt: day(20, 500), lastExitCode: 5, promptFile: "{cron}/prompts/a.md", lastRunPromptFile: index % 2 ? "{cron}/runs/a/t.prompt.md" : "{cron}/runs/a/gone.prompt.md" })]),
  files: { [`{cron}/runs/a/${logName(day(20))}`]: ok, "{cron}/prompts/a.md": "now", "{cron}/runs/a/t.prompt.md": "then", "{cron}/runs/a/notes.txt": "x", "{cron}/runs/a/.hidden.log": "x" },
  instructions: [{ id: "a" }, { id: "a", runAt: day(20) }, { id: "a", runAt: day(20, 500) }, { id: "a", runAt: day(21) }, { id: "a", runAt: day(2) }],
}));
["..", ".", "", "a/b"].forEach((id, index) => add(`id ${index}`, { jobs: store([job(id, { name: "x", lastRunAt: day(20) })]) }));
add("few reads", { maxLogReads: 2, jobs: store([job("a"), job("b")]), files: Object.fromEntries(["a", "b"].flatMap((id) => [10, 11].map((at) => [`{cron}/runs/${id}/${logName(day(at))}`, `# cron run: ${id}\nexitCode: 0\n`]))) });
[day(7), day(37), START, END].forEach((at, index) => add(`edge ${index}`, { jobs: store([job("a")]), files: { [`{cron}/runs/a/${logName(at)}`]: ok } }));

// Whole folders, as they come.
for (let round = 0; round < 120; round += 1) {
  const files = {};
  const make = (id, finished) => {
    const at = day(Math.floor(random() * 40), Math.floor(random() * 1000));
    const log = `{cron}/runs/${id}/${logName(at)}`;
    const ran = chance(0.6);
    if (ran && chance(0.8)) files[log] = `# cron run: ${id}\nexitCode: ${pick([0, 0, 1])}\n\n`;
    if (chance(0.7)) files[`{cron}/prompts/${id}.md`] = pick(prompts.slice(0, 8));
    return job(id, {
      name: pick([id, `Job ${id}`, `job ${id}`, `${id}-check`, "Same", "same"]), enabled: !finished && chance(0.8), promptFile: `{cron}/prompts/${id}.md`,
      ...(chance(0.7) ? { nextRunAt: pick([day(12), day(13), at]) } : {}), ...(ran ? { lastRunAt: pick([at, day(9)]), lastRunLog: log, lastExitCode: pick([0, 0, 2]) } : {}), ...(chance(0.1) ? { running: true } : {}),
      ...(finished ? { disabledReason: "completed_once", completedAt: at, once: true } : {}), ...(chance(0.3) ? { guard: "test", guardErrorStreak: Math.floor(random() * 6), lastGuardError: "exit 2" } : {}),
      ...(chance(0.3) ? { cwd: pick(["{root}/there", "{root}/gone"]) } : {}), ...(chance(0.3) ? { scope: pick(["user", "project", "session"]), sessionId: "s1", ...(chance(0.5) ? { sessionFile: "/s/1.jsonl" } : {}) } : {}), timezone: "Asia/Seoul",
    });
  };
  const count = 1 + Math.floor(random() * 7);
  add(`folder ${round}`, { jobs: store(Array.from({ length: count }, (_, index) => make(`j${index}`, false)), Array.from({ length: Math.floor(random() * 4) }, (_, index) => make(`h${index}`, true))), files, folders: ["{root}/there"] });
}
writeFileSync(process.argv[2], `[\n${cases.map((entry) => JSON.stringify(entry)).join(",\n")}\n]\n`);
