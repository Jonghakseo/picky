import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PromptCacheWrite } from "./prompt-cache-lifetime.js";
import type { RuntimeEvent } from "./types.js";

/**
 * Whether compacting a Pickle runs without a model request: the user's vcc-ko package
 * (`@ryan_nookpi/pi-extension-vcc-ko`, a curated Hub plugin) is loaded in the session and handles
 * `/compact` for the model's provider. Picky's own vcc port compacts only the main agent.
 *
 * vcc-ko answers `session_before_compact` itself only while its config keeps
 * `overrideDefaultCompaction` on (the default) and the provider is not in `skipForProviders`
 * (`src/hooks/before-compact.ts` of vcc-ko 0.2.0). The config is read the way vcc-ko reads it,
 * at the time of the question. Upstream pi-vcc and other compactors are not recognized.
 */
export const VCC_KO_COMMAND = "pi-vcc-ko";

export function vccKoCompactsWithoutModel(
  commandNames: readonly string[],
  provider: string,
  readConfig: () => unknown = readVccKoConfig,
): boolean {
  if (!commandNames.includes(VCC_KO_COMMAND)) return false;
  const config = readConfig();
  const settings = config !== null && typeof config === "object" ? config as Record<string, unknown> : {};
  if (settings.overrideDefaultCompaction === false) return false;
  const skipped = Array.isArray(settings.skipForProviders) ? settings.skipForProviders : [];
  return !skipped.some((entry) => typeof entry === "string" && entry.toLowerCase() === provider.toLowerCase());
}

function readVccKoConfig(): unknown {
  const path = process.env.PI_VCC_KO_CONFIG_PATH ?? join(homedir(), ".pi", "agent", "pi-vcc-ko-config.json");
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

type SessionWithCommands = { readonly extensionRunner: { getRegisteredCommands(): Array<{ name: string }> } };

/** The runtime event for a cache write, judged against the session's extensions at the time of the write. */
export function promptCacheEvent(write: PromptCacheWrite, session: SessionWithCommands | undefined): Extract<RuntimeEvent, { type: "prompt_cache" }> {
  const freeCompaction = vccKoCompactsWithoutModel(registeredCommandNames(session), write.provider);
  return { type: "prompt_cache", usedAt: write.usedAt, expiresAt: write.expiresAt, freeCompaction };
}

/** Commands the session's extensions registered; empty before the session exists or when Pi cannot list them. */
function registeredCommandNames(session: SessionWithCommands | undefined): string[] {
  try {
    return session?.extensionRunner.getRegisteredCommands().map((command) => command.name) ?? [];
  } catch {
    return [];
  }
}
