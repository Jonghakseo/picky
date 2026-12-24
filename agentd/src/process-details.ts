import { defaultPickyAppSupportDir } from "./platform/app-support-dir.js";
import type { ProcessDetails } from "./platform/process-control.js";

/** The support folder this process serves, as its environment names it. */
export function supportDirOf(env: NodeJS.ProcessEnv = process.env): string {
  return env.PICKY_APP_SUPPORT_DIR ?? defaultPickyAppSupportDir({ env });
}

/** What this Host or daemon tells of itself on its control endpoint. `distRoot` is the folder `index.js` (or `index.ts`) is in. */
export async function hostProcessDetails(distRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<ProcessDetails> {
  // Loaded when somebody asks: the endpoint opens before the entry point loads anything heavy.
  const { readBuildInfo } = await import("./host/lifetime.js");
  return { buildId: readBuildInfo(distRoot).buildId, supportDir: supportDirOf(env) };
}

export async function daemonProcessDetails(distRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<ProcessDetails> {
  const child = env.PICKY_AGENTD_MODE === "child";
  const sessionId = child ? env.PICKY_AGENTD_SESSION_ID : undefined;
  return { ...(await hostProcessDetails(distRoot, env)), mode: child ? "child" : "primary", ...(sessionId ? { sessionId } : {}) };
}
