import { env } from "cloudflare:workers";
import { getMigrations } from "better-auth/db/migration";
import { describe, expect, it } from "vitest";
import { buildAuthOptions } from "../src/auth-options.ts";
import { loadConfig } from "../src/config.ts";

describe("D1 migrations", () => {
	it("create every table and column the current Better Auth options need", async () => {
		const loaded = loadConfig(env);
		if (!loaded.ok) throw new Error(loaded.problems.join("; "));

		const { toBeCreated, toBeAdded } = await getMigrations(buildAuthOptions(loaded.config, env.DB));

		// A non-empty result means auth-options.ts changed without `pnpm run db:generate -- <name>`.
		expect(toBeCreated.map((table) => table.table)).toEqual([]);
		expect(toBeAdded.map((table) => table.table)).toEqual([]);
	});
});
