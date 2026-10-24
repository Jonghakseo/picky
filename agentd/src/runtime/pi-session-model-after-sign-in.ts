import { logAgentd } from "../local-log.js";
import type { ThinkingLevel } from "./types.js";

export interface ModelAfterSignInTarget {
  sessionId: string;
  currentModel(): { provider?: string } | undefined;
  /** The pattern the session would be created with now; it may have changed since creation. */
  configuredPattern: string | undefined;
  thinkingLevel: ThinkingLevel | undefined;
  /** Throws when the pattern matches no model the connected accounts can use. */
  setModel(pattern: string | undefined): Promise<void>;
  setThinkingLevel(level: ThinkingLevel): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Pi's agent starts with an `unknown/unknown` placeholder until a model is selected. */
function hasSelectedModel(model: { provider?: string } | undefined): boolean {
  return model !== undefined && model.provider !== "unknown";
}

/**
 * A session created before any account was connected (the main agent starts with the app, so a
 * first sign-in always lands here) holds Pi's placeholder model, and Pi keeps it after the
 * credentials change: every prompt is refused as signed out. Choose a model now, the configured
 * one when the new account can use it, otherwise Pi's automatic choice. A session that already
 * has a model keeps it.
 */
export async function selectModelAfterSignIn(target: ModelAfterSignInTarget): Promise<void> {
  if (hasSelectedModel(target.currentModel())) return;
  try {
    await target.setModel(target.configuredPattern);
  } catch (error) {
    logAgentd("pi model after sign-in fell back to automatic", { sessionId: target.sessionId, modelPattern: target.configuredPattern, error: messageOf(error) });
    // The credentials did reload; a model that still cannot be chosen must not fail the sign-in.
    try {
      await target.setModel(undefined);
    } catch (fallbackError) {
      logAgentd("pi model after sign-in not selected", { sessionId: target.sessionId, error: messageOf(fallbackError) });
      return;
    }
  }
  if (!hasSelectedModel(target.currentModel())) return;
  // Pi clamped the level to what the placeholder supported; restore the configured one.
  if (target.thinkingLevel) target.setThinkingLevel(target.thinkingLevel);
}
