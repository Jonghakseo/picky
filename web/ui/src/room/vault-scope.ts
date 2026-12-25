/**
 * Whether this phone's Vault approval cards offer "Always allow": the Mac's switch for it (docs/remote-pwa-plan.md decision
 * 15), as the gateway reports it in the Mac's state (`RemoteMacState.vaultAlwaysAllow`). The gateway checks the switch again
 * for every answer, so this only decides what the card shows. Off until a gateway says otherwise.
 */
import { signal } from "@preact/signals";
import type { ComponentType } from "preact";
import type { PickyExtensionUiRequest } from "@src/protocol";
import type { QuestionNote } from "./bubbles/QuestionBubble";

export const vaultAlwaysOffered = signal(false);

export interface VaultApprovalCardProps {
  request: PickyExtensionUiRequest;
  onAnswer: (value: unknown) => Promise<boolean>;
  onOpenExternal?: ((url: string) => void) | undefined;
  onOpenFile?: ((path: string) => void) | undefined;
  /** As `QuestionBubble`'s: what a desktop card puts beside the buttons. With it the card can take the keyboard. */
  note?: QuestionNote | undefined;
}
/** The desktop's own card for an approval (`../vault-approval/`), and an answered one in its words. The phone sets none and draws the plain question. */
export const desktopApproval = signal<{ Card: ComponentType<VaultApprovalCardProps>; answered: (request: PickyExtensionUiRequest) => PickyExtensionUiRequest } | undefined>(undefined);
