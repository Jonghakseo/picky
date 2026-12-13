/**
 * What a phone, a browser, or a messenger may answer to a Vault use approval (docs/remote-pwa-plan.md decision 15,
 * docs/remote-messenger-plan.md "질문 브리지").
 *
 * "Always allow" stops Picky from asking for that item ever again, so by default it is chosen only at the Mac. The remote
 * channels offer the other scopes ("once", and "session" for a Pickle) and the gateway refuses an answer that picks "always"
 * anyway: hiding the option is not enough, because a script on the page can send any answer it likes. The user can let the
 * phone and web offer it too (`remoteAccess.webVaultAlwaysAllow`, a switch on the Mac, off by default); the gateway reads that
 * switch itself. Messenger channels never offer it.
 *
 * Shared by the gateway's command check, the messenger's buttons, and the web's question card so they cannot drift.
 */
import type { PickyExtensionUiRequest } from "../protocol.js";

/** The Vault scope only the Mac offers. */
export const MAC_ONLY_VAULT_SCOPE = "always";

/** `RemoteError.reason` for an answer the gateway refused because it chose `MAC_ONLY_VAULT_SCOPE`. */
export const VAULT_SCOPE_MAC_ONLY_REASON = "vaultScopeMacOnly";

export function isVaultUseApproval(request: Pick<PickyExtensionUiRequest, "presentation"> | undefined): boolean {
  return request?.presentation?.code === "vaultUseApproval";
}

/** Whether a remote channel may offer this scope option. */
export function remoteMayOfferVaultScope(scope: string): boolean {
  return scope !== MAC_ONLY_VAULT_SCOPE;
}

/**
 * Whether an answer would grant the Mac-only scope. The daemon reads the answer as `{ value: { scope } }` or, without the
 * wrapper, `{ scope }`, with `scope` a string or a one-item list (`normalizeAnswer` and `chosenScope` in the runtime); every
 * one of those shapes is looked at, and a list counts if any entry is the Mac-only scope.
 */
export function answerChoosesMacOnlyVaultScope(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return [value.scope, isRecord(value.value) ? value.value.scope : undefined].some(holdsMacOnlyScope);
}

/**
 * Whether the gateway must refuse a remote answer to `requestId`. `pending` is the request the gateway holds for that
 * room (the Pickle's or the main conversation's open question). An answer to a Vault approval that picks the Mac-only scope
 * is refused, and so is one that picks it for a request the gateway does not hold: without the request it cannot tell
 * whether it is a Vault approval, and refusing costs nothing for any other question. `alwaysAllowed` is the user's switch
 * that lets the channel choose it after all; it is asked only for an answer that picks it.
 */
export function remoteAnswerNeedsMac(
  pending: PickyExtensionUiRequest | undefined,
  requestId: string,
  value: unknown,
  alwaysAllowed: () => boolean = () => false,
): boolean {
  if (!answerChoosesMacOnlyVaultScope(value)) return false;
  if (alwaysAllowed()) return false;
  if (!pending || pending.id !== requestId) return true;
  return isVaultUseApproval(pending);
}

function holdsMacOnlyScope(scope: unknown): boolean {
  if (Array.isArray(scope)) return scope.some((entry) => entry === MAC_ONLY_VAULT_SCOPE);
  return scope === MAC_ONLY_VAULT_SCOPE;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
