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
		// Production on picky.day; `cf previews deploy <name>` serves Previews on
		// subdomains of picky.day (see README "Previews").
		domains: [{ hostname: "picky.day", production: true, previews: true }],
		// No workers.dev subdomain is registered on this account.
		workersDev: false,
		previewUrls: false,
	},
});
