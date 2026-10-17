import { defineConfig } from "cf/config";

// Assets-only Worker: `cf build` runs `astro build` and cf deploys dist/.
// The download files themselves live in the R2 bucket behind dl.picky.day.
export default defineConfig({
	accountId: "7232a7fd7726b6f888a5e2cfa5b87917",
	worker: {
		name: "picky-day",
		compatibilityDate: "2026-10-06",
		assets: {
			htmlHandling: "auto-trailing-slash",
			notFoundHandling: "404-page",
		},
		// Production on picky.day only. Keep `previews` off: Preview hosting claims
		// a `*.picky.day` wildcard that also captures dl.picky.day (the R2 bucket
		// behind Sparkle updates and downloads) and makes it return 404.
		domains: [{ hostname: "picky.day", production: true, previews: false }],
		// No workers.dev subdomain is registered on this account.
		workersDev: false,
		previewUrls: false,
	},
});
