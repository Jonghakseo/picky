import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import type { BackendEnv } from "../../src/env.ts";

declare global {
	namespace Cloudflare {
		interface Env extends BackendEnv {
			TEST_MIGRATIONS: D1Migration[];
		}
	}
}
