import { INBOX_COMMAND_TYPES } from "./inbox-protocol.js";
import { GITHUB_COMMAND_TYPES } from "./github/protocol.js";
import { MEETING_COMMAND_TYPES } from "./meeting-protocol.js";
import { VAULT_COMMAND_TYPES } from "./vault-protocol.js";
import { ALARM_COMMAND_TYPES } from "./session-relay-alarms.js";

/**
 * The Host owns the inbox, alarm, meeting, and GitHub commands. When a service is missing (no `picky.db` for the first two, no connector for
 * the third) the Host says so itself: a daemon would answer an unknown command with a misleading error.
 */
export function hostServiceRefusal(type: string, services: { inbox?: unknown; alarms?: unknown; meetings?: unknown; vault?: unknown; github?: unknown }): { code: string; message: string } | undefined {
  if (!services.inbox && INBOX_COMMAND_TYPES.has(type)) return { code: "inboxUnavailable", message: "The inbox is unavailable: the Host could not open its database (picky.db)." };
  if (!services.alarms && ALARM_COMMAND_TYPES.has(type)) return { code: "alarmsUnavailable", message: "Alarms are unavailable: the Host could not open its database (picky.db)." };
  if (!services.meetings && MEETING_COMMAND_TYPES.has(type)) return { code: "meetingsUnavailable", message: "Meetings are unavailable: the Host could not open its database (picky.db)." };
  if (!services.vault && VAULT_COMMAND_TYPES.has(type)) return { code: "vaultUnavailable", message: "The Vault is unavailable: the Host could not open its database (picky.db)." };
  if (!services.github && GITHUB_COMMAND_TYPES.has(type)) return { code: "githubUnavailable", message: "The GitHub connector is unavailable." };
  return undefined;
}
