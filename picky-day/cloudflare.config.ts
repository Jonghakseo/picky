import { bindings, defineConfig } from "cf/config";

// A static site: `cf build` runs `astro build` and cf deploys dist/ as the Worker's assets.
// The download files themselves live in the R2 bucket behind dl.picky.day.
//
// The one piece of Worker code, src/worker/film-ranges.mjs, answers byte ranges for the films.
// `runWorkerFirst` sends only /film/*.mp4 to it; every other request is served from the
// assets without running code. Keep the pattern that narrow: a path listed here costs a
// Worker invocation on each request.
export default defineConfig({
	accountId: "7232a7fd7726b6f888a5e2cfa5b87917",
	worker: {
		name: "picky-day",
		compatibilityDate: "2026-10-06",
		assets: {
			htmlHandling: "auto-trailing-slash",
			notFoundHandling: "404-page",
			runWorkerFirst: ["/film/*.mp4"],
		},
		env: { ASSETS: bindings.assets() },
		// Production on picky.day only. Keep `previews` off: Preview hosting claims
		// a `*.picky.day` wildcard that also captures dl.picky.day (the R2 bucket
		// behind Sparkle updates and downloads) and makes it return 404.
		domains: [{ hostname: "picky.day", production: true, previews: false }],
		// No workers.dev subdomain is registered on this account.
		workersDev: false,
		previewUrls: false,
	},
});
