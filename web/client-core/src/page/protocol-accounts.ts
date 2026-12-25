/** The AI accounts the main agent and the Pickles work with, and what this system asks permission for. The daemon keeps the sign-ins. */

/** The daemon's `PiOAuthProviderIdSchema`. */
export type AccountProvider = "openai-codex" | "anthropic" | "google-ai-ultra";
export type SignInMethod = "browser" | "deviceCode";

export interface StoredAccount {
  id: string;
  /** What the provider calls it, usually an email. */
  label?: string;
  /** What the user calls it. */
  name?: string;
  /** Copied from the Pi CLI and not signed in again since. */
  importedFromPi?: true;
  active: boolean;
}

/** `detail`: the address for the two about one, the daemon's words for `service`. The other kinds are worded by the page alone. */
export interface AccountFailure {
  kind: "timedOut" | "disconnected" | "invalidUrl" | "browserNotOpened" | "browserUnavailable" | "codeUnavailable" | "codeMissing" | "service";
  detail?: string;
}

export type AccountStatus =
  /** `unknown` until `accounts.refresh`. */
  | { kind: "unknown" | "checking" | "notConfigured" | "signingOut" }
  /** `source`: where a sign-in that Picky did not store comes from, such as an API key. */
  | { kind: "configured"; source?: string }
  /** `code` arrives a moment after a sign-in with a code began. */
  | { kind: "signingIn"; method: SignInMethod; code?: { userCode: string; url: string } }
  | { kind: "failed"; failure: AccountFailure };

export interface ProviderAccounts {
  status: AccountStatus;
  accounts: StoredAccount[];
  /** What the last action came to, until the next one. */
  notice?: { kind: "switched" | "alreadyConnected"; accountId: string } | { kind: "failed"; failure: AccountFailure };
  /** A switch that has not been answered. */
  switchingTo?: string;
}

export interface AccountsTopicState {
  providers: Record<AccountProvider, ProviderAccounts>;
}

/** What a system may ask for. The shell names those its system really has: on Windows the microphone alone. */
export type PermissionId = "microphone" | "accessibility" | "screenRecording" | "browserContent";

export interface PermissionsState {
  /** Null until the shell answered once, and for good where nobody is there to ask. */
  permissions: Array<{ id: PermissionId; isGranted: boolean; isBusy?: true }> | null;
}

type Done = null;
type OnProvider<Extra = unknown> = { provider: AccountProvider } & Extra;

/**
 * What came of each is in the topic. A refusal carries the `kind` of the failure as its code and `detail` as its message, or `busy`
 * while a sign-in or sign-out of the provider runs.
 */
export interface AccountCommands {
  /** Asks the daemon again, for one provider or for all. It starts no sign-in. */
  "accounts.refresh": { args: { provider?: AccountProvider }; result: Done };
  /**
   * Done when the user finished in the browser, which can take any time; refused with `cancelled` after `accounts.cancelSignIn`. With
   * `accountId` that account is signed in again. With `deviceCode` no page opens: the topic has the code and the address.
   */
  "accounts.signIn": { args: OnProvider<{ method?: SignInMethod; accountId?: string }>; result: Done };
  "accounts.cancelSignIn": { args: OnProvider; result: Done };
  /** Starts the sign-in under way over, so that its page opens again. */
  "accounts.reopenSignIn": { args: OnProvider; result: Done };
  /** Without `accountId` the sign-in in use. */
  "accounts.signOut": { args: OnProvider<{ accountId?: string }>; result: Done };
  "accounts.switch": { args: OnProvider<{ accountId: string }>; result: Done };
  /** An empty name shows the provider's own again. */
  "accounts.rename": { args: OnProvider<{ accountId: string; name: string }>; result: Done };
  /** Has the system ask, or opens the page of its settings. The topic follows what the user does there. */
  "permissions.request": { args: { id: PermissionId }; result: Done };
}
