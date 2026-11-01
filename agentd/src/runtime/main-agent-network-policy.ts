import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "./types.js";

/**
 * The main agent answers someone who is watching the conversation, so a dead provider stream must surface
 * quickly instead of waiting out the user's global Pi settings (an 81 s stall on a dropped Codex WebSocket
 * started this). Pi detects a silent stream only through its idle timeout and re-reads both the timeout and
 * the retry policy from the settings manager on every request, so overriding these in-memory getters changes
 * Picky's main agent alone and leaves `~/.pi/agent/settings.json` and Pickles untouched.
 *
 * Values come from three days of `pi provider stream timing` logs (2026-10-29 to 2026-11-01): across 478
 * main-agent requests the longest wait for an event, first event or gap, was 9.1 s (p99 6.1 s). Pickles at
 * xhigh reasoning waited up to 52.6 s for a first event, so higher reasoning levels keep Pi's own timeout.
 */
export const MAIN_AGENT_NETWORK_POLICY = {
  idleTimeoutMs: 30_000,
  retryBaseDelayMs: 1_000,
  maxRetries: 3,
} as const;

const SHORT_TIMEOUT_LEVELS: ReadonlySet<ThinkingLevel> = new Set(["off", "minimal", "low", "medium"]);

export function applyMainAgentNetworkPolicy(
  settingsManager: SettingsManager | undefined,
  currentThinkingLevel: () => ThinkingLevel | undefined,
): void {
  if (!settingsManager) return;
  const piIdleTimeoutMs = settingsManager.getHttpIdleTimeoutMs.bind(settingsManager);
  const piRetrySettings = settingsManager.getRetrySettings.bind(settingsManager);
  settingsManager.getHttpIdleTimeoutMs = () => {
    const configured = piIdleTimeoutMs();
    const level = currentThinkingLevel();
    if (level !== undefined && !SHORT_TIMEOUT_LEVELS.has(level)) return configured;
    // 0 disables Pi's timeout; any positive value shorter than ours is the user's stricter choice.
    return configured > 0 ? Math.min(configured, MAIN_AGENT_NETWORK_POLICY.idleTimeoutMs) : MAIN_AGENT_NETWORK_POLICY.idleTimeoutMs;
  };
  settingsManager.getRetrySettings = () => ({
    ...piRetrySettings(),
    baseDelayMs: MAIN_AGENT_NETWORK_POLICY.retryBaseDelayMs,
    maxRetries: MAIN_AGENT_NETWORK_POLICY.maxRetries,
  });
}
