import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import { LITERAL_DEFAULTS } from "@src/features/app-settings/catalog.generated";

/** A fresh install's settings with these changes, as far as the voice reads them. */
export function runtimeSettings(changes: Partial<AppSettings> = {}): AppSettings {
  const cursor = { showPiCursor: true, enableFollowSpringAnimation: true, enableIdleAnimations: true };
  return { ...LITERAL_DEFAULTS, sttVocabulary: "Picky, Pickle", mainAgentCwd: "C:\\Work", cursor, ...changes } as AppSettings;
}
