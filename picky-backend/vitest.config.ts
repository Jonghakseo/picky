import { join } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
	const migrations = await readD1Migrations(join(import.meta.dirname, "migrations"));
	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: "./wrangler.jsonc" },
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						// Fixtures for the test Worker only. Real values come from .dev.vars or `wrangler secret`.
						BETTER_AUTH_URL: "http://localhost:8787",
						ALLOWED_ORIGINS: "http://localhost:5173",
						BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
						GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
						GOOGLE_CLIENT_SECRET: "test-client-secret",
					},
				},
			}),
		],
		test: {
			setupFiles: ["./test/support/apply-migrations.ts"],
		},
	};
});
