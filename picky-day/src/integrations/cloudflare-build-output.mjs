// Writes Cloudflare's Build Output Specification (.cloudflare/output/v0) from
// Astro's static dist/ so `cf deploy` and `cf previews deploy` upload exactly
// what `astro build` produced.
//
// Why this exists: `cf build` delegates to `astro build` but does not convert
// a static Astro site itself, and the `astro add cloudflare` adapter path
// targets Wrangler. Without this hook cf would upload whatever stale
// .cloudflare/output an earlier build left behind.
//
// cf sets CLOUDFLARE_PREVIEW_BUILD=true for `cf previews deploy`; the output
// must record that, or cf refuses to deploy it as a Preview.
//
// The Worker's code is one plain module, src/worker/film-ranges.mjs. It is copied
// as the bundle with no bundler step; the manifest names it as the main module.
// Beside it goes film-sizes.mjs, generated here: the byte count of every film in
// dist/, which the Worker needs to answer a byte range (see film-ranges.mjs).
import {
	cleanBuildOutputDir,
	getWorkerBundleDir,
	readBuildOutput,
	writeAssets,
	writeRootConfig,
	writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import { loadAndParseConfig } from "@cloudflare/config";
import { copyFile, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WORKER_MODULE = "film-ranges.mjs";
const SIZES_MODULE = "film-sizes.mjs";
// The same paths `runWorkerFirst` in cloudflare.config.ts sends to the Worker.
const FILM_DIRECTORY = "film";

/** `{ "/film/<name>.mp4": bytes }` for every film in the built site. */
async function filmSizes(dist) {
	const names = (await readdir(join(dist, FILM_DIRECTORY))).filter((name) => name.endsWith(".mp4")).sort();
	if (names.length === 0) throw new Error(`cloudflare-build-output: no films in ${join(dist, FILM_DIRECTORY)}`);
	const entries = await Promise.all(names.map(async (name) => [`/${FILM_DIRECTORY}/${name}`, (await stat(join(dist, FILM_DIRECTORY, name))).size]));
	return Object.fromEntries(entries);
}

export default function cloudflareBuildOutput() {
	let root;
	return {
		name: "cloudflare-build-output",
		hooks: {
			"astro:config:done": ({ config }) => {
				root = fileURLToPath(config.root);
			},
			"astro:build:done": async ({ dir, logger }) => {
				const buildContext = {
					isPreview: process.env.CLOUDFLARE_PREVIEW_BUILD === "true",
					mode: "production",
				};
				const { result } = await loadAndParseConfig(`${root}/cloudflare.config.ts`, buildContext);
				if (!result.success) throw new Error(`Invalid cloudflare.config.ts: ${result.error.message}`);
				const { worker, containers: _containers, ...settings } = result.data;

				await cleanBuildOutputDir(root);
				await writeAssets({ root, sourceDirectory: fileURLToPath(dir) });
				const bundle = getWorkerBundleDir(root);
				await mkdir(bundle, { recursive: true });
				await copyFile(join(root, "src/worker", WORKER_MODULE), join(bundle, WORKER_MODULE));
				const sizes = await filmSizes(fileURLToPath(dir));
				await writeFile(join(bundle, SIZES_MODULE), `export default ${JSON.stringify(sizes, null, "\t")};\n`);
				await writeWorkerConfig({ root, config: worker, manifest: { type: "partial", mainModule: WORKER_MODULE, modules: {} } });
				await writeRootConfig(root, settings, buildContext);
				// Reads the tree back the way cf does, so a bundle or manifest it would refuse fails the build.
				const output = await readBuildOutput(root);
				const built = Object.values(output.workers ?? {})[0];
				if (built?.config.manifest?.mainModule !== WORKER_MODULE || !built.assetsDir) {
					throw new Error("cloudflare-build-output: the Worker bundle or its assets are missing from .cloudflare/output");
				}
				logger.info(`wrote .cloudflare/output (${buildContext.isPreview ? "preview" : "production"}), byte ranges for ${Object.keys(sizes).length} films`);
			},
		},
	};
}
