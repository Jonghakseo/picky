import type { RuntimeCreateOptions, ThinkingLevel } from "../runtime/types.js";
import { logAgentd } from "../local-log.js";

const thinkingLevels = new Set<string>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/**
 * Snapshot the new-Pickle defaults without changing the runtime shared by existing
 * sessions. On the primary daemon `readSetting` answers from its core settings,
 * waiting briefly for the Picky app's first hand-over; a key it cannot read
 * keeps the default the daemon started with.
 */
export async function readNewPickleRuntimeDefaults(readSetting: (key: string) => Promise<unknown>): Promise<RuntimeCreateOptions> {
  const read = async (key: string): Promise<string | undefined> => {
    try {
      const value = await readSetting(key);
      if (typeof value === "string"
        && (key === "pickleAgent.model" || value === "automatic" || thinkingLevels.has(value))) {
        return value;
      }
      logAgentd("new Pickle runtime default missing or invalid; preserving startup default", { key });
    } catch (error) {
      logAgentd("new Pickle runtime default unavailable; preserving startup default", { key, message: error instanceof Error ? error.message : String(error) });
    }
    return undefined;
  };
  const [model, thinking] = await Promise.all([read("pickleAgent.model"), read("pickleAgent.thinkingLevel")]);
  return {
    ...(model !== undefined ? { modelPattern: model.trim() || null } : {}),
    ...(thinking !== undefined ? { thinkingLevel: thinking === "automatic" ? null : thinking as ThinkingLevel } : {}),
  };
}
