import { defineConfig } from "cf/config";

// Assets-only Worker: Vite builds index.html + public/ and cf deploys them.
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
		domains: ["picky.day"],
		// No workers.dev subdomain is registered on this account.
		workersDev: false,
		previewUrls: false,
	},
});
