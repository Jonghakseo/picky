/**
 * The working line as client-core holds it (`presence.line`), in the room's words (web/ui/src/room/policy/presence.ts). The room asks each
 * time it draws, because a retry counts down.
 */
import type { Presence } from "@ui/room/policy/presence";
import { presenceTitle } from "@ui/room/policy/presence";
import { t } from "@ui/i18n";
import type { PresenceLine } from "../../../client-core/src/page/protocol";

export function presenceAt(line: PresenceLine | null, now: number): Presence | null {
  if (!line) return null;
  const { phase, detail, path, skill, agents, attempt, maxAttempts, retryAt, startedAt } = line;
  const words = skill !== undefined ? t("hud.presence.skill", skill) : agents ? t("hud.presence.subagent", agents.join(", ")) : detail;
  const left = retryAt === undefined ? 0 : Date.parse(retryAt) - now;
  const said: Presence = { phase, ...(attempt !== undefined && maxAttempts !== undefined ? { titleArgs: [attempt, maxAttempts] } : {}), ...(startedAt === undefined ? {} : { turnStartedAt: startedAt }) };
  return {
    ...said,
    // Without the seconds, which would be old by the time they are heard (`accessibilityTitle`).
    row: { "aria-label": [presenceTitle(said), words].filter(Boolean).join(", "), title: t("hud.toolCall.row.hint") },
    ...(left > 0 ? { retryInSeconds: Math.ceil(left / 1_000) } : {}),
    ...(words === undefined ? {} : { detail: words }), ...(path === undefined ? {} : { detailHelp: path }),
    ...(startedAt === undefined ? {} : { startedAt }),
  };
}
