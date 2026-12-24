#!/usr/bin/env node
// Checks contracts/windows-parity/ledger.jsonl and the `// parity:` comments that cite its rows.
// Fails on a malformed ledger line, a duplicate id, or a cited id that does not exist; prints coverage.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ledgerPath = path.join(root, "contracts/windows-parity/ledger.jsonl");
const CLASSES = new Set(["W", "W+S", "N", "H", "X"]);
const FIELDS = ["id", "chunk", "area", "behavior", "swift", "macApis", "hostLink", "persisted", "pinnedBy", "class", "windowsNotes"];
const SCAN_ROOTS = ["web", "agentd/src"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".git"]);
const ID = /^P\d{2}-\d{3}$/;

const errors = [];
const rows = new Map();
readFileSync(ledgerPath, "utf8").split("\n").forEach((line, index) => {
  if (line === "") return;
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    errors.push(`ledger line ${index + 1}: not JSON`);
    return;
  }
  for (const field of FIELDS) if (typeof row[field] !== "string") errors.push(`ledger line ${index + 1}: missing ${field}`);
  if (!ID.test(row.id ?? "")) errors.push(`ledger line ${index + 1}: bad id ${row.id}`);
  if (!CLASSES.has(row.class)) errors.push(`ledger line ${index + 1} (${row.id}): unknown class ${row.class}`);
  if (rows.has(row.id)) errors.push(`ledger line ${index + 1}: duplicate id ${row.id}`);
  rows.set(row.id, row);
});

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

const uncitedIndex = process.argv.indexOf("--uncited");
if (uncitedIndex !== -1) {
  const chunkPrefix = process.argv[uncitedIndex + 1] ?? "";
  for (const row of rows.values()) {
    if (row.chunk.startsWith(chunkPrefix) && !cited.has(row.id)) console.log(`${row.id}\t${row.class}\t${row.area}\t${row.behavior.slice(0, 140)}`);
  }
}

const byChunk = new Map();
const byClass = new Map();
for (const row of rows.values()) {
  const hit = cited.has(row.id) ? 1 : 0;
  const chunk = byChunk.get(row.chunk) ?? { total: 0, cited: 0 };
  chunk.total += 1;
  chunk.cited += hit;
  byChunk.set(row.chunk, chunk);
  const kind = byClass.get(row.class) ?? { total: 0, cited: 0 };
  kind.total += 1;
  kind.cited += hit;
  byClass.set(row.class, kind);
}
if (uncitedIndex === -1) {
  for (const [chunk, count] of byChunk) console.log(`${String(count.cited).padStart(4)} / ${String(count.total).padStart(4)}  ${chunk}`);
  console.log([...byClass].map(([name, count]) => `${name} ${count.cited}/${count.total}`).join("  "));
  console.log(`Windows parity: ${cited.size} of ${rows.size} rows cited by a test.`);
}
if (errors.length > 0) {
  for (const error of errors.slice(0, 50)) console.error(`error: ${error}`);
  console.error(`Windows parity check failed with ${errors.length} error(s).`);
  process.exit(1);
}
