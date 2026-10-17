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
import {
	cleanBuildOutputDir,
	writeAssets,
	writeRootConfig,
	writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import { loadAndParseConfig } from "@cloudflare/config";
import { fileURLToPath } from "node:url";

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
				await writeWorkerConfig({ root, config: worker });
				await writeRootConfig(root, settings, buildContext);
				logger.info(`wrote .cloudflare/output (${buildContext.isPreview ? "preview" : "production"})`);
			},
		},
	};
}
