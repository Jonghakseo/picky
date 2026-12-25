/**
 * What client-core tells the Host it is. The one place for this choice and for what it costs today.
 *
 * With a presenter (a shell that shows notices, narration, and overlays) it is a `desktop` client. The Host counts a
 * finished Pickle's notice as delivered once any desktop client got it, so whoever registers this way must show it. It then also
 * takes the mailbox's arrivals, which the Host holds for the next `inbox` client. While a page shows waiting Vault uses it also says so
 * (`vault`): without such a client the Host refuses a use it has to announce, with `vaultNeedsUser`, as beside no Mac app.
 *
 * Without one (the dev commands, a browser page, tests) it is a `core` client, which takes nothing away from the user's other
 * clients: a background Host keeps such a notice for the inbox, and an app Host holds it for the next desktop client. The price is
 * that the Host reads every registered `core` client as a phone (`isRemoteRegistration` in
 * `agentd/src/host/session-relay-meetings.ts`), so for a `core` client-core:
 * - a message it sends to a Pickle marks that turn as begun on the phone (`remote-turn-origins.ts`): `picky whoami` says so, and
 *   the Pickle may not start a meeting recording;
 * - the Host refuses to start meeting capture for it, and to make it the `meetingWorker`;
 * - a Vault approval offers it no "always allow", and it cannot be the `vaultValues` provider;
 * - it is sent no desktop event (`DESKTOP_ONLY_EVENT_TYPES` in `domain/client-profile.ts`): completion notices, overlays,
 *   narration, device control, and the terminal's sync outcome.
 *
 * Two Host changes would end this (not in this package):
 * - an explicit `remote` flag that the gateway sets. A `core` client is then local with full trust; the first three limits go, and
 *   nothing changes here but this comment.
 * - a presenter lease among desktop clients. client-core then always registers `desktop`, asks for the lease only with a
 *   presenter, and gives it back when the presenter leaves, on the same connection; `profile` below stops depending on it, and
 *   `ClientCore.attachPresenter` stops making a new one.
 */
import type { PickyClientProfile } from "@src/domain/client-profile";
import { CRON_JOBS_CAPABILITY } from "@src/host/cron-jobs/cron-jobs-protocol";
import { DOCK_LAYOUT_CAPABILITY } from "@src/host/dock-layout-protocol";
import { HUB_ACTIVITY_CAPABILITY } from "@src/host/activity-ledger-protocol";
import { APP_SETTINGS_CAPABILITY } from "@src/host/app-settings-protocol";
import { GITHUB_CAPABILITY } from "@src/host/github/protocol";
import { INBOX_CAPABILITY } from "@src/host/inbox-protocol";
import { MEETING_WORKER_CAPABILITY, MEETINGS_CAPABILITY } from "@src/host/meeting-protocol";
import { PICKLE_FOLDERS_CAPABILITY } from "@src/host/pickle-folders-protocol";
import { PLUGIN_CATALOG_CAPABILITY } from "@src/host/plugin-catalog-protocol";
import { REMOTE_ACCESS_CAPABILITY } from "@src/host/remote-access-protocol";
import { REPOSITORY_CAPABILITY } from "@src/host/repository-protocol";
import { VAULT_HOST_VALUES_CAPABILITY, VAULT_REVEAL_CAPABILITY } from "@src/host/vault-host-values-protocol";
import { VAULT_IMPORT_CAPABILITY } from "@src/host/vault-import-protocol";
import { VAULT_CAPABILITY, VAULT_LIST_CAPABILITY } from "@src/host/vault-protocol";

export interface Registration {
  profile: PickyClientProfile;
  capabilities: readonly string[];
}

/** Exactly what client-core serves (P20-202), and none of it is taken from another client. */
const SERVED_CAPABILITIES: readonly string[] = ["sessionProjectionV2", DOCK_LAYOUT_CAPABILITY, PICKLE_FOLDERS_CAPABILITY, REPOSITORY_CAPABILITY, GITHUB_CAPABILITY, APP_SETTINGS_CAPABILITY, MEETINGS_CAPABILITY, PLUGIN_CATALOG_CAPABILITY, CRON_JOBS_CAPABILITY];
/**
 * Only of a desktop client: a file import names a file of this computer, and a ledger beside a Mac app would be a second one. The Vault's
 * list comes whether or not a page shows waiting uses. Never `vaultValues`: it would take the values out of the Host's hands.
 */
const HUB_CAPABILITIES: readonly string[] = [HUB_ACTIVITY_CAPABILITY, VAULT_IMPORT_CAPABILITY, VAULT_LIST_CAPABILITY, VAULT_HOST_VALUES_CAPABILITY];
/** `picky open`, `picky stop`, and `picky main-new` go to the app the user sees, and so does what `picky-debug` asks. */
const SHELL_CAPABILITIES: readonly string[] = ["appControl", "debugControl"];
/** A stored value is read out only after the shell had the system verify the user. */
const SHELL_VAULT_CAPABILITIES: readonly string[] = [VAULT_REVEAL_CAPABILITY];
/** The CLI may ask for what the user sees, and press the talk key. */
const VOICE_CAPABILITIES: readonly string[] = ["externalEntry", "pushToTalkControl"];

export interface Served {
  presenter: boolean;
  /** There are windows to open. */
  shell?: boolean;
  /** The native helper is attached. */
  voice?: boolean;
  /** Some page shows waiting Vault uses. */
  vault?: boolean;
  /** The native helper records. */
  recorder?: boolean;
}

export function registrationFor({ presenter, shell, voice, vault, recorder }: Served): Registration {
  return presenter
    ? { profile: "desktop", capabilities: [...SERVED_CAPABILITIES, INBOX_CAPABILITY, ...(vault ? [VAULT_CAPABILITY] : []), ...(shell ? SHELL_CAPABILITIES : []), ...(voice ? VOICE_CAPABILITIES : []), ...HUB_CAPABILITIES, REMOTE_ACCESS_CAPABILITY, ...(shell ? SHELL_VAULT_CAPABILITIES : []), ...(recorder ? [MEETING_WORKER_CAPABILITY] : [])] }
    : { profile: "core", capabilities: SERVED_CAPABILITIES };
}
