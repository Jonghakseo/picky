// Checks that the films answer byte ranges (src/worker/film-ranges.mjs).
//
//   pnpm check:ranges          after `pnpm build`: runs the build output cf would deploy
//                              (.cloudflare/output) on the local Workers runtime
//   pnpm check:ranges --live   the same requests against https://picky.day, after a deploy
//
// Why it matters: without ranges a browser reaches a later point of a film only after
// downloading everything before it. Nothing else in the site runs Worker code, so this is
// the one place a deploy can break at runtime.
//
// The local runtime is the Miniflare that `cf` installs. Its options are not a stable API;
// if this script stops starting after a `cf` update, adjust `serveBuildOutput` below.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const site = fileURLToPath(new URL("..", import.meta.url));
const live = process.argv.includes("--live");
const FILM = "/film/film-en.mp4";
const STILL = "/film/backdrop-en.webp";

async function serveBuildOutput() {
	const require = createRequire(import.meta.url);
	const fromCf = createRequire(require.resolve("cf/package.json"));
	const { Miniflare } = await import(pathToFileURL(fromCf.resolve("miniflare")).href);
	const { readBuildOutput } = await import("@cloudflare/build-output-utils");
	const built = Object.values((await readBuildOutput(site)).workers)[0];
	if (!built?.bundleDir || !built.assetsDir) throw new Error("no Worker bundle in .cloudflare/output. Run `pnpm build` first.");
	const { manifest, ...config } = built.config;
	const modules = Object.fromEntries(
		Object.entries(manifest.modules).map(([path, module]) => [path, { type: module.type, contents: readFileSync(join(built.bundleDir, path), "utf8") }]),
	);
	const runtime = new Miniflare({
		host: "127.0.0.1",
		port: 0,
		workers: [{ config: { ...config, assets: { ...config.assets, directory: built.assetsDir, hasUserWorker: true }, manifest: { mainModule: manifest.mainModule, modules } } }],
	});
	const url = await runtime.ready;
	return { origin: url.origin, stop: () => runtime.dispose() };
}

const failures = [];
const expect = (name, ok, detail) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${detail}`}`);
	if (!ok) failures.push(name);
};

const { origin, stop } = live ? { origin: "https://picky.day", stop: async () => {} } : await serveBuildOutput();
try {
	// The committed file: public/ is copied to the site as it is.
	const file = readFileSync(join(site, "public", FILM));
	// Reads the body only when it is the piece that was asked for: a server without ranges answers
	// every request with the whole film, and over the network the whole film is not downloaded at all.
	const ask = async (path, range) => {
		const response = await fetch(origin + path, { headers: range ? { range } : {} });
		const wanted = range ? response.status === 206 : !live;
		if (!wanted) await response.body?.cancel();
		return { response, bytes: wanted ? Buffer.from(await response.arrayBuffer()) : Buffer.alloc(0) };
	};
	const same = (bytes, start, end) => bytes.equals(file.subarray(start, end + 1));
	const last = file.length - 1;

	let { response, bytes } = await ask(FILM, "bytes=0-1");
	expect("the first two bytes", response.status === 206 && response.headers.get("content-range") === `bytes 0-1/${file.length}` && same(bytes, 0, 1), `${response.status} ${response.headers.get("content-range")}`);

	const middle = Math.floor(file.length / 2);
	({ response, bytes } = await ask(FILM, `bytes=${middle}-${middle + 65535}`));
	expect("64 KB from the middle", response.status === 206 && response.headers.get("content-length") === "65536" && same(bytes, middle, middle + 65535), `${response.status} length ${response.headers.get("content-length")}`);

	({ response, bytes } = await ask(FILM, `bytes=${last - 999}-`));
	expect("an open-ended range to the end", response.status === 206 && same(bytes, last - 999, last), `${response.status}, ${bytes.length} bytes`);

	({ response, bytes } = await ask(FILM, "bytes=-500"));
	expect("the last 500 bytes", response.status === 206 && same(bytes, last - 499, last), `${response.status}, ${bytes.length} bytes`);

	({ response } = await ask(FILM, `bytes=${file.length}-`));
	expect("a range past the end is refused", response.status === 416 && response.headers.get("content-range") === `bytes */${file.length}`, `${response.status}`);

	({ response, bytes } = await ask(FILM));
	expect("the whole film without a range", response.status === 200 && response.headers.get("accept-ranges") === "bytes" && response.headers.get("content-length") === String(file.length) && (live || same(bytes, 0, last)), `${response.status} length ${response.headers.get("content-length")} accept-ranges ${response.headers.get("accept-ranges")}`);

	({ response } = await ask(STILL, "bytes=0-1"));
	expect("a still does not run the Worker", response.status === 200 && !response.headers.has("accept-ranges"), `${response.status} accept-ranges ${response.headers.get("accept-ranges")}`);
} finally {
	await stop();
}
if (failures.length > 0) {
	console.error(`film ranges: ${failures.length} check(s) failed on ${live ? "https://picky.day" : "the local build output"}`);
	process.exit(1);
}
console.log(`film ranges passed (${live ? "https://picky.day" : "local build output"})`);
