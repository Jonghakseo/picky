#!/usr/bin/env node
// Checks contracts/windows-parity/ledger.jsonl, the `// parity:` comments that cite its rows, differences.jsonl, the rows Windows
// meets in another way or not at all, and audit.jsonl, what a reader other than the author found each citation to prove. Fails on a
// malformed line, a duplicate or unknown id, and a row that is both cited and a difference.
//
//   node scripts/check-windows-parity.mjs                         the check, after its self-test, and the counts per chunk
//   node scripts/check-windows-parity.mjs --uncited [chunk]       the open rows: neither cited nor a difference
//   node scripts/check-windows-parity.mjs --differences [chunk]   the differences: id, status, package, the Mac, Windows, the reason
//   node scripts/check-windows-parity.mjs --unproven [chunk]      the cited rows an audit did not find proven: id, finding, what is missing
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ledgerPath = path.join(root, "contracts/windows-parity/ledger.jsonl");
const differencesPath = path.join(root, "contracts/windows-parity/differences.jsonl");
const auditPath = path.join(root, "contracts/windows-parity/audit.jsonl");
const CLASSES = new Set(["W", "W+S", "N", "H", "X"]);
const FIELDS = ["id", "chunk", "area", "behavior", "swift", "macApis", "hostLink", "persisted", "pinnedBy", "class", "windowsNotes"];
const SCAN_ROOTS = ["web", "windows/shell/src", "agentd/src", "agentd/vendor/async-task-providers/tests"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".git"]);
const ID = /^P\d{2}-\d{3}$/;

const DIFFERENCE_FIELDS = ["id", "status", "windows", "reason"];
const STATUSES = new Set(["proposed", "approved"]);
const VERDICTS = new Set(["proves", "partial", "does-not-prove", "wrong-layer"]);
const AUDIT_FIELDS = ["id", "verdict", "inProduct", "missing"];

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

function auditProblems(row) {
  const problems = [];
  if (!ID.test(row.id ?? "")) problems.push("bad id");
  if (!VERDICTS.has(row.verdict)) problems.push(`unknown verdict ${row.verdict}`);
  if (typeof row.inProduct !== "boolean") problems.push("inProduct is not true or false");
  if ("missing" in row && !(typeof row.missing === "string" && row.missing.trim() !== "")) problems.push("empty missing (leave it out)");
  if ("missing" in row && row.verdict === "proves") problems.push("a row that is proven misses nothing");
  for (const field of Object.keys(row)) if (!AUDIT_FIELDS.includes(field)) problems.push(`unknown field ${field}`);
  return problems;
}

/**
 * What the audit says of a cited row: `proven` (its test proves it, on a path the product takes), `outside` (the test runs a part the
 * shipped pages or the Host never reach, whatever it proves there), `part`, `unproven`, or `unread` (cited after the audit).
 */
function auditState(finding) {
  if (!finding) return "unread";
  if (!finding.inProduct) return "outside";
  return finding.verdict === "proves" ? "proven" : finding.verdict === "partial" ? "part" : "unproven";
}

/** `cited`: id -> the places that cite it. */
function differenceConflicts(differences, rows, cited) {
  return [...differences.keys()].flatMap((id) => [
    ...(rows.has(id) ? [] : [`differences.jsonl: ${id} is not in the ledger`]),
    ...(cited.has(id) ? [`differences.jsonl: ${id} is a difference and is cited at ${cited.get(id)[0]}; remove one of the two`] : []),
  ]);
}

const stateOf = (id, cited, differences) => (cited.has(id) ? "cited" : differences.get(id)?.status ?? "open");

function count(rows, stateOfRow, auditOfRow = () => "unread") {
  const counts = { total: 0, cited: 0, approved: 0, proposed: 0, open: 0, proven: 0, part: 0, unproven: 0, outside: 0, unread: 0 };
  for (const row of rows) {
    counts.total += 1;
    const state = stateOfRow(row.id);
    counts[state] += 1;
    if (state === "cited") counts[auditOfRow(row.id)] += 1;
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
  const { total, cited: citedRows, approved, proposed, open } = count(rows.values(), (id) => stateOf(id, cited, differences));
  if ([total, citedRows, approved, proposed, open].join() !== "4,1,1,1,1") throw new Error(`self-test: counted ${[total, citedRows, approved, proposed, open]}`);

  const finding = { id: "P01-001", verdict: "partial", inProduct: true, missing: "The second clause is not asserted." };
  const auditErrors = (line) => {
    const errors = [];
    readRows(typeof line === "string" ? line : JSON.stringify(line), "audit.jsonl", auditProblems, errors);
    return errors;
  };
  for (const line of [finding, { id: "P01-002", verdict: "proves", inProduct: false }]) if (auditErrors(line).length > 0) throw new Error(`self-test: refused ${JSON.stringify(line)}: ${auditErrors(line)}`);
  for (const line of [{ ...finding, verdict: "fine" }, { ...finding, verdict: "proves" }, { ...finding, inProduct: "yes" }, { ...finding, missing: "" }, { ...finding, note: "x" }, { ...finding, id: "one" }, "{"]) {
    if (auditErrors(line).length === 0) throw new Error(`self-test: let through ${JSON.stringify(line)}`);
  }
  const states = ["proves", "partial", "does-not-prove", "wrong-layer"].map((verdict) => auditState({ verdict, inProduct: true })).join();
  if (states !== "proven,part,unproven,unproven" || auditState({ verdict: "proves", inProduct: false }) !== "outside" || auditState(undefined) !== "unread") throw new Error(`self-test: audit states ${states}`);
  // Only cited rows are counted: a finding for a row that is a difference or open by now says nothing.
  const audited = count(rows.values(), (id) => stateOf(id, cited, differences), (id) => auditState(id === "P01-001" ? finding : { verdict: "proves", inProduct: true }));
  if ([audited.proven, audited.part, audited.unproven, audited.outside, audited.unread].join() !== "0,1,0,0,0") throw new Error("self-test: counted the audit of rows that are not cited");
}
selfTest();

const errors = [];
const rows = readRows(readFileSync(ledgerPath, "utf8"), "ledger", ledgerProblems, errors);
const differences = readRows(readFileSync(differencesPath, "utf8"), "differences.jsonl", differenceProblems, errors);
/** Absent in a tree from before the audit. */
const auditText = (() => {
  try {
    return readFileSync(auditPath, "utf8");
  } catch {
    return undefined;
  }
})();
const audit = readRows(auditText ?? "", "audit.jsonl", auditProblems, errors);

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
for (const id of audit.keys()) if (ID.test(id) && !rows.has(id)) errors.push(`audit.jsonl: ${id} is not in the ledger`);

/** The chunk prefix after a flag (none: every chunk), or undefined without the flag. */
const chunkAfter = (flag) => {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1] ?? "";
};
const state = (id) => stateOf(id, cited, differences);
const audited = (id) => auditState(audit.get(id));
const uncited = chunkAfter("--uncited");
const listed = chunkAfter("--differences");
const unproven = chunkAfter("--unproven");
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
if (unproven !== undefined) {
  for (const row of rows.values()) {
    const finding = audit.get(row.id);
    if (!row.chunk.startsWith(unproven) || state(row.id) !== "cited" || ["proven", "unread"].includes(audited(row.id))) continue;
    console.log([row.id, audited(row.id), finding.verdict, finding.missing ?? ""].join("\t"));
  }
}
if (uncited === undefined && listed === undefined && unproven === undefined) {
  const groups = (key) => [...new Set([...rows.values()].map((row) => row[key]))].map((name) => [name, count([...rows.values()].filter((row) => row[key] === name), state, audited)]);
  const columns = ["total", "cited", ...(auditText === undefined ? [] : ["proven"]), "approved", "proposed", "open"];
  const line = (counts, name) => columns.map((column) => String(counts[column]).padStart(9)).join("") + `  ${name}`;
  console.log(columns.map((name) => (name === "total" ? "rows" : name).padStart(9)).join("") + "  chunk");
  for (const [chunk, counts] of groups("chunk")) console.log(line(counts, chunk));
  const total = count(rows.values(), state, audited);
  console.log(line(total, "all"));
  console.log(groups("class").map(([name, counts]) => `${name} ${counts.cited}/${counts.total}`).join("  "));
  console.log(`Windows parity: ${total.cited} of ${total.total} rows cited by a test, ${total.approved} approved and ${total.proposed} proposed differences, ${total.open} open.`);
  if (auditText !== undefined) {
    const stale = [...audit.keys()].filter((id) => state(id) !== "cited").length;
    console.log(
      `Audit of the cited rows: ${total.proven} proven, ${total.part} in part, ${total.unproven} not proven, ${total.outside} tested outside the product, ${total.unread} not read yet` +
        (stale > 0 ? ` (${stale} ${stale === 1 ? "finding is for a row" : "findings are for rows"} no longer cited).` : "."),
    );
  }
}
if (errors.length > 0) {
  for (const error of errors.slice(0, 50)) console.error(`error: ${error}`);
  console.error(`Windows parity check failed with ${errors.length} error(s).`);
  process.exit(1);
}
