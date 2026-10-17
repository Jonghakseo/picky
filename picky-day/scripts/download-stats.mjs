#!/usr/bin/env node
// Counts Picky dmg downloads and keeps a running record outside the repo.
//
//   pnpm run downloads            # update the record and print the totals
//   pnpm run downloads -- --dry   # print without writing
//
// Sources:
// - Cloudflare (dl.picky.day): successful GET requests for any *.dmg
//   (/Picky.dmg and /releases/<version>/*.dmg), per day. Cloudflare keeps
//   this data for about 30 days, so every run recomputes the last 28 days
//   and rewrites those rows. Running at least every 4 weeks loses nothing.
// - GitHub releases: download_count of every *.dmg asset (downloads made
//   before dl.picky.day existed). GitHub only exposes a running total, so each
//   run appends a snapshot.
//
// Excluded from the Cloudflare count: HEAD and non-200 responses (probes,
// resumed or failed transfers), scripted clients and crawlers/link previewers
// by user agent, and IP addresses listed in the local config (your own
// machines). GitHub counts cannot be filtered.
//
// Output (default ~/Documents/picky-metrics, override with PICKY_METRICS_DIR):
// - downloads-daily.csv   date,downloads,unique_ips   (Cloudflare, per UTC day)
// - downloads-github.csv  snapshot_date,dmg_total,stable_dmg_total
// - config.json           { "excludeIps": ["203.0.113.7"] }   (edit by hand)
// IP addresses are only used inside the query; the files hold counts only.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ZONE_NAME = "picky.day";
const DOWNLOAD_HOST = "dl.picky.day";
const GITHUB_REPO = "Jonghakseo/picky";
const LOOKBACK_DAYS = 28;
const PROFILE_FILE = join(homedir(), "Library/Preferences/cloudflare/config/picky.json");
const siteDir = new URL("..", import.meta.url).pathname;

// LIKE patterns are case-sensitive, so common spellings are listed.
const EXCLUDED_USER_AGENTS = [
	"curl/%", "Wget/%", "python-%", "Python-%", "Go-http-client/%", "node-fetch%", "undici%", "axios/%",
	"%bot%", "%Bot%", "%crawl%", "%Crawl%", "%spider%", "%Spider%",
	"facebookexternalhit%", "%Slack%", "%Discord%", "%Telegram%", "%kakaotalk%", "%WhatsApp%",
	"%Preview%", "%HeadlessChrome%",
];

const dryRun = process.argv.includes("--dry");
const metricsDir = process.env.PICKY_METRICS_DIR ?? join(homedir(), "Documents/picky-metrics");
const files = {
	daily: join(metricsDir, "downloads-daily.csv"),
	github: join(metricsDir, "downloads-github.csv"),
	config: join(metricsDir, "config.json"),
};

function cloudflareToken() {
	if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
	const read = () => JSON.parse(readFileSync(PROFILE_FILE, "utf8"));
	let profile = read();
	if (Date.parse(profile.expiration_time) - Date.now() < 5 * 60_000) {
		// Any authenticated cf command refreshes the profile's OAuth token.
		execFileSync("pnpm", ["exec", "cf", "auth", "whoami", "--profile", "picky"], { cwd: siteDir, stdio: "ignore" });
		profile = read();
	}
	if (!profile.oauth_token) throw new Error(`No OAuth token in ${PROFILE_FILE}; run \`cf auth activate picky\` or set CLOUDFLARE_API_TOKEN.`);
	return profile.oauth_token;
}

async function graphql(token, query, variables) {
	const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ query, variables }),
	});
	const body = await response.json();
	if (body.errors?.length) throw new Error(`Cloudflare GraphQL: ${body.errors.map((e) => e.message).join("; ")}`);
	return body.data;
}

async function zoneTag(token) {
	const response = await fetch(`https://api.cloudflare.com/client/v4/zones?name=${ZONE_NAME}`, {
		headers: { authorization: `Bearer ${token}` },
	});
	const zone = (await response.json()).result?.[0];
	if (!zone) throw new Error(`Zone ${ZONE_NAME} not found for this token.`);
	return zone.id;
}

/** Downloads and distinct client IPs per UTC day, for the last LOOKBACK_DAYS days. */
async function cloudflareDaily(token, excludeIps) {
	const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000);
	since.setUTCHours(0, 0, 0, 0);
	const filter = {
		datetime_geq: since.toISOString(),
		clientRequestHTTPHost: DOWNLOAD_HOST,
		clientRequestPath_like: "%.dmg",
		clientRequestHTTPMethodName: "GET",
		edgeResponseStatus: 200,
		AND: [...EXCLUDED_USER_AGENTS.map((ua) => ({ userAgent_notlike: ua })), ...(excludeIps.length ? [{ clientIP_notin: excludeIps }] : [])],
	};
	const data = await graphql(
		token,
		`query ($zone: string!, $filter: ZoneHttpRequestsAdaptiveGroupsFilter_InputObject!) {
			viewer { zones(filter: { zoneTag: $zone }) {
				httpRequestsAdaptiveGroups(limit: 10000, filter: $filter, orderBy: [date_ASC]) {
					count
					dimensions { date clientIP }
				}
			} }
		}`,
		{ zone: await zoneTag(token), filter },
	);
	const days = new Map();
	for (const group of data.viewer.zones[0].httpRequestsAdaptiveGroups) {
		const day = days.get(group.dimensions.date) ?? { downloads: 0, ips: new Set() };
		day.downloads += group.count;
		day.ips.add(group.dimensions.clientIP);
		days.set(group.dimensions.date, day);
	}
	// Fill quiet days with zeros so the record shows they were counted.
	const rows = new Map();
	for (let d = new Date(since); d <= new Date(); d.setUTCDate(d.getUTCDate() + 1)) {
		const key = d.toISOString().slice(0, 10);
		const day = days.get(key);
		rows.set(key, { downloads: day?.downloads ?? 0, unique_ips: day?.ips.size ?? 0 });
	}
	return { since: since.toISOString().slice(0, 10), rows };
}

function githubDmgTotals() {
	try {
		const out = execFileSync(
			"gh",
			["api", `repos/${GITHUB_REPO}/releases?per_page=100`, "--paginate", "--jq",
				'.[] | [.prerelease, ([.assets[] | select(.name | endswith(".dmg")) | .download_count] | add // 0)] | @tsv'],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
		let total = 0;
		let stable = 0;
		for (const line of out.trim().split("\n").filter(Boolean)) {
			const [prerelease, count] = line.split("\t");
			total += Number(count);
			if (prerelease === "false") stable += Number(count);
		}
		return { total, stable };
	} catch {
		return null; // gh missing or not signed in; the Cloudflare count still works.
	}
}

function readCsv(file) {
	if (!existsSync(file)) return [];
	const [header, ...lines] = readFileSync(file, "utf8").trim().split("\n");
	const keys = header.split(",");
	return lines.filter(Boolean).map((line) => Object.fromEntries(line.split(",").map((v, i) => [keys[i], v])));
}

function writeCsv(file, keys, rows) {
	writeFileSync(file, `${keys.join(",")}\n${rows.map((r) => keys.map((k) => r[k]).join(",")).join("\n")}\n`);
}

// --- main ---
mkdirSync(metricsDir, { recursive: true });
if (!existsSync(files.config)) writeFileSync(files.config, `${JSON.stringify({ excludeIps: [] }, null, 2)}\n`);
const config = JSON.parse(readFileSync(files.config, "utf8"));

const token = cloudflareToken();
const { since, rows } = await cloudflareDaily(token, config.excludeIps ?? []);

// Keep older rows (beyond Cloudflare's window), replace the recomputed ones.
const daily = new Map(readCsv(files.daily).map((r) => [r.date, r]));
for (const [date, value] of rows) daily.set(date, { date, ...value });
const dailyRows = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date));

const github = githubDmgTotals();
const today = new Date().toISOString().slice(0, 10);
const githubRows = readCsv(files.github).filter((r) => r.snapshot_date !== today);
if (github) githubRows.push({ snapshot_date: today, dmg_total: github.total, stable_dmg_total: github.stable });

if (!dryRun) {
	writeCsv(files.daily, ["date", "downloads", "unique_ips"], dailyRows);
	writeCsv(files.github, ["snapshot_date", "dmg_total", "stable_dmg_total"], githubRows);
}

const sum = (list) => list.reduce((n, r) => n + Number(r.downloads), 0);
const lastWeek = dailyRows.filter((r) => r.date > new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10));
const cloudflareTotal = sum(dailyRows);
const githubTotal = github?.total ?? Number(githubRows.at(-1)?.dmg_total ?? 0);

console.log(`dl.picky.day dmg downloads: ${cloudflareTotal} total since ${dailyRows[0]?.date ?? since}, ${sum(lastWeek)} in the last 7 days`);
console.log(`GitHub release dmg downloads: ${githubTotal}${github ? "" : " (last snapshot; gh unavailable)"}`);
console.log(`Total downloads (quest count): ${cloudflareTotal + githubTotal}`);
console.log(`Excluded IPs: ${(config.excludeIps ?? []).length} (edit ${files.config})`);
console.log(dryRun ? "Dry run: nothing written." : `Wrote ${files.daily} and ${files.github}`);
