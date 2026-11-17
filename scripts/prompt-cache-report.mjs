#!/usr/bin/env node
// Reads the `pi prompt cache` lines of agentd's log and says where prompt cache was lost and why.
// Developer tool, not product code. It reads log files on this Mac and prints a report; nothing is sent anywhere.
//
//   node scripts/prompt-cache-report.mjs                      every agentd.stdout.log* of this Mac
//   node scripts/prompt-cache-report.mjs --since 2026-11-16   only requests from that time on (any ISO time)
//   node scripts/prompt-cache-report.mjs path/to/log ...      these files instead
//
// What the lines mean is in agentd/src/runtime/prompt-cache-diagnostics.ts. How to read the report:
// - "hit" is cache read over everything sent. A request that rewrites its prefix with comparison "same" came
//   after the cache entry had expired (five minutes, an hour for the main agent): nothing changed.
// - "first" is the first request a daemon made for a session: a new session, or one resumed after Picky restarted
//   or a sleeping Pickle woke. A resumed one is a rewrite only because of the time that passed.
// - system_changed: the head of the request changed. The report groups them by the line that changed. Since
//   2026-11-17 Picky adds to the prompt as sections, so none is expected; one means something replaced the
//   prompt again (agentd/src/runtime/picky-prompt-sections.ts).
// - messages_changed with few missed tokens, in the turn after a section was appended: expected and small
//   (docs/memory-dreaming.md, known limits). A large one is a message that came or went; the report shows what
//   stood at that place before and after.

import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const sinceAt = args.indexOf("--since");
const since = sinceAt >= 0 ? Date.parse(args[sinceAt + 1]) : Number.NEGATIVE_INFINITY;
if (Number.isNaN(since)) {
  console.error("--since needs a time such as 2026-11-16 or 2026-11-16T01:49:00Z");
  process.exit(2);
}
const given = args.filter((arg, index) => !arg.startsWith("--") && index !== sinceAt + 1);
const logDir = join(homedir(), "Library/Application Support/Picky/Logs");
const files = given.length > 0
  ? given
  : readdirSync(logDir).filter((name) => /^agentd\.stdout\.log(\.\d+)?$/.test(name)).map((name) => join(logDir, name));

/** A request that missed fewer tokens than this lost one turn's tail, not its conversation. */
const SMALL_MISS_TOKENS = 5_000;

const requests = [];
for (const file of files) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes(" pi prompt cache ") || line.includes("diagnostics refused")) continue;
    const at = Date.parse(line.slice(0, 24));
    if (Number.isNaN(at)) continue;
    const fields = {};
    for (const [, key, value] of line.matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|\S+)/g)) {
      try {
        fields[key] = value.startsWith('"') ? JSON.parse(value) : Number(value);
      } catch {
        fields[key] = value;
      }
    }
    if (fields.provider !== "anthropic") continue;
    requests.push({ at, ...fields });
  }
}
requests.sort((a, b) => a.at - b.at);
// A session counts as resumed when the log has a request of it from before, in range or not.
const firstSeen = new Map();
for (const request of requests) if (!firstSeen.has(request.sessionId)) firstSeen.set(request.sessionId, request.at);
const inRange = requests.filter((request) => request.at >= since);
requests.length = 0;
requests.push(...inRange);
if (requests.length === 0) {
  console.log("No `pi prompt cache` lines in range.");
  process.exit(0);
}

const millions = (tokens) => `${(tokens / 1e6).toFixed(2)}M`;
const local = (at) => new Date(at).toLocaleString("sv-SE", { hour12: false }).slice(0, 16);
const count = (map, key, write) => {
  const entry = map.get(key) ?? { n: 0, write: 0 };
  entry.n += 1;
  entry.write += write;
  map.set(key, entry);
};
const table = (map, total) => [...map.entries()].sort((a, b) => b[1].write - a[1].write)
  .map(([key, { n, write }]) => `  ${String(n).padStart(6)}  ${millions(write).padStart(8)}  ${total ? `${((100 * write) / total).toFixed(1).padStart(5)}%  ` : ""}${key}`).join("\n");

console.log(`Prompt cache, ${local(requests[0].at)} to ${local(requests.at(-1).at)} (local time), ${requests.length} Anthropic requests\n`);

for (const who of ["main agent", "Pickles"]) {
  const mine = requests.filter((request) => (request.sessionId === "picky") === (who === "main agent"));
  if (mine.length === 0) continue;
  const read = mine.reduce((sum, request) => sum + (request.cacheRead ?? 0), 0);
  const write = mine.reduce((sum, request) => sum + (request.cacheWrite ?? 0), 0);
  const input = mine.reduce((sum, request) => sum + (request.input ?? 0), 0);
  const sessions = new Set(mine.map((request) => request.sessionId)).size;
  console.log(`${who}: ${mine.length} requests in ${sessions} session${sessions === 1 ? "" : "s"}, read ${millions(read)}, written ${millions(write)}, hit ${((100 * read) / (read + write + input)).toFixed(1)}%`);

  const byComparison = new Map();
  const bySystemLine = new Map();
  const byMessage = new Map();
  for (const request of mine) {
    const written = request.cacheWrite ?? 0;
    let kind = request.comparison ?? "unknown";
    if (kind === "first") kind = firstSeen.get(request.sessionId) === request.at ? "first (new session)" : "first (resumed session)";
    const small = (request.missedTokens ?? Number.POSITIVE_INFINITY) < SMALL_MISS_TOKENS;
    if (kind === "messages_changed" && small) kind = "messages_changed (one turn's tail)";
    count(byComparison, kind, written);
    if (request.comparison === "system_changed") {
      const line = String(request.systemDiff ?? "(no systemDiff: a build before 7bd4a17d6)").replace(/^\d+: /, "");
      count(bySystemLine, /^- \[(user|project|agent)\//.test(line) ? "a memory index line" : line.slice(0, 60), written);
    }
    if (request.comparison === "messages_changed" && !small) {
      const kindOf = (brief) => (brief === undefined ? "?" : String(brief).slice(0, 70));
      count(byMessage, request.messagesWas === undefined && request.messagesNow === undefined
        ? `${request.messagesDiff ?? "(no local difference)"}`
        : `was: ${kindOf(request.messagesWas)}  ->  now: ${kindOf(request.messagesNow)}`, written);
    }
  }
  console.log(`  requests   written  share   what Anthropic said\n${table(byComparison, write)}`);
  if (bySystemLine.size > 0) console.log(`  system_changed, by the line of the system prompt that changed:\n${table(bySystemLine)}`);
  if (byMessage.size > 0) console.log(`  messages_changed (large), by what stood at the place that changed:\n${table(byMessage)}`);
  console.log("");
}
