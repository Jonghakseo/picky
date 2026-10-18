import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./auth-options.ts";
import type { BackendConfig } from "./config.ts";
import type { BackendEnv } from "./env.ts";

export function createAuth(env: BackendEnv, config: BackendConfig) {
	return betterAuth(buildAuthOptions(config, env.DB));
}

export type PickyAuth = ReturnType<typeof createAuth>;
