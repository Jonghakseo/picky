#!/usr/bin/env node
// Lists what changed upstream for every project in third-party/watchlist.json since the last weekly review, for the
// review in third-party/weekly-review.md. It reads, never writes the repository.
//
// Baseline per upstream: the `since` time stored in the newest GitHub issue labelled third-party-review (a
// `<!-- third-party-review-state: {...} -->` comment), else the publish time of the pinned version, else 30 days ago.
// Sources: npm versions for upstreams with an npm name, GitHub releases (filtered by tagPrefix) otherwise, and
// commits on the default branch for repositories that publish no releases.
//
// Usage: node scripts/third-party-upstream-report.mjs [--out <file.json>] [--repo owner/name]
// Prints a markdown summary. Exit 0 when something is new, 1 when nothing is, 2 when every lookup failed.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const outFile = arg("--out");
const repoFilter = arg("--repo");
const GITHUB_REPO = "Jonghakseo/picky";
const LABEL = "third-party-review";
const STATE_MARKER = /<!-- third-party-review-state: (\{[\s\S]*?\}) -->/;
const FIRST_RUN_DAYS = 30;
const MAX_ITEMS = 15;
const CONCURRENCY = 6;

async function json(command, args) {
  const { stdout } = await run(command, args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(stdout);
}

const gh = (endpoint) => json("gh", ["api", endpoint]);

async function previousState() {
  try {
    const issues = await json("gh", [
      "issue", "list", "--repo", GITHUB_REPO, "--label", LABEL, "--state", "all", "--limit", "1", "--json", "number,body",
    ]);
    const match = issues[0]?.body?.match(STATE_MARKER);
    return match ? { issue: issues[0].number, upstreams: JSON.parse(match[1]).upstreams ?? {} } : { upstreams: {} };
  } catch (error) {
    return { upstreams: {}, error: `could not read the last ${LABEL} issue: ${error.message.split("\n")[0]}` };
  }
}

/** One record per upstream (repo + npm name), with every watchlist entry that relies on it. */
function upstreams(watchlist) {
  const byKey = new Map();
  for (const entry of watchlist.entries) {
    for (const upstream of entry.upstreams) {
      if (repoFilter && upstream.repo !== repoFilter) continue;
      const key = upstream.npm ? `npm:${upstream.npm}` : `github:${upstream.repo}`;
      if (!byKey.has(key)) byKey.set(key, { key, ...upstream, entries: [], pinned: undefined });
      const record = byKey.get(key);
      record.entries.push(entry.id);
      if (entry.upstreams.length === 1 && entry.version) record.pinned = entry.version;
    }
  }
  return [...byKey.values()];
}

const firstRunSince = () => new Date(Date.now() - FIRST_RUN_DAYS * 86_400_000).toISOString();
const short = (text) => (text ?? "").split("\n")[0].trim().slice(0, 140);

async function npmChanges(record, since) {
  const view = await json("npm", ["view", record.npm, "time", "repository.url", "--json"]);
  const times = view.time ?? view;
  const versions = Object.entries(times).filter(([version]) => !["created", "modified"].includes(version));
  const pinnedTime = record.pinned ? times[record.pinned] : undefined;
  const baseline = since ?? pinnedTime ?? firstRunSince();
  const items = versions
    .filter(([, time]) => time > baseline)
    .sort(([, a], [, b]) => (a < b ? -1 : 1))
    .map(([version, time]) => ({
      kind: "npm-version",
      id: version,
      date: time,
      url: `https://www.npmjs.com/package/${record.npm}/v/${version}`,
    }));
  return { baseline, items };
}

async function pinnedReleaseTime(record, releases) {
  if (!record.pinned) return undefined;
  const version = record.pinned.replace(/^v/, "");
  const match = releases.find((release) => release.tag_name.replace(record.tagPrefix ?? "", "").replace(/^v/, "") === version);
  if (match) return match.published_at;
  if (/^[0-9a-f]{7,40}$/.test(record.pinned)) {
    try {
      return (await gh(`repos/${record.repo}/commits/${record.pinned}`)).commit.committer.date;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function githubChanges(record, since) {
  const releases = (await gh(`repos/${record.repo}/releases?per_page=100`)).filter(
    (release) => !release.draft && (!record.tagPrefix || release.tag_name.startsWith(record.tagPrefix)),
  );
  const baseline = since ?? (await pinnedReleaseTime(record, releases)) ?? firstRunSince();
  if (releases.length > 0) {
    const items = releases
      .filter((release) => release.published_at > baseline)
      .sort((a, b) => (a.published_at < b.published_at ? -1 : 1))
      .map((release) => ({
        kind: "release",
        id: release.tag_name,
        date: release.published_at,
        title: short(release.name) || release.tag_name,
        prerelease: release.prerelease,
        url: release.html_url,
      }));
    return { baseline, items };
  }
  const commits = await gh(`repos/${record.repo}/commits?per_page=100&since=${encodeURIComponent(baseline)}`);
  const items = commits
    .reverse()
    .map((commit) => ({
      kind: "commit",
      id: commit.sha.slice(0, 12),
      date: commit.commit.committer.date,
      title: short(commit.commit.message),
      url: commit.html_url,
    }))
    .filter((commit) => commit.date > baseline);
  return { baseline, items };
}

async function inspect(record, state) {
  const since = state.upstreams[record.key]?.since;
  try {
    const result = record.npm ? await npmChanges(record, since) : await githubChanges(record, since);
    return { ...record, ...result, fromState: Boolean(since) };
  } catch (error) {
    return { ...record, error: short(error.stderr || error.message), items: [] };
  }
}

async function mapLimited(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]);
      }
    }),
  );
  return results;
}

function render(report) {
  const lines = [`# Upstream changes for the third-party watchlist (${report.generatedAt.slice(0, 10)})`, ""];
  if (report.stateError) lines.push(`> ${report.stateError}`, "");
  const changed = report.upstreams.filter((record) => record.items.length > 0);
  const failed = report.upstreams.filter((record) => record.error);
  lines.push(
    `${changed.length} of ${report.upstreams.length} upstreams changed since their baseline` +
      (report.previousIssue ? ` (state from #${report.previousIssue})` : " (no earlier review issue; pinned versions or the last 30 days)") +
      ".",
    "",
  );
  for (const record of changed) {
    const source = record.npm ? `npm ${record.npm} (${record.repo})` : record.repo;
    lines.push(`## ${source}`, `Entries: ${record.entries.join(", ")}. Pinned: ${record.pinned ?? "-"}. Since: ${record.baseline}.`, "");
    for (const item of record.items.slice(-MAX_ITEMS)) {
      const label = item.title && item.title !== item.id ? `${item.id}: ${item.title}` : item.id;
      lines.push(`- ${item.date.slice(0, 10)} ${item.kind}${item.prerelease ? " (pre-release)" : ""} [${label}](${item.url})`);
    }
    if (record.items.length > MAX_ITEMS) lines.push(`- ... and ${record.items.length - MAX_ITEMS} earlier`);
    lines.push("");
  }
  if (failed.length > 0) {
    lines.push("## Lookups that failed", "", ...failed.map((record) => `- ${record.key}: ${record.error}`), "");
  }
  return lines.join("\n");
}

async function main() {
  const watchlist = JSON.parse(fs.readFileSync(path.join(root, "third-party/watchlist.json"), "utf8"));
  const state = await previousState();
  const generatedAt = new Date().toISOString();
  const results = await mapLimited(upstreams(watchlist), CONCURRENCY, (record) => inspect(record, state));
  const nextState = { ...state.upstreams };
  for (const record of results) {
    if (!record.error) nextState[record.key] = { since: generatedAt };
  }
  const report = {
    generatedAt,
    previousIssue: state.issue,
    stateError: state.error,
    upstreams: results,
    nextStateComment: `<!-- third-party-review-state: ${JSON.stringify({ generatedAt, upstreams: nextState })} -->`,
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(root, outFile)), { recursive: true });
    fs.writeFileSync(path.resolve(root, outFile), `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(render(report));
  if (results.length > 0 && results.every((record) => record.error)) process.exit(2);
  process.exit(results.some((record) => record.items.length > 0) ? 0 : 1);
}

main();
