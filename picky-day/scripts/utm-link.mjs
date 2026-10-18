#!/usr/bin/env node
// Builds a picky.day link with UTM parameters and records it, so every shared
// link can be traced in GA4 (Reports > Acquisition > Traffic acquisition,
// "Session campaign") and in the quest record.
//
//   pnpm run utm -- --medium shorts --source youtube --campaign shorts-01
//   pnpm run utm -- --medium community --source geeknews --campaign community-2026-10-launch --lang ko
//   pnpm run utm -- --medium social --source x --campaign launch --content bio-link --path /guides/
//   pnpm run utm -- --list            # print recorded links
//
// Rules (see runbook/picky-day.md "UTM links"):
// - Values are lowercase letters, digits, and hyphens.
// - --medium is one of MEDIUMS below; --source is the platform or site name.
// - --campaign names the quest item: shorts-NN for short videos,
//   community-YYYY-MM-<slug> for community posts, or a short launch name.
// - --lang ko links to /ko/... directly, skipping the landing redirect.
// - Share picky.day links, never dl.picky.day: the dmg link skips the site, so
//   GA4 never sees the visit.
//
// Recorded in ~/Documents/picky-metrics/utm-links.csv (PICKY_METRICS_DIR).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const MEDIUMS = {
	shorts: "short videos (YouTube Shorts, Reels, TikTok)",
	community: "posts in communities and forums (GeekNews, OKKY, Reddit, Hacker News, Discord servers)",
	social: "regular social posts and profile links (X, Threads, LinkedIn, Instagram)",
	chat: "messages sent to people or group chats (KakaoTalk, Slack, DM)",
	email: "newsletters and email",
	referral: "links placed on other sites (blogs, docs, directories)",
};
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const metricsDir = process.env.PICKY_METRICS_DIR ?? join(homedir(), "Documents/picky-metrics");
const record = join(metricsDir, "utm-links.csv");

const { values } = parseArgs({
	options: {
		medium: { type: "string" },
		source: { type: "string" },
		campaign: { type: "string" },
		content: { type: "string" },
		path: { type: "string", default: "/" },
		lang: { type: "string", default: "en" },
		note: { type: "string", default: "" },
		list: { type: "boolean", default: false },
		"no-record": { type: "boolean", default: false },
	},
	allowPositionals: true,
});

if (values.list) {
	console.log(existsSync(record) ? readFileSync(record, "utf8").trim() : "No links recorded yet.");
	process.exit(0);
}

const fail = (message) => {
	console.error(`${message}\n\nMediums:\n${Object.entries(MEDIUMS).map(([k, v]) => `  ${k.padEnd(10)} ${v}`).join("\n")}`);
	process.exit(1);
};

for (const key of ["medium", "source", "campaign"]) if (!values[key]) fail(`--${key} is required.`);
if (!MEDIUMS[values.medium]) fail(`Unknown --medium "${values.medium}".`);
for (const key of ["source", "campaign", "content"]) {
	if (values[key] && !SLUG.test(values[key])) fail(`--${key} "${values[key]}" must use lowercase letters, digits, and hyphens.`);
}
if (values.medium === "shorts" && !/^shorts-\d{2,}$/.test(values.campaign)) fail("Shorts campaigns are named shorts-NN (shorts-01, shorts-02, ...).");
if (values.medium === "community" && !/^community-\d{4}-\d{2}-[a-z0-9-]+$/.test(values.campaign)) {
	fail("Community campaigns are named community-YYYY-MM-<slug> (community-2026-10-launch).");
}
if (!["en", "ko"].includes(values.lang)) fail('--lang must be "en" or "ko".');
if (!values.path.startsWith("/") || values.path.startsWith("/ko/") || values.path === "/ko") fail("--path is an English path like /guides/; use --lang ko for Korean.");

const path = values.lang === "ko" ? `/ko${values.path}` : values.path;
const url = new URL(path, "https://picky.day");
url.searchParams.set("utm_source", values.source);
url.searchParams.set("utm_medium", values.medium);
url.searchParams.set("utm_campaign", values.campaign);
if (values.content) url.searchParams.set("utm_content", values.content);

console.log(url.toString());

if (!values["no-record"]) {
	mkdirSync(metricsDir, { recursive: true });
	if (!existsSync(record)) appendFileSync(record, "created,medium,source,campaign,content,url,note\n");
	const note = values.note.replaceAll(",", " ").replaceAll("\n", " ");
	appendFileSync(record, `${new Date().toISOString().slice(0, 10)},${values.medium},${values.source},${values.campaign},${values.content ?? ""},${url},${note}\n`);
	console.error(`Recorded in ${record}`);
}
