/**
 * What client-core tells the Host it is. The one place for this choice and for what it costs today.
 *
 * With a presenter (a shell that shows notices, narration, and overlays) it is a `desktop` client. The Host counts a
 * finished Pickle's notice as delivered once any desktop client got it, so whoever registers this way must show it. It then also
 * takes the mailbox's arrivals, which the Host holds for the next `inbox` client, and lets the Host count on a screen that can show a
 * waiting Vault use (`vault`).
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
import { DOCK_LAYOUT_CAPABILITY } from "@src/host/dock-layout-protocol";
import { GITHUB_CAPABILITY } from "@src/host/github/protocol";
import { INBOX_CAPABILITY } from "@src/host/inbox-protocol";
import { PICKLE_FOLDERS_CAPABILITY } from "@src/host/pickle-folders-protocol";
import { REPOSITORY_CAPABILITY } from "@src/host/repository-protocol";
import { VAULT_CAPABILITY } from "@src/host/vault-protocol";

export interface Registration {
  profile: PickyClientProfile;
  capabilities: readonly string[];
}

/** Exactly what client-core serves (P20-202), and none of it is taken from another client. `meetings` joins with its topic. */
const SERVED_CAPABILITIES: readonly string[] = ["sessionProjectionV2", DOCK_LAYOUT_CAPABILITY, PICKLE_FOLDERS_CAPABILITY, REPOSITORY_CAPABILITY, GITHUB_CAPABILITY];
const PRESENTER_CAPABILITIES: readonly string[] = [INBOX_CAPABILITY, VAULT_CAPABILITY];

export function registrationFor(options: { presenter: boolean }): Registration {
  return options.presenter
    ? { profile: "desktop", capabilities: [...SERVED_CAPABILITIES, ...PRESENTER_CAPABILITIES] }
    : { profile: "core", capabilities: SERVED_CAPABILITIES };
}
