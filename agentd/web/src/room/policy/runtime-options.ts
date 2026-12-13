/**
 * The model list the composer's settings sheet shows (`session.runtimeOptions`). Apart from the sheet so the composer can
 * load it while the sheet's code arrives on first use (room/lazy-sheets.tsx).
 */
import type { ThinkingLevel } from "../../../../src/protocol";

export interface RuntimeModelOption {
  provider: string;
  modelId: string;
  displayName: string;
  fastModeSupported?: boolean;
}

export interface RuntimeOptions {
  models: RuntimeModelOption[];
  thinkingLevels: ThinkingLevel[];
}

export const THINKING_LEVELS: ThinkingLevel[] = ["off", "low", "medium", "high", "max"];

/**
 * The gateway relays whatever the daemon answers for `session.runtimeOptions`.
 * Only the fields this sheet draws are required, so a daemon that adds fields
 * does not break the sheet and one that answers nothing still opens it.
 */
export function parseRuntimeOptions(data: unknown): RuntimeOptions {
  const record = (data ?? {}) as { models?: unknown; thinkingLevels?: unknown };
  const models: RuntimeModelOption[] = Array.isArray(record.models)
    ? record.models.flatMap((entry) => {
        const model = entry as Partial<RuntimeModelOption>;
        if (typeof model.provider !== "string" || typeof model.modelId !== "string") return [];
        return [
          {
            provider: model.provider,
            modelId: model.modelId,
            displayName: typeof model.displayName === "string" ? model.displayName : model.modelId,
            fastModeSupported: model.fastModeSupported === true,
          },
        ];
      })
    : [];
  const levels = Array.isArray(record.thinkingLevels)
    ? record.thinkingLevels.filter((level): level is ThinkingLevel =>
        THINKING_LEVELS.includes(level as ThinkingLevel),
      )
    : [];
  return { models, thinkingLevels: levels.length > 0 ? levels : THINKING_LEVELS };
}

/** The model list's load, as the HUD's picker shows it: spinner, list, or a failure with a retry. */
export type RuntimeOptionsState =
  | { status: "loading" }
  | { status: "failed"; reason: "macOffline" | "other" }
  | { status: "loaded"; options: RuntimeOptions };

