#!/usr/bin/env node
// Checks contracts/windows-parity/ledger.jsonl, the `// parity:` comments that cite its rows, and differences.jsonl, the rows Windows
// meets in another way or not at all. Fails on a malformed line, a duplicate or unknown id, and a row that is both cited and a difference.
//
//   node scripts/check-windows-parity.mjs                         the check, after its self-test, and the counts per chunk
//   node scripts/check-windows-parity.mjs --uncited [chunk]       the open rows: neither cited nor a difference
//   node scripts/check-windows-parity.mjs --differences [chunk]   the differences: id, status, package, the Mac, Windows, the reason
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ledgerPath = path.join(root, "contracts/windows-parity/ledger.jsonl");
const differencesPath = path.join(root, "contracts/windows-parity/differences.jsonl");
const CLASSES = new Set(["W", "W+S", "N", "H", "X"]);
const FIELDS = ["id", "chunk", "area", "behavior", "swift", "macApis", "hostLink", "persisted", "pinnedBy", "class", "windowsNotes"];
const SCAN_ROOTS = ["web", "windows/shell/src", "agentd/src", "agentd/vendor/async-task-providers/tests"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".git"]);
const ID = /^P\d{2}-\d{3}$/;

const DIFFERENCE_FIELDS = ["id", "status", "windows", "reason"];
const STATUSES = new Set(["proposed", "approved"]);

/** The rows of a JSON-lines file by id. `problems` says what is wrong with one row; a second row with an id is refused. */
function readRows(text, name, problems, errors) {
  const rows = new Map();
  text.split(/\r?\n/).forEach((line, index) => {
    if (line === "") return;
    const where = `${name} line ${index + 1}`;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      row = undefined;
    }
    if (typeof row !== "object" || row === null) {
      errors.push(`${where}: not a JSON object`);
      return;
    }
    for (const problem of problems(row)) errors.push(`${where} (${row.id}): ${problem}`);
    if (rows.has(row.id)) errors.push(`${where}: duplicate id ${row.id}`);
    rows.set(row.id, row);
  });
  return rows;
}

function ledgerProblems(row) {
  const problems = FIELDS.filter((field) => typeof row[field] !== "string").map((field) => `missing ${field}`);
  if (!ID.test(row.id ?? "")) problems.push("bad id");
  if (!CLASSES.has(row.class)) problems.push(`unknown class ${row.class}`);
  return problems;
}

function differenceProblems(row) {
  const isText = (value) => typeof value === "string" && value.trim() !== "";
  const problems = DIFFERENCE_FIELDS.filter((field) => !isText(row[field])).map((field) => `missing ${field}`);
  if (isText(row.status) && !STATUSES.has(row.status)) problems.push(`unknown status ${row.status}`);
  if ("package" in row && !isText(row.package)) problems.push("empty package (leave it out when nothing is built)");
  for (const field of Object.keys(row)) if (field !== "package" && !DIFFERENCE_FIELDS.includes(field)) problems.push(`unknown field ${field}`);
  return problems;
}

/** `cited`: id -> the places that cite it. */
function differenceConflicts(differences, rows, cited) {
  return [...differences.keys()].flatMap((id) => [
    ...(rows.has(id) ? [] : [`differences.jsonl: ${id} is not in the ledger`]),
    ...(cited.has(id) ? [`differences.jsonl: ${id} is a difference and is cited at ${cited.get(id)[0]}; remove one of the two`] : []),
  ]);
}

const stateOf = (id, cited, differences) => (cited.has(id) ? "cited" : differences.get(id)?.status ?? "open");

function count(rows, stateOfRow) {
  const counts = { total: 0, cited: 0, approved: 0, proposed: 0, open: 0 };
  for (const row of rows) {
    counts.total += 1;
    counts[stateOfRow(row.id)] += 1;
  }
  return counts;
}

function selfTest() {
  const good = { id: "P01-001", status: "proposed", windows: "nothing", reason: "Windows has no such thing." };
  const rows = new Map(["P01-001", "P01-002", "P01-003", "P01-004"].map((id) => [id, { id }]));
  const errorsOf = (lines, cited = new Map()) => {
    const errors = [];
    const differences = readRows(lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"), "differences.jsonl", differenceProblems, errors);
    return [...errors, ...differenceConflicts(differences, rows, cited)];
  };
  const passes = [[], [good], [{ ...good, status: "approved", package: "S2" }], [good, "", { ...good, id: "P01-002" }]];
  const fails = [
    ...DIFFERENCE_FIELDS.map((field) => [{ ...good, [field]: undefined }]),
    [{ ...good, windows: " " }], [{ ...good, status: "agreed" }], [{ ...good, package: "" }], [{ ...good, note: "x" }],
    [{ ...good, id: "P01-999" }], [good, good], ["{"], ["null"],
  ];
  for (const lines of passes) if (errorsOf(lines).length > 0) throw new Error(`self-test: refused ${JSON.stringify(lines)}: ${errorsOf(lines)}`);
  for (const lines of fails) if (errorsOf(lines).length === 0) throw new Error(`self-test: let through ${JSON.stringify(lines)}`);
  const cited = new Map([["P01-001", ["a.test.ts:1"]]]);
  if (errorsOf([good], cited).length === 0) throw new Error("self-test: let through a row that is cited and a difference");
  const differences = new Map([["P01-002", { status: "approved" }], ["P01-003", { status: "proposed" }]]);
  const counts = JSON.stringify(count(rows.values(), (id) => stateOf(id, cited, differences)));
  if (counts !== '{"total":4,"cited":1,"approved":1,"proposed":1,"open":1}') throw new Error(`self-test: counted ${counts}`);
}
selfTest();

const errors = [];
const rows = readRows(readFileSync(ledgerPath, "utf8"), "ledger", ledgerProblems, errors);
const differences = readRows(readFileSync(differencesPath, "utf8"), "differences.jsonl", differenceProblems, errors);

function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) yield* sourceFiles(full);
    else if (/\.(ts|tsx|mts|mjs)$/.test(name)) yield full;
  }
}

const cited = new Map();
for (const scanRoot of SCAN_ROOTS) {
  const dir = path.join(root, scanRoot);
  try {
    statSync(dir);
  } catch {
    continue;
  }
  for (const file of sourceFiles(dir)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      const match = /\/\/\s*parity:\s*(.+)$/.exec(line);
      if (!match) return;
      for (const raw of match[1].split(",")) {
        const id = raw.trim();
        const where = `${path.relative(root, file)}:${index + 1}`;
        if (!ID.test(id)) errors.push(`${where}: "${id}" is not a ledger id (write ids separated by commas)`);
        else if (!rows.has(id)) errors.push(`${where}: ${id} is not in the ledger`);
        else cited.set(id, [...(cited.get(id) ?? []), where]);
      }
    });
  }
}

errors.push(...differenceConflicts(differences, rows, cited));

/** The chunk prefix after a flag (none: every chunk), or undefined without the flag. */
const chunkAfter = (flag) => {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1] ?? "";
};
const state = (id) => stateOf(id, cited, differences);
const uncited = chunkAfter("--uncited");
const listed = chunkAfter("--differences");
if (uncited !== undefined) {
  for (const row of rows.values()) {
    if (row.chunk.startsWith(uncited) && state(row.id) === "open") console.log(`${row.id}\t${row.class}\t${row.area}\t${row.behavior.slice(0, 140)}`);
  }
}
if (listed !== undefined) {
  for (const { id, status, windows, reason, package: owner } of differences.values()) {
    if (rows.get(id)?.chunk.startsWith(listed)) console.log([id, status, owner ?? "-", rows.get(id).behavior.slice(0, 140), windows, reason].join("\t"));
  }
}
if (uncited === undefined && listed === undefined) {
  const groups = (key) => [...new Set([...rows.values()].map((row) => row[key]))].map((name) => [name, count([...rows.values()].filter((row) => row[key] === name), state)]);
  const line = (counts, name) => [counts.total, counts.cited, counts.approved, counts.proposed, counts.open].map((number) => String(number).padStart(8)).join("") + `  ${name}`;
  console.log(["rows", "cited", "approved", "proposed", "open"].map((name) => name.padStart(8)).join("") + "  chunk");
  for (const [chunk, counts] of groups("chunk")) console.log(line(counts, chunk));
  const total = count(rows.values(), state);
  console.log(line(total, "all"));
  console.log(groups("class").map(([name, counts]) => `${name} ${counts.cited}/${counts.total}`).join("  "));
  console.log(`Windows parity: ${total.cited} of ${total.total} rows cited by a test, ${total.approved} approved and ${total.proposed} proposed differences, ${total.open} open.`);
}
if (errors.length > 0) {
  for (const error of errors.slice(0, 50)) console.error(`error: ${error}`);
  console.error(`Windows parity check failed with ${errors.length} error(s).`);
  process.exit(1);
}
