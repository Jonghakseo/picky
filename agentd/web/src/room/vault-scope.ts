/**
 * Whether this phone's Vault approval cards offer "Always allow": the Mac's switch for it (docs/remote-pwa-plan.md decision
 * 15), as the gateway reports it in the Mac's state (`RemoteMacState.vaultAlwaysAllow`). The gateway checks the switch again
 * for every answer, so this only decides what the card shows. Off until a gateway says otherwise.
 */
import { signal } from "@preact/signals";

export const vaultAlwaysOffered = signal(false);
