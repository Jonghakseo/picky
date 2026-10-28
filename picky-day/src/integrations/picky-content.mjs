// Builds site pages from content that already lives in the Picky repository,
// so the website never keeps a second copy that drifts from the app:
//
// - docs/user-manual.md            -> src/content/docs/docs/manual/*.md
// - Picky/Resources/hub-guides.json -> src/content/docs/{,ko/}guides/**/*.md
// - Picky/Resources/HubGuides/*     -> public/guides-media/*.webp
// - public/images/**/*.{jpg,png,gif} -> public/images/**/*.webp (landing, blog)
// - node_modules/pretendard (variable, dynamic subset) -> public/fonts/pretendard/ (blog)
//
// Every output path above is git-ignored and rewritten on each `astro dev` or
// `astro build`. Edit the sources, not the generated files.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const siteRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repoRoot = resolve(siteRoot, "..");

const paths = {
	manual: join(repoRoot, "docs/user-manual.md"),
	guidesJson: join(repoRoot, "Picky/Resources/hub-guides.json"),
	guidesMedia: join(repoRoot, "Picky/Resources/HubGuides"),
	manualOut: join(siteRoot, "src/content/docs/docs/manual"),
	guidesOut: { en: join(siteRoot, "src/content/docs/guides"), ko: join(siteRoot, "src/content/docs/ko/guides") },
	mediaOut: join(siteRoot, "public/guides-media"),
	landingImages: join(siteRoot, "public/images"),
	pretendard: join(siteRoot, "node_modules/pretendard/dist/web/variable"),
	fontsOut: join(siteRoot, "public/fonts/pretendard"),
	webpCache: join(siteRoot, "node_modules/.cache/picky-webp"),
};

// The source GIFs, PNGs, and JPGs are full-size app captures (a guide GIF is
// often over 1 MB). Serving WebP copies cuts guide pages by roughly 80% for
// animations and over 90% for stills. Stills of UI text get a higher quality
// so small labels stay sharp.
const WEBP_OPTIONS = {
	".gif": { quality: 80, effort: 4 },
	".png": { quality: 85, effort: 4 },
	".jpg": { quality: 80, effort: 4 },
};

const webpName = (file) => file.replace(/\.(gif|png|jpe?g)$/i, ".webp");

/**
 * Converts each `{ from, to }` pair to WebP. Results are cached by source
 * bytes and options, so only new or changed media pays the encode cost.
 */
async function convertToWebp(jobs) {
	mkdirSync(paths.webpCache, { recursive: true });
	let encoded = 0;
	const queue = [...jobs];
	const worker = async () => {
		for (let job = queue.shift(); job; job = queue.shift()) {
			const source = readFileSync(job.from);
			const options = WEBP_OPTIONS[extname(job.from).toLowerCase()] ?? WEBP_OPTIONS[".jpg"];
			const key = createHash("sha256").update(source).update(JSON.stringify([options, sharp.versions])).digest("hex");
			const cached = join(paths.webpCache, `${key}.webp`);
			if (!existsSync(cached)) {
				const partial = `${cached}.${process.pid}.tmp`;
				await sharp(source, { animated: true, limitInputPixels: false }).webp(options).toFile(partial);
				copyFileSync(partial, cached);
				rmSync(partial, { force: true });
				encoded += 1;
			}
			mkdirSync(dirname(job.to), { recursive: true });
			copyFileSync(cached, job.to);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(4, availableParallelism())) }, worker));
	return encoded;
}

/**
 * WebP copies of the landing screenshots and blog images (public/images/blog/),
 * written next to each JPG, PNG, or GIF. GIFs stay animated.
 */
function landingImageJobs() {
	const jobs = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (/\.(jpe?g|png|gif)$/i.test(entry.name)) jobs.push({ from: full, to: webpName(full) });
		}
	};
	walk(paths.landingImages);
	return jobs;
}

/**
 * Self-hosts Pretendard for the blog: the dynamic-subset stylesheet and its
 * WOFF2 files, so browsers fetch only the slices a page uses and no request
 * leaves picky.day. src/blog.ts holds the stylesheet path.
 */
function copyPretendard() {
	resetDir(paths.fontsOut);
	copyFileSync(
		join(paths.pretendard, "pretendardvariable-dynamic-subset.css"),
		join(paths.fontsOut, "pretendardvariable-dynamic-subset.css"),
	);
	const subsets = join(paths.pretendard, "woff2-dynamic-subset");
	mkdirSync(join(paths.fontsOut, "woff2-dynamic-subset"), { recursive: true });
	const files = readdirSync(subsets).filter((name) => name.endsWith(".woff2"));
	for (const name of files) copyFileSync(join(subsets, name), join(paths.fontsOut, "woff2-dynamic-subset", name));
	return files.length;
}

const MANUAL_BASE = "/docs/manual";

// Same labels as the Hub guide feed (hub.guides.level.* in Localizable.xcstrings).
export const GUIDE_LEVELS = {
	starter: { en: "Getting started", ko: "입문" },
	beginner: { en: "Basics", ko: "초급" },
	intermediate: { en: "Intermediate", ko: "중급" },
	advanced: { en: "Advanced", ko: "고급" },
};

/** GitHub-style heading slug, matching the ids Starlight puts on headings. */
function slugify(text) {
	return text
		.trim()
		.toLowerCase()
		.replace(/[^\p{Letter}\p{Number}\s_-]/gu, "")
		.replace(/\s/g, "-");
}

function yamlString(value) {
	return JSON.stringify(value);
}

const GENERATED_NOTE = "# Generated by picky-day/src/integrations/picky-content.mjs. Edit the source, not this file.";

function frontmatter(fields) {
	const lines = Object.entries(fields).map(([key, value]) =>
		typeof value === "object" ? `${key}:\n${Object.entries(value).map(([k, v]) => `  ${k}: ${yamlString(v)}`).join("\n")}` : `${key}: ${typeof value === "string" ? yamlString(value) : value}`,
	);
	return `---\n${GENERATED_NOTE}\n${lines.join("\n")}\n---\n\n`;
}

function resetDir(dir) {
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
}

/**
 * A search-result description from the first prose paragraph: Markdown
 * removed, cut at a sentence end within 160 characters when possible.
 */
function describe(markdown) {
	const paragraph = markdown
		.split(/\n\s*\n/)
		.map((block) => block.trim())
		.find((block) => block && !/^(#|\||-|\*|\d+\.|>|```|<)/.test(block));
	if (!paragraph) return undefined;
	const text = paragraph
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[*_`]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (text.length <= 160) return text;
	const cut = text.slice(0, 160);
	const sentenceEnd = cut.lastIndexOf(". ");
	return sentenceEnd > 60 ? cut.slice(0, sentenceEnd + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

/** Pixel size of a GIF or PNG, read from its header. */
function imageSize(file) {
	try {
		const header = readFileSync(file).subarray(0, 24);
		if (header.toString("ascii", 0, 3) === "GIF") return { width: header.readUInt16LE(6), height: header.readUInt16LE(8) };
		if (header.toString("ascii", 1, 4) === "PNG") return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
	} catch {}
	return undefined;
}

const stripNumber = (title) => title.replace(/^\d+(\.\d+)*\.?\s+/, "");

/**
 * Splits the manual at each `## N. Title` heading into its own page. Headings
 * move up one level (the page title is the h1) and lose their section numbers;
 * in-manual anchors are rewritten to the page that now holds the target.
 */
function generateManual() {
	// HTML comments are notes for repository maintainers, not readers.
	const source = readFileSync(paths.manual, "utf8").replace(/<!--[\s\S]*?-->\n?/g, "");
	const lines = source.split("\n");

	const intro = [];
	const sections = [];
	let inFence = false;
	for (const line of lines) {
		if (line.startsWith("```")) inFence = !inFence;
		const top = !inFence && /^## (.+)$/.exec(line);
		if (top) {
			const title = stripNumber(top[1]);
			sections.push({ title, slug: slugify(title), anchor: slugify(top[1]), body: [] });
			continue;
		}
		if (/^# /.test(line) && !inFence) continue;
		(sections.at(-1)?.body ?? intro).push(line);
	}

	// Old anchor -> new URL, for links written against the single-file manual.
	const anchors = new Map();
	for (const section of sections) {
		anchors.set(section.anchor, `${MANUAL_BASE}/${section.slug}/`);
		inFence = false;
		section.body = section.body.map((line) => {
			if (line.startsWith("```")) inFence = !inFence;
			const heading = !inFence && /^(#{3,6}) (.+)$/.exec(line);
			if (!heading) return line;
			const text = stripNumber(heading[2]);
			anchors.set(slugify(heading[2]), `${MANUAL_BASE}/${section.slug}/#${slugify(text)}`);
			return `${heading[1].slice(1)} ${text}`;
		});
	}

	const rewriteLinks = (text) =>
		text.replace(/\]\(([^)\s]+)\)/g, (match, target) => {
			if (/^https?:/.test(target)) return match;
			if (target.startsWith("#")) return `](${anchors.get(target.slice(1)) ?? `${MANUAL_BASE}/`})`;
			if (target.startsWith("guides/")) return "](/guides/)";
			// Links to internal design docs are not published; keep the text only.
			return "](#)";
		}).replace(/\[([^\]]+)\]\(#\)/g, "$1");

	resetDir(paths.manualOut);
	writeFileSync(
		join(paths.manualOut, "index.md"),
		frontmatter({
			title: "User manual",
			description: "Every Picky screen, shortcut, and setting: Hub, voice and text input, Pickles and the Dock, conversations, and settings reference.",
			sidebar: { label: "Overview", order: 0 },
		}) +
			rewriteLinks(intro.join("\n").trim()) +
			"\n\n" +
			sections.map((s) => `- [${s.title}](${MANUAL_BASE}/${s.slug}/)`).join("\n") +
			"\n",
	);
	sections.forEach((section, index) => {
		writeFileSync(
			join(paths.manualOut, `${section.slug}.md`),
			(() => {
				const body = rewriteLinks(section.body.join("\n").trim());
				const description = describe(body);
				return frontmatter({ title: section.title, ...(description && { description }), sidebar: { order: index + 1 } }) + body + "\n";
			})(),
		);
	});
	return sections.length;
}

/** One page per Hub guide and locale, grouped by level, plus a guide index. */
function generateGuides() {
	const catalog = JSON.parse(readFileSync(paths.guidesJson, "utf8")).filter((entry) => entry.kind === "guide");
	resetDir(paths.mediaOut);
	const copied = new Set();
	const jobs = [];

	for (const lang of ["en", "ko"]) {
		const out = paths.guidesOut[lang];
		resetDir(out);
		const prefix = lang === "en" ? "" : "/ko";

		catalog.forEach((guide, index) => {
			const dir = join(out, guide.level);
			mkdirSync(dir, { recursive: true });
			const steps = guide.steps
				.map((step, stepIndex) => {
					const file = step.media?.[lang] ?? step.media?.en;
					if (file && !copied.has(file)) {
						const from = join(paths.guidesMedia, file);
						if (existsSync(from)) jobs.push({ from, to: join(paths.mediaOut, webpName(file)) });
						copied.add(file);
					}
					const caption = step.caption[lang] ?? step.caption.en;
					if (!file) return caption;
					// Empty alt: the caption right below already describes the step.
					// Size and lazy loading keep these animations from shifting the
					// layout or blocking the first screen.
					const size = imageSize(join(paths.guidesMedia, file));
					const attrs = [
						`src="/guides-media/${webpName(file)}"`,
						`alt=""`,
						size && `width="${size.width}" height="${size.height}"`,
						stepIndex > 0 && `loading="lazy"`,
						`decoding="async"`,
					].filter(Boolean);
					return `<img ${attrs.join(" ")} />\n\n${caption}`;
				})
				.join("\n\n");
			writeFileSync(
				join(dir, `${guide.id}.md`),
				frontmatter({ title: guide.title[lang], description: guide.summary[lang], sidebar: { order: index + 1 } }) + steps + "\n",
			);
		});

		const intro =
			lang === "en"
				? "Learn one feature at a time in a few steps, from asking by voice to Pickles and phone access."
				: "말로 묻기부터 Pickle, 폰 연결까지 기능 하나씩 몇 단계로 따라 해 보세요.";
		const list = Object.entries(GUIDE_LEVELS)
			.map(([level, label]) => {
				const items = catalog.filter((g) => g.level === level);
				if (items.length === 0) return "";
				return `## ${label[lang]}\n\n${items.map((g) => `- [${g.title[lang]}](${prefix}/guides/${level}/${g.id}/): ${g.summary[lang]}`).join("\n")}`;
			})
			.filter(Boolean)
			.join("\n\n");
		writeFileSync(
			join(out, "index.md"),
			frontmatter({
				title: lang === "en" ? "Guides" : "가이드",
				description:
					lang === "en"
						? "Short step-by-step Picky guides with animations, from first questions to Pickles, plugins, and phone access."
						: "첫 질문부터 Pickle, 플러그인, 휴대폰 접속까지 Picky 기능을 애니메이션과 함께 단계별로 보여 주는 짧은 가이드예요.",
				sidebar: { label: lang === "en" ? "All guides" : "전체 가이드", order: 0 },
			}) +
				`${intro}\n\n${list}\n`,
		);
	}
	return { guides: catalog.length, jobs };
}

export default function pickyContent() {
	return {
		name: "picky-content",
		hooks: {
			"astro:config:setup": async ({ logger, addWatchFile }) => {
				const pages = generateManual();
				const { guides, jobs } = generateGuides();
				const landing = landingImageJobs();
				const fonts = copyPretendard();
				const started = Date.now();
				const encoded = await convertToWebp([...jobs, ...landing]);
				logger.info(
					`manual: ${pages} pages; guides: ${guides} x 2 locales, ${jobs.length} media files; ` +
						`landing: ${landing.length} images; fonts: ${fonts} files; webp: ${encoded} encoded, rest cached (${Date.now() - started} ms)`,
				);
				for (const file of [paths.manual, paths.guidesJson]) addWatchFile(file);
			},
		},
	};
}
