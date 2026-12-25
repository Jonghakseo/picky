import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { LogField } from "../local-log.js";
import {
  applyVaultDraftDefaults,
  VAULT_LIMITS,
  VAULT_OTP_DEFAULTS,
  VaultItemDraftSchema,
  vaultNameKey,
  VaultRequestError,
  type VaultAction,
  type VaultAgentErrorCode,
  type VaultApprovalBasis,
  type VaultBrowserFields,
  type VaultBrowserSubmit,
  type VaultCommandAction,
  type VaultDecision,
  type VaultGrant,
  type VaultHttpAction,
  type VaultItem,
  type VaultItemDraft,
  type VaultItemPatch,
  type VaultItemsPatch,
  type VaultListedItem,
  type VaultNotice,
  type VaultOutcome,
  type VaultRequester,
  type VaultRoute,
  type VaultScope,
  type VaultSecret,
  type VaultUse,
  type VaultUseOutcome,
} from "../domain/vault.js";
import { VaultBrowserError, type VaultBrowserPort } from "./vault-browser.js";
import { sendVaultHttpRequest, VaultHttpError, type VaultHttpOptions } from "./vault-http.js";
import {
  applicationNeedsUser,
  applyVaultItemPatch,
  checkVaultLoginPage,
  checkVaultNoticeFire,
  checkVaultStillAllowed,
  checkVaultCommandUse,
  checkVaultUse,
  decideVaultEnrollApplication,
  decideVaultSecretsApplication,
  describeVaultCommand,
  describeVaultPage,
  describeVaultTarget,
  itemUsableBy,
  lookAtVaultUse,
  requesterKindOf,
  secretsOfSpec,
  vaultErrorMessage,
  vaultFillShapeProblem,
  vaultItemChangeEffects,
  vaultItemPatchForItem,
  vaultItemSettingsDiffer,
  vaultPromptSecrets,
  vaultRequestShapeProblem,
  vaultSecretsOfFill,
  type VaultUseSpec,
} from "./vault-policy.js";
import type { VaultErrorCode } from "./vault-protocol.js";
import type { VaultStore } from "./vault-store.js";

/** A refusal of a command from the app's Hub page (`VaultErrorCode`). Agents' refusals are `VaultRequestError`. */
export class VaultError extends Error {
  constructor(readonly code: VaultErrorCode, message: string) {
    super(message);
  }
}

export interface VaultSnapshot {
  revision: number;
  items: VaultItem[];
  grants: VaultGrant[];
  notices: VaultNotice[];
  /** Only where the Host keeps the values (`VaultHostHolder`), and once it knows: the items without their value, and the logins without their code's key. */
  withoutValue?: string[];
  withoutOtp?: string[];
}
export type VaultValuePresence = Required<Pick<VaultSnapshot, "withoutValue" | "withoutOtp">>;

/** One session connection that registered `vault`. `desktop` is false for a phone's gateway connection, which cannot show a notice to the user at the Mac. */
export interface VaultClient {
  sendVaultSnapshot(snapshot: VaultSnapshot): void;
}

/** What the app is asked to read from the Keychain: a token, a login's password, or the current one-time code of its seed. */
export type VaultValueField = "token" | "password" | "otpCode";

/** The connection that registered `vaultValues`: the app, which reads values from the Keychain. */
export interface VaultValueProvider {
  requestVaultValue(requestId: string, itemId: string, field: VaultValueField): void;
  /** Keep `value` in the Keychain as the item's token or password and answer with `completeVaultValueStore`. A provider without it cannot take a value. */
  storeVaultValue?(requestId: string, itemId: string, field: "token" | "password", value: string): void;
  /** Read the QR code in the picture at `imagePath`, keep its seed in the Keychain, and answer with `completeVaultOtpEnroll`. A provider without it cannot enroll. */
  requestVaultOtpEnroll?(requestId: string, itemId: string, imagePath: string): void;
  /** Where it keeps them, as an error names it. Absent: the Mac's Keychain. */
  readonly storeName?: string;
}

/** The Host as the holder of the values, where no Mac app is (`vault-host-values.ts`): what the Mac's pages ask of their own app is asked of it. */
export interface VaultHostHolder extends VaultValueProvider, VaultClient {
  /** Undefined until it has looked. Reads no value. */
  presence(items: readonly VaultItem[]): VaultValuePresence | undefined;
  /** Looks again at which values are there. */
  lookAgain(): Promise<void>;
  /** The item's token or password for the user's own eyes; `{}` when there is none, undefined when it cannot be read. */
  readForUser(item: VaultItem): Promise<{ value?: string } | undefined>;
  /** Keeps a login's one-time code key, then runs `attach`, which makes the list show it. False when it was not kept; without the list showing it the key goes again. */
  keepOtpKey(itemId: string, link: string, attach: () => void): Promise<boolean>;
}

export interface VaultServiceOptions {
  store: VaultStore;
  fetch?: typeof fetch;
  http?: Pick<VaultHttpOptions, "timeoutMs" | "maxBodyBytes">;
  /** The page the browser routes read and fill (`vault-browser.ts`). Without it they answer `vaultBrowserUnavailable`. */
  browser?: VaultBrowserPort;
  /** Where an enrollment's picture of the tab is written (0700); removed again when the use ends. Without it enrolling is unavailable. */
  tmpDir?: string;
  now?: () => number;
  /** Runs `callback` once after `ms` and returns what cancels it. Tests drive it by hand. */
  schedule?: (callback: () => void, ms: number) => () => void;
  idFactory?: (kind: "ticket" | "notice" | "value") => string;
  valueTimeoutMs?: number;
  sweepIntervalMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/** How long the app has to read a value from the Keychain and answer. */
export const VAULT_VALUE_TIMEOUT_MS = 20_000;
/** How often the service drops approval tickets that ran out. */
export const VAULT_SWEEP_INTERVAL_MS = 5_000;
/**
 * A ticket with a time limit is swept this long after it, not at it: the dialog's own timeout dismisses it at the limit, and that answer
 * (`dismissed`) still finds the ticket and is recorded as a timeout.
 */
export const VAULT_TICKET_SWEEP_GRACE_MS = 30_000;
/** Tickets waiting for an answer at once; past it the oldest is dropped as expired. A tool that never answers must not grow the table without end. */
export const VAULT_MAX_TICKETS = 200;
/** A one-time code with less than this left is not typed: it may run out before the site reads it, so the next one is waited for. */
export const VAULT_OTP_MIN_REMAINING_SECONDS = 3;
/** Past the end of a code the app is asked again after this long, so the next window has surely begun. */
export const VAULT_OTP_WAIT_MARGIN_MS = 1_000;
/** However long the code lives, the wait for the next one ends after this: the daemon's limit for a browser route has to hold (docs 10.4). */
export const VAULT_OTP_MAX_WAIT_MS = 35_000;
/** The code's life when the app does not say (the usual time-based step). */
const OTP_DEFAULT_LIFETIME_SECONDS = 30;

const defaultSchedule = (callback: () => void, ms: number): (() => void) => {
  const timer = setTimeout(callback, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

/** What a use does: a request, a fill of the login's fields, or an enrollment of its one-time code. */
type UseKind =
  | { route: "http"; method: string; url: string; headers?: Record<string, string> | undefined; body?: string | undefined }
  | { route: "browser"; pageId: string; fields: VaultBrowserFields; submit?: VaultBrowserSubmit | undefined; /** The tab's host and path when it was read. */ page: string }
  | { route: "otpEnroll"; pageId: string; qr?: string | undefined; page: string }
  | { route: "command"; env: string };

const specOf = (use: UseKind): VaultUseSpec =>
  use.route === "http" ? { route: "http", method: use.method, url: use.url }
    : use.route === "browser" ? { route: "browser", secrets: vaultSecretsOfFill(use.fields) }
      : use.route === "command" ? { route: "command" }
        : { route: "otpEnroll" };

/** How a use is told apart in a record, a notice, and a prompt: the route and, for a fill, which secrets go in (never a value). */
interface UseVia {
  route: VaultRoute;
  secrets?: Array<"password" | "otp">;
}

const HTTP_VIA: UseVia = { route: "http" };
const ENROLL_VIA: UseVia = { route: "otpEnroll" };
const COMMAND_VIA: UseVia = { route: "command" };
const viaOf = (use: UseKind): UseVia => {
  switch (use.route) {
    case "browser": return { route: "browser", secrets: vaultPromptSecrets(vaultSecretsOfFill(use.fields)) };
    case "http": return HTTP_VIA;
    case "otpEnroll": return ENROLL_VIA;
    case "command": return COMMAND_VIA;
  }
};

interface Ticket {
  id: string;
  itemId: string;
  who: VaultRequester;
  use: UseKind;
  /** Where, for a prompt, a notice, and a use record: a request's `describeVaultTarget`, or the tab's host and path for the browser routes. */
  target: string;
  scopes: VaultScope[];
  /** The tool call that asked (`callId` of the action); `cancel` finds the ticket by it. */
  callId: string;
  /** The turn began from text that came in from outside: the answer is the only way through, whatever the item says. */
  externalTurn: boolean;
  /** Epoch ms. Absent: the ticket waits for as long as the dialog does. */
  expiresAt?: number;
}

/** Why a request that was waiting ended without the user deciding: its turn was stopped, or the daemon link it came in on closed. */
type StopReason = "turnStopped" | "linkClosed";

type NoticeEnd = { kind: "fired" } | { kind: "cancelled"; detail?: StopReason } | { kind: "refused"; code: VaultAgentErrorCode } | { kind: "stopped" };

interface PendingNotice {
  notice: VaultNotice;
  who: VaultRequester;
  use: UseKind;
  externalTurn: boolean;
  callId: string;
  linkId: string | undefined;
  cancelTimer: () => void;
  settle: (end: NoticeEnd) => void;
}

/** A use that is past the user's say and not yet over, or watched while it reads a tab. `stop` is set by whatever ends it meanwhile. */
interface Execution {
  sessionId: string;
  callId: string;
  linkId: string | undefined;
  stop?: StopReason | "sessionRemoved";
  /** Set while the use waits (for the next one-time code): ends the wait at once when `stop` is set. */
  wake?: () => void;
}

interface PendingValue {
  provider: VaultValueProvider;
  resolve: (answer: { value: string; expiresInSeconds?: number | undefined }) => void;
  reject: (error: VaultRequestError) => void;
  cancelTimer: () => void;
}

interface PendingStore {
  provider: VaultValueProvider;
  resolve: () => void;
  reject: (error: VaultError) => void;
  cancelTimer: () => void;
}

interface PendingEnroll {
  provider: VaultValueProvider;
  resolve: (answer: { issuer?: string | undefined; account?: string | undefined }) => void;
  reject: (error: VaultRequestError) => void;
  cancelTimer: () => void;
}

/** What `execute` needs to carry out one use. */
interface UseCall {
  item: VaultItem;
  who: VaultRequester;
  use: UseKind;
  basis: VaultApprovalBasis;
  target: string;
  externalTurn: boolean;
  callId: string;
  /** The daemon link the request came in on; absent when the caller does not track links. */
  linkId?: string | undefined;
}

const grantKey = (itemId: string, sessionId: string, secret: VaultSecret): string => `${itemId}\u0000${sessionId}\u0000${secret}`;
const basisOf = (item: VaultItem): VaultApprovalBasis => (item.approval === "direct" ? "direct" : item.approval === "notify" ? "notified" : "asked");

/**
 * The Vault's state machine (docs/vault-implementation.md 5, 10): the Host's one keeper of the items, the approval tickets, the waiting
 * notices, and the "until this Pickle ends" grants. It decides nothing itself. Every judgment is a pure function in `vault-policy.ts`;
 * this class orders the calls and applies their effects. Each public method looks and changes state in one synchronous stretch, and
 * after every `await` it looks again (the item, the grant, the session, the tab) before it goes on.
 *
 * Grants, tickets, and notices live in memory only. A Host that restarts forgets them and asks again.
 */
export class VaultService {
  private readonly clients = new Map<VaultClient, { desktop: boolean }>();
  private providers: VaultValueProvider[] = [];
  private ownHolder: VaultHostHolder | undefined;
  /** Items made a moment ago whose value is on its way: not told as missing. */
  private readonly expectingValue = new Set<string>();
  /** The presence the last snapshot told. */
  private toldPresence = "";
  private readonly tickets = new Map<string, Ticket>();
  private readonly notices = new Map<string, PendingNotice>();
  private readonly grants = new Map<string, VaultGrant>();
  private readonly valueRequests = new Map<string, PendingValue>();
  private readonly enrollRequests = new Map<string, PendingEnroll>();
  private readonly storeRequests = new Map<string, PendingStore>();
  /** Uses past their value request and not yet sent, or reading a tab; a session that is removed, a stopped turn, or a closed link marks its own. */
  private readonly executions = new Set<Execution>();
  /** The last one-time code typed for each login and when it ends: the same code is never typed twice (10.1). Memory only. */
  private readonly lastCodes = new Map<string, { code: string; expiresAt: number }>();
  private revision = 0;
  private cancelSweep: (() => void) | undefined;
  private stopped = false;
  private readonly now: () => number;
  private readonly schedule: (callback: () => void, ms: number) => () => void;
  private readonly idFactory: (kind: "ticket" | "notice" | "value") => string;

  constructor(private readonly options: VaultServiceOptions) {
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? defaultSchedule;
    this.idFactory = options.idFactory ?? ((kind) => `${kind}-${randomUUID().slice(0, 12)}`);
  }

  /** Starts the sweep of tickets that ran out. */
  start(): void {
    this.stopped = false;
    this.scheduleSweep();
  }

  /** Ends everything that waits: timers, notices, value requests. Nothing is applied and nothing is sent after it. */
  stop(): void {
    this.stopped = true;
    this.cancelSweep?.();
    this.cancelSweep = undefined;
    for (const pending of [...this.notices.values()]) this.endNotice(pending, { kind: "stopped" }, false);
    for (const [requestId, pending] of [...this.valueRequests]) {
      this.valueRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(new VaultRequestError("vaultUnavailable", vaultErrorMessage("vaultUnavailable")));
    }
    for (const [requestId, pending] of [...this.enrollRequests]) {
      this.enrollRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(new VaultRequestError("vaultUnavailable", vaultErrorMessage("vaultUnavailable")));
    }
    for (const [requestId, pending] of [...this.storeRequests]) {
      this.storeRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(new VaultError("vaultAppUnavailable", "The Vault stopped before the value was kept."));
    }
    for (const execution of this.executions) this.stopExecution(execution, "linkClosed");
    this.tickets.clear();
    this.clients.clear();
    this.providers = [];
  }

  // MARK: Clients

  attach(client: VaultClient, info: { desktop: boolean }): void {
    this.clients.set(client, info);
    client.sendVaultSnapshot(this.snapshot());
  }

  detach(client: VaultClient): void {
    this.clients.delete(client);
  }

  /** Whether some desktop client registered `vault`: the notice of "notify" has someone to show it to. */
  get desktopClients(): number {
    let count = 0;
    for (const info of this.clients.values()) if (info.desktop) count += 1;
    return count;
  }

  /** The provider that attached last is asked for values. Registering again keeps a provider's place. */
  attachValueProvider(provider: VaultValueProvider): void {
    if (!this.providers.includes(provider)) this.providers = [...this.providers, provider];
  }

  /** Makes the Host the holder for as long as no client registers as one. */
  attachHostHolder(holder: VaultHostHolder): void {
    this.ownHolder = holder;
    this.attachValueProvider(holder);
    this.attach(holder, { desktop: false });
  }

  /** The Host's own holder, while it is the one that is asked. */
  get hostHolder(): VaultHostHolder | undefined {
    return this.ownHolder && this.providers.at(-1) === this.ownHolder ? this.ownHolder : undefined;
  }

  /** Whether this Host keeps values itself at all. */
  get hasHostHolder(): boolean {
    return this.ownHolder !== undefined;
  }

  /** The Host's holder kept or lost values: everybody with the list is told, when that changes what the list says. */
  valuePresenceChanged(): void {
    if (this.stopped) return;
    if (JSON.stringify(this.presenceOf(this.options.store.list())) !== this.toldPresence) this.publish();
  }

  private presenceOf(items: readonly VaultItem[]): VaultValuePresence | undefined {
    return this.hostHolder?.presence(items.filter(({ id }) => !this.expectingValue.has(id)));
  }

  detachValueProvider(provider: VaultValueProvider): void {
    this.providers = this.providers.filter((existing) => existing !== provider);
    const gone = (): VaultRequestError => new VaultRequestError("vaultAppUnavailable", vaultErrorMessage("vaultAppUnavailable"));
    for (const [requestId, pending] of [...this.valueRequests]) {
      if (pending.provider !== provider) continue;
      this.valueRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(gone());
    }
    for (const [requestId, pending] of [...this.enrollRequests]) {
      if (pending.provider !== provider) continue;
      this.enrollRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(gone());
    }
    for (const [requestId, pending] of [...this.storeRequests]) {
      if (pending.provider !== provider) continue;
      this.storeRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(new VaultError("vaultAppUnavailable", "Picky.app went away before it kept the value. Open Picky and try again."));
    }
  }

  /** The answer of the app to `vaultValueRequested`. Only the provider that was asked counts; anything else changes nothing and returns false. */
  completeValueRequest(
    provider: VaultValueProvider,
    answer: { requestId: string; value?: string | undefined; expiresInSeconds?: number | undefined; errorCode?: "vaultValueMissing" | "vaultKeychainFailed" | undefined },
  ): boolean {
    const pending = this.valueRequests.get(answer.requestId);
    if (!pending || pending.provider !== provider) return false;
    this.valueRequests.delete(answer.requestId);
    pending.cancelTimer();
    if (answer.errorCode === "vaultKeychainFailed") pending.reject(new VaultRequestError("vaultValueMissing", `The credential could not be read from ${provider.storeName ?? "the Mac's Keychain"}.`));
    else if (answer.errorCode !== undefined || answer.value === undefined || answer.value === "") pending.reject(new VaultRequestError("vaultValueMissing", vaultErrorMessage("vaultValueMissing")));
    else pending.resolve({ value: answer.value, expiresInSeconds: answer.expiresInSeconds });
    return true;
  }

  /** The answer of the app to `vaultValueStoreRequested`: it kept the value, or its Keychain did not take it. Same rule as for a value. */
  completeValueStore(provider: VaultValueProvider, answer: { requestId: string; errorCode?: "vaultKeychainFailed" | undefined }): boolean {
    const pending = this.storeRequests.get(answer.requestId);
    if (!pending || pending.provider !== provider) return false;
    this.storeRequests.delete(answer.requestId);
    pending.cancelTimer();
    if (answer.errorCode !== undefined) pending.reject(new VaultError("vaultKeychainFailed", `Picky could not keep the value in ${provider.storeName ?? "the Mac's Keychain"}.`));
    else pending.resolve();
    return true;
  }

  /** The answer of the app to `vaultOtpEnrollRequested`: what the QR code says it is for, or why the app could not keep it. Same rule as for a value. */
  completeOtpEnroll(
    provider: VaultValueProvider,
    answer: { requestId: string; issuer?: string | undefined; account?: string | undefined; errorCode?: "vaultOtpNoQr" | "vaultOtpUnsupported" | "vaultKeychainFailed" | undefined },
  ): boolean {
    const pending = this.enrollRequests.get(answer.requestId);
    if (!pending || pending.provider !== provider) return false;
    this.enrollRequests.delete(answer.requestId);
    pending.cancelTimer();
    if (answer.errorCode === "vaultOtpNoQr" || answer.errorCode === "vaultOtpUnsupported") pending.reject(new VaultRequestError(answer.errorCode, vaultErrorMessage(answer.errorCode)));
    else if (answer.errorCode !== undefined) pending.reject(new VaultRequestError("vaultRequestFailed", `Picky could not keep the one-time code's key in ${provider.storeName ?? "the Mac's Keychain"}.`));
    else pending.resolve({ issuer: answer.issuer, account: answer.account });
    return true;
  }

  snapshot(): VaultSnapshot {
    const items = this.options.store.list();
    return {
      revision: this.revision,
      items,
      grants: [...this.grants.values()],
      notices: [...this.notices.values()].map((pending) => pending.notice),
      ...this.presenceOf(items),
    };
  }

  // MARK: Management commands (the Hub page)

  createItem(draft: VaultItemDraft): VaultItem {
    const { store } = this.options;
    if (store.get(draft.id)) throw new VaultError("vaultInvalid", "An item with that id already exists.");
    if (store.getByName(draft.name)) throw new VaultError("vaultNameTaken", "An item with that name already exists.");
    const item = applyVaultDraftDefaults(draft, new Date(this.now()).toISOString());
    try {
      store.insert(item);
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    this.publish();
    return item;
  }

  /**
   * Creates an item whose value the caller holds (the CLI, 13.3). The Host keeps no value, so the app has to: the item is created
   * turned off, the value goes to the value holder, and once the app has kept it the item is turned on (unless the draft says off).
   * No app, no answer in time, or a Keychain that refuses removes the item again, so nothing is left that agents see and cannot use.
   * The value is held only for this call.
   */
  async createItemWithValue(draft: VaultItemDraft, value: string): Promise<VaultItem> {
    const provider = this.providers.at(-1);
    if (!provider?.storeVaultValue) throw new VaultError("vaultAppUnavailable", "Picky.app is not running, so the value cannot be kept in the Keychain. Open Picky and try again.");
    this.expectingValue.add(draft.id);
    let created: VaultItem | undefined;
    try {
      created = this.createItem({ ...draft, enabled: false });
      await this.requestStore(provider, created.id, created.kind === "login" ? "password" : "token", value);
    } catch (error) {
      // The item may be gone already (the user removed it meanwhile); the reason the value was not kept is what the caller hears.
      // A Vault that stopped has no store to remove from: the item stays, turned off, and the Hub page flags it as without a value.
      if (created && !this.stopped && this.options.store.get(created.id)) this.removeItem(created.id);
      throw error;
    } finally {
      this.expectingValue.delete(draft.id);
    }
    return draft.enabled === false ? created : this.updateItem(created.id, { enabled: true });
  }

  /** Whether a client is there that reads and keeps values. */
  get canKeepValues(): boolean {
    return this.providers.at(-1)?.storeVaultValue !== undefined;
  }

  /** An import (11.3) compares the password kept for a login with the file's. No agent uses it, so there is no use record. */
  async readLoginPassword(itemId: string): Promise<string> {
    const provider = this.providers.at(-1);
    if (!provider) throw this.requestError("vaultAppUnavailable");
    const requestId = this.idFactory("value");
    const { value } = await new Promise<{ value: string }>((resolve, reject) => {
      const fail = (): void => {
        this.valueRequests.delete(requestId);
        pending.cancelTimer();
        reject(this.requestError("vaultAppUnavailable"));
      };
      const pending: PendingValue = { provider, resolve, reject, cancelTimer: this.schedule(fail, this.options.valueTimeoutMs ?? VAULT_VALUE_TIMEOUT_MS) };
      this.valueRequests.set(requestId, pending);
      try {
        provider.requestVaultValue(requestId, itemId, "password");
      } catch {
        fail();
      }
    });
    return value;
  }

  /** An import hands over the password of a login it made or found changed. */
  async keepLoginPassword(itemId: string, password: string): Promise<void> {
    const provider = this.providers.at(-1);
    if (!provider?.storeVaultValue) throw new VaultError("vaultAppUnavailable", "Picky.app is not running, so the value cannot be kept.");
    await this.requestStore(provider, itemId, "password", password);
  }

  /** The user gives an item another value (`PickyVaultStore.replaceValue`); its settings and the remembered permissions stay. */
  async replaceItemValue(itemId: string, value: string): Promise<void> {
    const item = this.options.store.get(itemId);
    if (!item) throw new VaultError("vaultNotFound", "There is no such item.");
    // A token is pasted, with whatever space came along; a space may be part of a password.
    const kept = item.kind === "token" ? value.trim() : value;
    if (kept === "") throw new VaultError("vaultInvalid", "There is no value to keep.");
    const provider = this.providers.at(-1);
    if (!provider?.storeVaultValue) throw new VaultError("vaultAppUnavailable", "Nothing is there to keep the value.");
    await this.requestStore(provider, itemId, item.kind === "login" ? "password" : "token", kept);
  }

  private requestStore(provider: VaultValueProvider, itemId: string, field: "token" | "password", value: string): Promise<void> {
    const requestId = this.idFactory("value");
    const unavailable = (): VaultError => new VaultError("vaultAppUnavailable", "Picky.app did not keep the value in time. Open Picky and try again.");
    return new Promise((resolve, reject) => {
      const pending: PendingStore = {
        provider,
        resolve,
        reject,
        cancelTimer: this.schedule(() => {
          this.storeRequests.delete(requestId);
          reject(unavailable());
        }, this.options.valueTimeoutMs ?? VAULT_VALUE_TIMEOUT_MS),
      };
      this.storeRequests.set(requestId, pending);
      try {
        provider.storeVaultValue?.(requestId, itemId, field, value);
      } catch {
        this.storeRequests.delete(requestId);
        pending.cancelTimer();
        reject(unavailable());
      }
    });
  }

  /**
   * Creates the items that can be created and says why each of the others cannot (11.4). Each element is checked on its own, in the order
   * sent: one that does not parse, or whose id is in the store or among the earlier elements, is `vaultInvalid`; one whose name is in the
   * store or already taken by an element accepted before it is `vaultNameTaken`. The accepted ones are written in one transaction and
   * the snapshot goes out once, and not at all when nothing was created.
   */
  createItems(elements: readonly unknown[]): { created: string[]; rejected: Array<{ index: number; code: "vaultInvalid" | "vaultNameTaken" }> } {
    if (elements.length === 0 || elements.length > VAULT_LIMITS.itemsBatchMax) throw new VaultError("vaultInvalid", `Give between 1 and ${VAULT_LIMITS.itemsBatchMax} items.`);
    const { store } = this.options;
    const nowIso = new Date(this.now()).toISOString();
    const seenIds = new Set<string>();
    const takenNames = new Set<string>();
    const accepted: VaultItem[] = [];
    const rejected: Array<{ index: number; code: "vaultInvalid" | "vaultNameTaken" }> = [];
    elements.forEach((element, index) => {
      const parsed = VaultItemDraftSchema.safeParse(element);
      if (!parsed.success) {
        rejected.push({ index, code: "vaultInvalid" });
        return;
      }
      const draft = parsed.data;
      const repeatedId = seenIds.has(draft.id) || store.get(draft.id) !== undefined;
      seenIds.add(draft.id);
      if (repeatedId) {
        rejected.push({ index, code: "vaultInvalid" });
        return;
      }
      const nameKey = vaultNameKey(draft.name);
      if (takenNames.has(nameKey) || store.getByName(draft.name)) {
        rejected.push({ index, code: "vaultNameTaken" });
        return;
      }
      takenNames.add(nameKey);
      accepted.push(applyVaultDraftDefaults(draft, nowIso));
    });
    if (accepted.length > 0) {
      try {
        store.insertAll(accepted);
      } catch (error) {
        throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
      }
      this.publish();
    }
    return { created: accepted.map((item) => item.id), rejected };
  }

  updateItem(itemId: string, patch: VaultItemPatch): VaultItem {
    const { store } = this.options;
    const current = store.get(itemId);
    if (!current) throw new VaultError("vaultNotFound", "There is no such item.");
    if (patch.name !== undefined) {
      const owner = store.getByName(patch.name);
      if (owner && owner.id !== itemId) throw new VaultError("vaultNameTaken", "An item with that name already exists.");
    }
    const patched = applyVaultItemPatch(current, patch, new Date(this.now()).toISOString());
    if (!patched.ok) throw new VaultError("vaultInvalid", patched.message);
    const next = patched.item;
    try {
      store.update(next);
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    this.applyItemChange(current, next);
    this.publish();
    return next;
  }

  /**
   * Applies one patch to the items that exist, in one transaction (12): a write that fails changes none. An id that is not an item, or
   * that was named before, is skipped. An item the patch leaves as it was is not written again. Each changed item gets what a single
   * `updateItem` does to its grants and waiting notices. Returns the ids that are items, in the order sent, which now all read as the
   * patch says; the snapshot goes out once, and not at all when nothing changed.
   */
  updateItems(itemIds: readonly string[], patch: VaultItemsPatch): string[] {
    if (itemIds.length === 0 || itemIds.length > VAULT_LIMITS.itemsBatchMax) throw new VaultError("vaultInvalid", `Give between 1 and ${VAULT_LIMITS.itemsBatchMax} items.`);
    const { store } = this.options;
    const nowIso = new Date(this.now()).toISOString();
    const found: string[] = [];
    const changes: Array<{ before: VaultItem; after: VaultItem }> = [];
    for (const itemId of new Set(itemIds)) {
      const before = store.get(itemId);
      if (!before) continue;
      found.push(itemId);
      const itemPatch = vaultItemPatchForItem(before, patch);
      if (!itemPatch.ok) throw new VaultError("vaultInvalid", itemPatch.message);
      const patched = applyVaultItemPatch(before, itemPatch.patch, nowIso);
      if (!patched.ok) throw new VaultError("vaultInvalid", patched.message);
      if (vaultItemSettingsDiffer(before, patched.item)) changes.push({ before, after: patched.item });
    }
    if (changes.length === 0) return found;
    try {
      store.updateAll(changes.map((change) => change.after));
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    for (const change of changes) this.applyItemChange(change.before, change.after);
    this.publish();
    return found;
  }

  removeItem(itemId: string): void {
    const item = this.options.store.get(itemId);
    if (!item) throw new VaultError("vaultNotFound", "There is no such item.");
    try {
      this.options.store.remove(itemId);
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    this.forgetRemoved(itemId);
    this.publish();
  }

  /**
   * Removes the items that exist, in one transaction (11.7): a write that fails removes none. An id that is not an item, or that was named
   * before, is skipped. Returns the ids actually removed, in the order sent; the snapshot goes out once, and not at all when nothing went.
   */
  removeItems(itemIds: readonly string[]): string[] {
    if (itemIds.length === 0 || itemIds.length > VAULT_LIMITS.itemsBatchMax) throw new VaultError("vaultInvalid", `Give between 1 and ${VAULT_LIMITS.itemsBatchMax} items.`);
    let removed: string[];
    try {
      removed = this.options.store.removeAll([...new Set(itemIds)]);
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    if (removed.length === 0) return removed;
    for (const id of removed) this.forgetRemoved(id);
    this.publish();
    return removed;
  }

  /** What the service remembers of a removed item: the grants, the last code, the approval tickets, and the notices waiting on it. */
  private forgetRemoved(itemId: string): void {
    this.dropGrantsOf(itemId, "all");
    this.lastCodes.delete(itemId);
    for (const [ticketId, ticket] of [...this.tickets]) if (ticket.itemId === itemId) this.tickets.delete(ticketId);
    this.endNoticesOf(itemId, "all");
  }

  listUses(query: { itemId?: string | undefined; limit?: number | undefined }): VaultUse[] {
    return this.options.store.listUses({ ...(query.itemId !== undefined ? { itemId: query.itemId } : {}), limit: query.limit ?? 50 });
  }

  /** Takes back "until this Pickle ends" for one Pickle: for one secret, or (no `secret`) for both the password and the code. */
  revokeGrant(itemId: string, sessionId: string, secret?: VaultSecret): void {
    let removed = false;
    for (const each of secret ? [secret] : (["primary", "otp"] as const)) removed = this.grants.delete(grantKey(itemId, sessionId, each)) || removed;
    if (!removed) throw new VaultError("vaultNotFound", "There is no such grant.");
    this.publish();
  }

  /** The user's answer on a waiting notice: cancel it, or use now (the same look as when its time comes). */
  resolveNotice(noticeId: string, action: "cancel" | "useNow"): void {
    const pending = this.notices.get(noticeId);
    if (!pending) throw new VaultError("vaultNotFound", "That notice is no longer waiting.");
    if (action === "cancel") this.endNotice(pending, { kind: "cancelled" });
    else this.fireNotice(pending);
  }

  /** The session is gone for good: what it was granted, asked, and waiting for goes with it. */
  sessionRemoved(sessionId: string): void {
    let changed = false;
    for (const [key, grant] of [...this.grants]) {
      if (grant.sessionId !== sessionId) continue;
      this.grants.delete(key);
      changed = true;
    }
    for (const [ticketId, ticket] of [...this.tickets]) if (ticket.who.sessionId === sessionId) this.tickets.delete(ticketId);
    for (const pending of [...this.notices.values()]) {
      if (pending.who.sessionId !== sessionId) continue;
      this.endNotice(pending, { kind: "refused", code: "vaultChanged" }, false);
      changed = true;
    }
    for (const execution of this.executions) if (execution.sessionId === sessionId) this.stopExecution(execution, "sessionRemoved");
    if (changed) this.publish();
  }

  /**
   * The user stopped the turn of tool call `callId` (5.7). Its ticket goes, its waiting notice ends, and a use that is only waiting for
   * the value, or for a tab, is not carried on when it comes. A request that was already sent, or a field already filled, is not undone.
   * An unknown call is not an error.
   */
  cancel(sessionId: string, callId: string): void {
    for (const [ticketId, ticket] of [...this.tickets]) {
      if (ticket.who.sessionId !== sessionId || ticket.callId !== callId) continue;
      this.tickets.delete(ticketId);
      this.recordTicket(ticket, "cancelled", "turnStopped");
    }
    for (const pending of [...this.notices.values()]) {
      if (pending.who.sessionId === sessionId && pending.callId === callId) this.endNotice(pending, { kind: "cancelled", detail: "turnStopped" });
    }
    for (const execution of this.executions) if (execution.sessionId === sessionId && execution.callId === callId) this.stopExecution(execution, "turnStopped");
  }

  /**
   * The daemon link that carried requests closed (a crash, a restart, an idle sleep): nobody is left to receive the answer. Notices and
   * uses waiting for a value that came in on it end. An approval ticket stays: nothing comes of it without a new answer, and the same
   * dialog can answer it once the link is back.
   */
  linkClosed(linkId: string): void {
    for (const pending of [...this.notices.values()]) if (pending.linkId === linkId) this.endNotice(pending, { kind: "cancelled", detail: "linkClosed" });
    for (const execution of this.executions) if (execution.linkId === linkId) this.stopExecution(execution, "linkClosed");
  }

  /** Drops the tickets that ran out (past their limit and the grace), recording each as a timeout. */
  sweepExpired(): void {
    const now = this.now();
    for (const [ticketId, ticket] of [...this.tickets]) {
      if (ticket.expiresAt === undefined || now < ticket.expiresAt + VAULT_TICKET_SWEEP_GRACE_MS) continue;
      this.tickets.delete(ticketId);
      this.recordTicket(ticket, "timeout", "expired");
    }
  }

  // MARK: Agent requests (the daemon's link)

  list(sessionId: string): VaultListedItem[] {
    const kind = requesterKindOf(sessionId);
    return this.options.store.list().filter((item) => itemUsableBy(item, kind)).map((item): VaultListedItem => ({
      name: item.name,
      kind: item.kind,
      hosts: item.target.hosts,
      approval: item.approval,
      ...(item.kind === "login" ? { username: item.target.username, hasOtp: item.otp !== undefined, ...(item.otp ? { otpApproval: item.otp.approval } : {}) } : {}),
      ...(item.note !== undefined ? { note: item.note } : {}),
    }));
  }

  /** 5.1 and 10.4: the rules, then direct use, a waiting notice, or an approval ticket. */
  async begin(sessionId: string, requester: { label?: string | undefined; externalTurn: boolean; hasUI: boolean; task?: string | undefined }, action: VaultAction, linkId?: string): Promise<VaultOutcome> {
    const kind = requesterKindOf(sessionId);
    // A Task belongs to the main agent (15): its name is kept for the user to read, and no rule looks at it.
    const who: VaultRequester = { kind, sessionId, ...(requester.label ? { label: requester.label } : {}), ...(kind === "main" && requester.task ? { task: requester.task } : {}) };
    const item = this.options.store.getByName(action.item);
    // A name that no item has leaves no record: there is nothing to attach it to.
    if (!item) throw this.requestError("vaultItemUnavailable");
    switch (action.route) {
      case "http": return this.beginHttp(item, who, requester, action, linkId);
      case "browser": return this.beginBrowser(item, who, requester, action, linkId);
      case "otpEnroll": return this.beginEnroll(item, who, requester, action, linkId);
      case "command": return this.beginCommand(item, who, requester, action, linkId);
    }
  }

  /** 14: a token tied to no destination, for a command's environment. The same application as a request: direct, a notice, or a ticket. */
  private beginCommand(item: VaultItem, who: VaultRequester, requester: { externalTurn: boolean; hasUI: boolean }, action: VaultCommandAction, linkId?: string): Promise<VaultOutcome> | VaultOutcome {
    const target = describeVaultCommand(action.env, action.command);
    const verdict = checkVaultCommandUse(item, who.kind);
    if (!verdict.ok) throw this.refuse(item, who, target, basisOf(item), verdict.code, undefined, COMMAND_VIA);
    return this.dispatch({ item, who, use: { route: "command", env: action.env }, target, externalTurn: requester.externalTurn, callId: action.callId, linkId }, requester.hasUI);
  }

  private async beginHttp(item: VaultItem, who: VaultRequester, requester: { externalTurn: boolean; hasUI: boolean }, action: VaultHttpAction, linkId?: string): Promise<VaultOutcome> {
    const target = describeVaultTarget(action.method, action.url);
    const verdict = checkVaultUse(item, who.kind, action.method, action.url);
    if (!verdict.ok) throw this.refuse(item, who, target, basisOf(item), verdict.code);
    const problem = vaultRequestShapeProblem(verdict.method, action.headers, action.body);
    if (problem) throw this.refuse(item, who, target, basisOf(item), "vaultInvalid", problem);
    const use: UseKind = { route: "http", method: verdict.method, url: verdict.url.href, headers: action.headers, body: action.body };
    return this.dispatch({ item, who, use, target, externalTurn: requester.externalTurn, callId: action.callId, linkId }, requester.hasUI);
  }

  /**
   * 10.4: the login's tab is read first (an await), so the item is read again afterwards and every check made again against what it is
   * then. A turn that is stopped meanwhile leaves nothing behind.
   */
  private async beginBrowser(first: VaultItem, who: VaultRequester, requester: { externalTurn: boolean; hasUI: boolean }, action: Extract<VaultAction, { route: "browser" }>, linkId?: string): Promise<VaultOutcome> {
    const early = `tab ${action.pageId}`;
    const via: UseVia = { route: "browser", secrets: vaultPromptSecrets(vaultSecretsOfFill(action.fields)) };
    const entry = (item: VaultItem | undefined): VaultAgentErrorCode | undefined => {
      if (!itemUsableBy(item, who.kind) || item.kind !== "login") return "vaultItemUnavailable";
      if (action.fields.otp !== undefined && !item.otp) return "vaultOtpMissing";
      if (vaultFillShapeProblem(action.fields) !== undefined) return "vaultInvalid";
      if (action.fields.username !== undefined && item.target.username === "") return "vaultInvalid";
      return undefined;
    };
    const firstCode = entry(first);
    if (firstCode) throw this.refuse(first, who, early, basisOf(first), firstCode, firstCode === "vaultInvalid" ? vaultFillShapeProblem(action.fields) ?? "The login has no user name stored." : undefined, via);
    const url = await this.readTab(first, who, early, action.pageId, action.callId, linkId, via);
    const item = this.options.store.get(first.id);
    const code = entry(item);
    if (code || !item) throw this.refuse(item, who, early, basisOf(first), code ?? "vaultItemUnavailable", undefined, via);
    const tab = checkVaultLoginPage(item, url);
    if (!tab.ok) throw this.refuse(item, who, describeVaultPage(url) ?? early, basisOf(item), tab.code, undefined, via);
    const use: UseKind = { route: "browser", pageId: action.pageId, fields: action.fields, submit: action.submit, page: tab.page };
    return this.dispatch({ item, who, use, target: tab.page, externalTurn: requester.externalTurn, callId: action.callId, linkId }, requester.hasUI);
  }

  /** 10.5: the same reading of the tab, and then an answer that is always asked for. */
  private async beginEnroll(first: VaultItem, who: VaultRequester, requester: { externalTurn: boolean; hasUI: boolean }, action: Extract<VaultAction, { route: "otpEnroll" }>, linkId?: string): Promise<VaultOutcome> {
    const early = `tab ${action.pageId}`;
    const entry = (item: VaultItem | undefined): VaultAgentErrorCode | undefined => {
      if (!itemUsableBy(item, who.kind) || item.kind !== "login") return "vaultItemUnavailable";
      return item.otp ? "vaultOtpExists" : undefined;
    };
    const firstCode = entry(first);
    if (firstCode) throw this.refuse(first, who, early, basisOf(first), firstCode, undefined, ENROLL_VIA);
    const url = await this.readTab(first, who, early, action.pageId, action.callId, linkId, ENROLL_VIA);
    const item = this.options.store.get(first.id);
    const code = entry(item);
    if (code || !item) throw this.refuse(item, who, early, basisOf(first), code ?? "vaultItemUnavailable", undefined, ENROLL_VIA);
    const tab = checkVaultLoginPage(item, url);
    if (!tab.ok) throw this.refuse(item, who, describeVaultPage(url) ?? early, "asked", tab.code, undefined, ENROLL_VIA);
    const application = decideVaultEnrollApplication(item);
    const target = tab.page;
    if (applicationNeedsUser(application, { hasUI: requester.hasUI, desktopClients: this.desktopClients })) throw this.refuse(item, who, target, "asked", "vaultNeedsUser", undefined, ENROLL_VIA);
    const use: UseKind = { route: "otpEnroll", pageId: action.pageId, qr: action.qr, page: tab.page };
    return this.openTicket({ item, who, use, target, externalTurn: requester.externalTurn, callId: action.callId, linkId }, application.scopes, application.timeoutSeconds);
  }

  /**
   * The tab's address, read while the call is watched: a stop that comes meanwhile (the turn, the link, the session) ends the begin
   * before it opens a ticket nobody will answer.
   */
  private async readTab(item: VaultItem, who: VaultRequester, target: string, pageId: string, callId: string, linkId: string | undefined, via: UseVia): Promise<string> {
    const watch = this.watch(who.sessionId, callId, linkId);
    try {
      let url: string;
      try {
        url = await this.browser().pageUrl(pageId);
      } catch (error) {
        throw this.refuse(this.options.store.get(item.id), who, target, basisOf(item), "vaultBrowserUnavailable", error instanceof VaultBrowserError ? error.message : undefined, via);
      }
      if (watch.stop !== undefined) throw this.refuse(this.options.store.get(item.id), who, target, basisOf(item), "vaultChanged", undefined, via);
      return url;
    } finally {
      this.executions.delete(watch);
    }
  }

  private browser(): VaultBrowserPort {
    if (!this.options.browser) throw new VaultBrowserError("unavailable", "Picky's Chrome connection is not available.");
    return this.options.browser;
  }

  /** What follows the rules (5.1 steps 3 to 5): the application of the use, then direct use, a waiting notice, or a ticket. */
  private dispatch(call: Omit<UseCall, "basis">, hasUI: boolean): Promise<VaultOutcome> | VaultOutcome {
    const { item, who } = call;
    const secrets = secretsOfSpec(specOf(call.use));
    const application = decideVaultSecretsApplication({ item, kind: who.kind, externalTurn: call.externalTurn, grants: this.grantsOf(item.id, who.sessionId), secrets });
    if (applicationNeedsUser(application, { hasUI, desktopClients: this.desktopClients })) throw this.refuse(item, who, call.target, basisOf(item), "vaultNeedsUser", undefined, viaOf(call.use));
    switch (application.mode) {
      case "direct": return this.execute({ ...call, basis: application.basis });
      case "ask": return this.openTicket(call, application.scopes, application.timeoutSeconds);
      case "notify": return this.awaitNotice(call, application.seconds ?? item.notifySeconds);
    }
  }

  /** 5.2: the user's answer on a ticket. */
  async resolve(sessionId: string, ticketId: string, decision: VaultDecision, linkId?: string): Promise<VaultOutcome> {
    const ticket = this.tickets.get(ticketId);
    // Another session's ticket is not touched: asking about it must not use it up.
    if (!ticket || ticket.who.sessionId !== sessionId) throw this.requestError("vaultApprovalExpired");
    this.tickets.delete(ticketId);
    if (ticket.expiresAt !== undefined && this.now() >= ticket.expiresAt) return this.deny(ticket, "timeout");
    if (decision === "deny" || decision === "dismissed") return this.deny(ticket, "user");
    const via = viaOf(ticket.use);
    const item = this.options.store.get(ticket.itemId);
    if (!ticket.scopes.includes(decision)) throw this.refuse(item, ticket.who, ticket.target, "asked", "vaultInvalid", "That answer was not offered.", via);
    // The browser routes read the tab once more before anything is granted or done; the call is watched from here, before that await.
    const watch = this.watch(sessionId, ticket.callId, linkId);
    try {
      const url = ticket.use.route === "browser" || ticket.use.route === "otpEnroll" ? await this.readTicketTab(ticket, ticket.use.pageId, watch) : undefined;
      // From here on nothing is awaited until the grant is written: what was looked at is what is acted on.
      const latest = this.options.store.get(ticket.itemId);
      const secrets = secretsOfSpec(specOf(ticket.use));
      const still = checkVaultStillAllowed({ item: latest, kind: ticket.who.kind, spec: specOf(ticket.use), basis: "asked", externalTurn: ticket.externalTurn, grants: this.grantsOf(ticket.itemId, sessionId) });
      if (!still.ok || !latest || watch.stop === "sessionRemoved") throw this.refuse(latest, ticket.who, ticket.target, "asked", still.ok ? "vaultChanged" : still.code, undefined, via);
      if (url !== undefined) {
        const tab = checkVaultLoginPage(latest, url);
        if (!tab.ok) throw this.refuse(latest, ticket.who, ticket.target, "asked", tab.code, undefined, via);
      }
      if (decision === "session") this.addGrants(latest, ticket.who, secrets);
      else if (decision === "always") this.applyAlways(latest, secrets);
      return await this.execute({ item: latest, who: ticket.who, use: ticket.use, basis: "asked", target: ticket.target, externalTurn: ticket.externalTurn, callId: ticket.callId, linkId }, watch);
    } finally {
      this.executions.delete(watch);
    }
  }

  /** The tab's address for a ticket that was answered; a stop that came while it was read ends the use as cancelled. */
  private async readTicketTab(ticket: Ticket, pageId: string, watch: Execution): Promise<string> {
    let url: string;
    try {
      url = await this.browser().pageUrl(pageId);
    } catch (error) {
      throw this.refuse(this.options.store.get(ticket.itemId), ticket.who, ticket.target, "asked", "vaultBrowserUnavailable", error instanceof VaultBrowserError ? error.message : undefined, viaOf(ticket.use));
    }
    if (watch.stop === "turnStopped" || watch.stop === "linkClosed") {
      this.recordTicket(ticket, "cancelled", watch.stop);
      throw this.requestError("vaultChanged");
    }
    return url;
  }

  // MARK: Tickets and notices

  private openTicket(call: Omit<UseCall, "basis">, scopes: VaultScope[], timeoutSeconds: number | undefined): VaultOutcome {
    if (this.tickets.size >= VAULT_MAX_TICKETS) {
      const [oldestId, oldest] = this.tickets.entries().next().value as [string, Ticket];
      this.tickets.delete(oldestId);
      this.recordTicket(oldest, "timeout", "expired");
    }
    const ticket: Ticket = {
      id: this.idFactory("ticket"),
      itemId: call.item.id,
      who: call.who,
      use: call.use,
      target: call.target,
      scopes,
      callId: call.callId,
      externalTurn: call.externalTurn,
      ...(timeoutSeconds !== undefined ? { expiresAt: this.now() + timeoutSeconds * 1000 } : {}),
    };
    this.tickets.set(ticket.id, ticket);
    const { secrets } = viaOf(call.use);
    return {
      status: "needsApproval",
      ticketId: ticket.id,
      prompt: {
        itemName: call.item.name,
        requester: call.who,
        target: call.target,
        ...(call.use.route !== "http" ? { route: call.use.route } : {}),
        ...(secrets ? { secrets } : {}),
        scopes,
        ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
      },
    };
  }

  private deny(ticket: Ticket, reason: "user" | "timeout"): VaultOutcome {
    this.recordTicket(ticket, reason === "timeout" ? "timeout" : "denied");
    return { status: "denied", reason };
  }

  private async awaitNotice(call: Omit<UseCall, "basis">, seconds: number): Promise<VaultOutcome> {
    const startedAt = this.now();
    const { secrets } = viaOf(call.use);
    const end = await new Promise<NoticeEnd>((settle) => {
      const id = this.idFactory("notice");
      const firesAt = startedAt + seconds * 1000;
      const pending: PendingNotice = {
        notice: {
          id,
          itemId: call.item.id,
          itemName: call.item.name,
          requester: call.who,
          route: call.use.route,
          ...(secrets ? { secrets } : {}),
          target: call.target,
          startedAt: new Date(startedAt).toISOString(),
          firesAt: new Date(firesAt).toISOString(),
        },
        who: call.who,
        use: call.use,
        externalTurn: call.externalTurn,
        callId: call.callId,
        linkId: call.linkId,
        cancelTimer: this.schedule(() => this.fireNotice(pending), seconds * 1000),
        settle,
      };
      this.notices.set(id, pending);
      this.publish();
    });
    const useCall: UseCall = { ...call, basis: "notified" };
    switch (end.kind) {
      case "cancelled":
        this.record(useCall, "cancelled", end.detail);
        return { status: "denied", reason: "cancelled" };
      case "refused":
        throw this.refuse(this.options.store.get(call.item.id), call.who, call.target, "notified", end.code, undefined, viaOf(call.use));
      case "stopped":
        throw this.requestError("vaultUnavailable");
      case "fired":
        return this.execute(useCall);
    }
  }

  /** 5.3: the time came, or the user chose "use now". Looks at the item as it is now; a browser fill reads the tab again when it runs. */
  private fireNotice(pending: PendingNotice): void {
    if (!this.notices.has(pending.notice.id)) return;
    const verdict = checkVaultNoticeFire({
      item: this.options.store.get(pending.notice.itemId),
      kind: pending.who.kind,
      spec: specOf(pending.use),
      externalTurn: pending.externalTurn,
      grants: this.grantsOf(pending.notice.itemId, pending.who.sessionId),
      desktopClients: this.desktopClients,
    });
    this.endNotice(pending, verdict.ok ? { kind: "fired" } : { kind: "refused", code: verdict.code });
  }

  private endNotice(pending: PendingNotice, end: NoticeEnd, publish = true): void {
    if (!this.notices.delete(pending.notice.id)) return;
    pending.cancelTimer();
    if (publish) this.publish();
    pending.settle(end);
  }

  private endNoticesOf(itemId: string, which: "all" | "otp"): void {
    for (const pending of [...this.notices.values()]) {
      if (pending.notice.itemId !== itemId) continue;
      if (which === "otp" && !secretsOfSpec(specOf(pending.use)).includes("otp")) continue;
      this.endNotice(pending, { kind: "refused", code: "vaultChanged" }, false);
    }
  }

  // MARK: Execution (5.4, 10.4, 10.5)

  /** Marks a use as one that a stop can reach, from now until it is over. */
  private watch(sessionId: string, callId: string, linkId: string | undefined): Execution {
    const execution: Execution = { sessionId, callId, linkId };
    this.executions.add(execution);
    return execution;
  }

  private stopExecution(execution: Execution, reason: StopReason | "sessionRemoved"): void {
    execution.stop ??= reason;
    execution.wake?.();
  }

  private async execute(call: UseCall, watched?: Execution): Promise<VaultOutcome> {
    const execution = watched ?? this.watch(call.who.sessionId, call.callId, call.linkId);
    try {
      const { use } = call;
      if (use.route === "http") return await this.executeHttp({ ...call, use }, execution);
      if (use.route === "browser") return await this.executeBrowser({ ...call, use }, execution);
      if (use.route === "command") return await this.executeCommand({ ...call, use }, execution);
      return await this.executeEnroll({ ...call, use }, execution);
    } finally {
      if (!watched) this.executions.delete(execution);
    }
  }

  /** A use that was stopped before it put anything anywhere: recorded as cancelled, and nothing of it is carried on. */
  private stoppedError(call: UseCall, execution: Execution): VaultRequestError {
    if (execution.stop === "sessionRemoved") return this.refuse(this.options.store.get(call.item.id), call.who, call.target, call.basis, "vaultChanged", undefined, viaOf(call.use));
    this.record(call, "cancelled", execution.stop);
    return this.requestError("vaultChanged");
  }

  private async executeHttp(call: UseCall & { use: Extract<UseKind, { route: "http" }> }, execution: Execution): Promise<VaultOutcome> {
    const { use } = call;
    const { value } = await this.requestValue(call, "token");
    const item = this.options.store.get(call.item.id);
    // A turn that was stopped or a daemon that is gone has nobody to use the answer: nothing is sent.
    if (execution.stop === "turnStopped" || execution.stop === "linkClosed") throw this.stoppedError(call, execution);
    const still = checkVaultStillAllowed({ item, kind: call.who.kind, spec: specOf(use), basis: call.basis, externalTurn: call.externalTurn, grants: this.grantsOf(call.item.id, call.who.sessionId) });
    if (!still.ok || !item || execution.stop === "sessionRemoved" || item.kind !== "token") throw this.refuse(item, call.who, call.target, call.basis, "vaultChanged");
    // From here the request is on its way and is not taken back.
    this.executions.delete(execution);
    return await this.sendHttp(call, item, use, value);
  }

  /**
   * 14: the token is asked of the app, the item is looked at again, and the value is handed to the daemon that asked, which runs the
   * command with it. The Host runs nothing. The use is recorded as used here: what the command then does is not the Host's to see.
   */
  private async executeCommand(call: UseCall & { use: Extract<UseKind, { route: "command" }> }, execution: Execution): Promise<VaultOutcome> {
    const { value } = await this.requestValue(call, "token");
    const item = this.options.store.get(call.item.id);
    // A turn that was stopped or a daemon that is gone has nobody to run the command: the value goes nowhere.
    if (execution.stop === "turnStopped" || execution.stop === "linkClosed") throw this.stoppedError(call, execution);
    const still = checkVaultStillAllowed({ item, kind: call.who.kind, spec: specOf(call.use), basis: call.basis, externalTurn: call.externalTurn, grants: this.grantsOf(call.item.id, call.who.sessionId) });
    if (!still.ok || !item || execution.stop === "sessionRemoved") throw this.refuse(item, call.who, call.target, call.basis, "vaultChanged", undefined, COMMAND_VIA);
    this.finishUse({ ...call, item });
    return { status: "done", command: { env: call.use.env, value } };
  }

  private async sendHttp(call: UseCall, item: Extract<VaultItem, { kind: "token" }>, use: Extract<UseKind, { route: "http" }>, value: string): Promise<VaultOutcome> {
    let response;
    try {
      response = await sendVaultHttpRequest(
        { method: use.method, url: new URL(use.url), headers: use.headers, body: use.body, target: item.target, value },
        { fetch: this.options.fetch ?? fetch, ...this.options.http },
      );
    } catch (error) {
      const code = error instanceof VaultHttpError ? error.code : "vaultRequestFailed";
      const message = error instanceof VaultHttpError ? error.message : vaultErrorMessage("vaultRequestFailed");
      this.record({ ...call, item }, "failed", code === "vaultValueMissing" ? code : message);
      throw new VaultRequestError(code, message);
    }
    this.finishUse({ ...call, item });
    return { status: "done", response };
  }

  /**
   * 10.4 step 6. The password is asked for first, then the tab is read again and the item looked at again; from there the user name
   * and the password go in and are not taken back. The code is asked for last, once the other fields are in, so it is as fresh as it can
   * be, and the tab and the item are looked at once more before it goes in.
   */
  private async executeBrowser(call: UseCall & { use: Extract<UseKind, { route: "browser" }> }, execution: Execution): Promise<VaultOutcome> {
    const { use } = call;
    const { fields, submit, pageId } = use;
    const port = this.browser();
    const password = fields.password !== undefined ? (await this.requestValue(call, "password")).value : undefined;
    let item = await this.lookBeforeFilling(call, execution);
    const filled: Array<"username" | "password" | "otp"> = [];
    try {
      if (fields.username !== undefined) {
        await port.fill(pageId, fields.username, item.kind === "login" ? item.target.username : "");
        filled.push("username");
      }
      if (password !== undefined && fields.password !== undefined) {
        await port.fill(pageId, fields.password, password);
        filled.push("password");
      }
      if (fields.otp !== undefined) {
        const code = await this.nextOtpCode(call, execution);
        item = await this.lookBeforeFilling(call, execution);
        const uids = typeof fields.otp === "string" ? [fields.otp] : fields.otp;
        if (uids.length > 1 && uids.length !== code.length) throw new VaultBrowserError("failed", `The code has ${code.length} digits but ${uids.length} fields were given.`);
        if (uids.length === 1) await port.fill(pageId, uids[0]!, code);
        else for (const [index, uid] of uids.entries()) await port.fill(pageId, uid, code[index]!);
        filled.push("otp");
      }
      if (submit) {
        if ("click" in submit) await port.click(pageId, submit.click);
        else await port.pressEnter(pageId);
      }
    } catch (error) {
      throw this.failedFill(call, error);
    }
    let page: string | undefined;
    try {
      page = describeVaultPage(await port.pageUrl(pageId));
    } catch {
      page = undefined;
    }
    this.finishUse({ ...call, item });
    return { status: "done", fill: { filled, submitted: submit !== undefined, ...(page !== undefined ? { page } : {}) } };
  }

  /**
   * The look before a value goes into the tab (10.4 step 6): the tab's address is read again, then the item is read again and looked at
   * again, with the setting's rank compared to what the use went through, then the tab is checked against the item. A stop that came
   * meanwhile ends the use here. Returns the item as it is now.
   */
  private async lookBeforeFilling(call: UseCall & { use: Extract<UseKind, { route: "browser" | "otpEnroll" }> }, execution: Execution): Promise<VaultItem> {
    if (execution.stop === "turnStopped" || execution.stop === "linkClosed") throw this.stoppedError(call, execution);
    let url: string;
    try {
      url = await this.browser().pageUrl(call.use.pageId);
    } catch (error) {
      this.record(call, "failed", "vaultBrowserUnavailable");
      throw this.requestError("vaultBrowserUnavailable", error instanceof VaultBrowserError ? error.message : undefined);
    }
    if (execution.stop !== undefined) throw this.stoppedError(call, execution);
    const item = this.options.store.get(call.item.id);
    const still = checkVaultStillAllowed({ item, kind: call.who.kind, spec: specOf(call.use), basis: call.basis, externalTurn: call.externalTurn, grants: this.grantsOf(call.item.id, call.who.sessionId) });
    if (!still.ok || !item) throw this.refuse(item, call.who, call.target, call.basis, still.ok ? "vaultChanged" : still.code, undefined, viaOf(call.use));
    const tab = checkVaultLoginPage(item, url);
    if (!tab.ok) throw this.refuse(item, call.who, call.target, call.basis, tab.code, undefined, viaOf(call.use));
    return item;
  }

  /**
   * 10.1: the app gives the current code and how long it lives; the same code as the last one typed for this login is never typed
   * again (a site refuses a code it has seen), and a code about to end is not typed either. Either is waited out, then the app is asked
   * again, once. The wait ends at once when the use is stopped.
   */
  private async nextOtpCode(call: UseCall, execution: Execution): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      const { value, expiresInSeconds } = await this.requestValue(call, "otpCode");
      if (execution.stop !== undefined) throw this.stoppedError(call, execution);
      const lifetime = expiresInSeconds ?? OTP_DEFAULT_LIFETIME_SECONDS;
      const last = this.lastCodes.get(call.item.id);
      const reused = last !== undefined && last.code === value;
      const ending = lifetime < VAULT_OTP_MIN_REMAINING_SECONDS;
      if (!reused && (!ending || attempt > 0)) {
        this.lastCodes.set(call.item.id, { code: value, expiresAt: this.now() + lifetime * 1000 });
        return value;
      }
      if (attempt > 0) {
        this.record(call, "failed", "vaultFillFailed");
        throw this.requestError("vaultFillFailed", "The one-time code did not change after waiting, so the site would refuse it.");
      }
      const nextWindow = (reused && last ? last.expiresAt : this.now() + lifetime * 1000) + VAULT_OTP_WAIT_MARGIN_MS;
      await this.waitUntil(execution, Math.min(nextWindow, this.now() + VAULT_OTP_MAX_WAIT_MS));
      if (execution.stop !== undefined) throw this.stoppedError(call, execution);
    }
  }

  private waitUntil(execution: Execution, atMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const cancel = this.schedule(() => { execution.wake = undefined; resolve(); }, Math.max(0, atMs - this.now()));
      execution.wake = () => {
        cancel();
        execution.wake = undefined;
        resolve();
      };
    });
  }

  /** 10.5 step 4: the picture of the tab, the app reading the QR code from it, and the item taking the code's settings. The picture is always removed. */
  private async executeEnroll(call: UseCall & { use: Extract<UseKind, { route: "otpEnroll" }> }, execution: Execution): Promise<VaultOutcome> {
    const { use } = call;
    const { tmpDir } = this.options;
    if (!tmpDir) throw this.refuse(this.options.store.get(call.item.id), call.who, call.target, call.basis, "vaultBrowserUnavailable", undefined, ENROLL_VIA);
    await this.lookBeforeFilling(call, execution);
    const file = path.join(tmpDir, `enroll-${this.idFactory("value")}.png`);
    try {
      try {
        mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
        await this.browser().screenshot(use.pageId, use.qr, file);
        chmodSync(file, 0o600);
      } catch (error) {
        throw this.failedFill(call, error);
      }
      if (execution.stop !== undefined) throw this.stoppedError(call, execution);
      const answer = await this.requestEnroll(call, file);
      // The app has kept the key by now; the site's side may not be done. Nothing is attached to the item for a use that was stopped,
      // or an item that is off, gone, no longer for this requester, or that has a code of its own now: the app removes its key by itself.
      if (execution.stop !== undefined) throw this.stoppedError(call, execution);
      const latest = this.options.store.get(call.item.id);
      const look = lookAtVaultUse(latest, call.who.kind, specOf(use));
      if (!look.ok || !latest || latest.kind !== "login") throw this.refuse(latest, call.who, call.target, call.basis, look.ok ? "vaultChanged" : look.code, undefined, ENROLL_VIA);
      try {
        this.options.store.update({ ...latest, otp: VAULT_OTP_DEFAULTS, updatedAt: new Date(this.now()).toISOString() });
      } catch (error) {
        this.record(call, "failed", "vaultRequestFailed");
        throw this.requestError("vaultRequestFailed", `The one-time code could not be saved in Picky (${error instanceof Error ? error.message : String(error)}).`);
      }
      this.lastCodes.delete(latest.id);
      this.finishUse({ ...call, item: latest });
      return { status: "done", enroll: { ...(answer.issuer ? { issuer: answer.issuer } : {}), ...(answer.account ? { account: answer.account } : {}) } };
    } finally {
      rmSync(file, { force: true });
    }
  }

  /** A browser command that failed, as the error the agent sees (no page content, no value) and the record that says so. */
  private failedFill(call: UseCall, error: unknown): VaultRequestError {
    if (error instanceof VaultRequestError) return error;
    const unavailable = error instanceof VaultBrowserError && error.kind === "unavailable";
    const code: VaultAgentErrorCode = unavailable ? "vaultBrowserUnavailable" : "vaultFillFailed";
    this.record(call, "failed", code);
    const detail = error instanceof VaultBrowserError ? ` ${error.message}` : "";
    return this.requestError(code, `${vaultErrorMessage(code)}${detail}`.trim());
  }

  /** The use went through: its record, the item's last-use time, and the snapshot. */
  private finishUse(call: UseCall): void {
    this.record(call, "used");
    try {
      this.options.store.touchUsed(call.item.id, this.now());
    } catch (error) {
      this.options.log?.("vault last-use time not written", { error: error instanceof Error ? error.message : String(error) });
    }
    this.publish();
  }

  /** Asks the app for the value. It reaches this call only, and is not kept anywhere else. */
  private requestValue(call: UseCall, field: "token" | "password" | "otpCode"): Promise<{ value: string; expiresInSeconds?: number | undefined }> {
    const provider = this.providers.at(-1);
    if (!provider) {
      this.record(call, "failed", "vaultAppUnavailable");
      return Promise.reject(this.requestError("vaultAppUnavailable"));
    }
    const requestId = this.idFactory("value");
    return new Promise((resolve, reject) => {
      const fail = (error: VaultRequestError): void => {
        this.record(call, "failed", error.code);
        reject(error);
      };
      const pending: PendingValue = {
        provider,
        resolve,
        reject: fail,
        cancelTimer: this.schedule(() => {
          this.valueRequests.delete(requestId);
          fail(this.requestError("vaultAppUnavailable"));
        }, this.options.valueTimeoutMs ?? VAULT_VALUE_TIMEOUT_MS),
      };
      this.valueRequests.set(requestId, pending);
      try {
        provider.requestVaultValue(requestId, call.item.id, field);
      } catch {
        this.valueRequests.delete(requestId);
        pending.cancelTimer();
        fail(this.requestError("vaultAppUnavailable"));
      }
    });
  }

  private requestEnroll(call: UseCall, imagePath: string): Promise<{ issuer?: string | undefined; account?: string | undefined }> {
    const provider = this.providers.at(-1);
    if (!provider?.requestVaultOtpEnroll) {
      this.record(call, "failed", "vaultAppUnavailable");
      return Promise.reject(this.requestError("vaultAppUnavailable"));
    }
    const requestId = this.idFactory("value");
    return new Promise((resolve, reject) => {
      const fail = (error: VaultRequestError): void => {
        this.record(call, "failed", error.code);
        reject(error);
      };
      const pending: PendingEnroll = {
        provider,
        resolve,
        reject: fail,
        cancelTimer: this.schedule(() => {
          this.enrollRequests.delete(requestId);
          fail(this.requestError("vaultAppUnavailable"));
        }, this.options.valueTimeoutMs ?? VAULT_VALUE_TIMEOUT_MS),
      };
      this.enrollRequests.set(requestId, pending);
      try {
        provider.requestVaultOtpEnroll?.(requestId, call.item.id, imagePath);
      } catch {
        this.enrollRequests.delete(requestId);
        pending.cancelTimer();
        fail(this.requestError("vaultAppUnavailable"));
      }
    });
  }

  // MARK: Changes of an item (5.5) and grants

  /** What an item's change does to what waits on it (`vaultItemChangeEffects`). */
  private applyItemChange(before: VaultItem, after: VaultItem): void {
    const effects = vaultItemChangeEffects(before, after);
    if (effects.dropGrants === "all") this.dropGrantsOf(after.id, "all");
    else for (const secret of effects.dropGrants) this.dropGrantsOf(after.id, secret);
    if (effects.endNotices !== "none") this.endNoticesOf(after.id, effects.endNotices);
    if (effects.forgetCode) this.lastCodes.delete(after.id);
  }

  private dropGrantsOf(itemId: string, which: "all" | VaultSecret): void {
    for (const [key, grant] of [...this.grants]) if (grant.itemId === itemId && (which === "all" || grant.secret === which)) this.grants.delete(key);
  }

  private grantsOf(itemId: string, sessionId: string): ReadonlySet<VaultSecret> {
    return new Set((["primary", "otp"] as const).filter((secret) => this.grants.has(grantKey(itemId, sessionId, secret))));
  }

  /** "Until this Pickle ends": the answer covers each secret the use put in. A use with none has nothing to remember. */
  private addGrants(item: VaultItem, who: VaultRequester, secrets: readonly VaultSecret[]): void {
    if (secrets.length === 0) return;
    for (const secret of secrets) {
      this.grants.set(grantKey(item.id, who.sessionId, secret), {
        itemId: item.id,
        sessionId: who.sessionId,
        ...(who.label ? { sessionLabel: who.label } : {}),
        secret,
        createdAt: new Date(this.now()).toISOString(),
      });
    }
    this.publish();
  }

  /** "Always": the setting of each secret the use put in becomes direct (the password follows the item's, the code its own). */
  private applyAlways(item: VaultItem, secrets: readonly VaultSecret[]): void {
    if (secrets.length === 0) return;
    this.updateItem(item.id, { ...(secrets.includes("primary") ? { approval: "direct" as const } : {}), ...(secrets.includes("otp") ? { otp: { approval: "direct" as const } } : {}) });
  }

  // MARK: Records, errors, snapshots

  private requestError(code: VaultAgentErrorCode, message?: string): VaultRequestError {
    return new VaultRequestError(code, message ?? vaultErrorMessage(code));
  }

  /** Records a refusal (when the item exists) and returns the error to throw. */
  private refuse(item: VaultItem | undefined, who: VaultRequester, target: string, basis: VaultApprovalBasis, code: VaultAgentErrorCode, message?: string, via: UseVia = HTTP_VIA): VaultRequestError {
    if (item) this.writeUse({ itemId: item.id, itemName: item.name, who, via, target, basis, outcome: "refused", detail: code });
    return this.requestError(code, message);
  }

  private record(call: UseCall, outcome: VaultUseOutcome, detail?: string): void {
    this.writeUse({ itemId: call.item.id, itemName: call.item.name, who: call.who, via: viaOf(call.use), target: call.target, basis: call.basis, outcome, ...(detail !== undefined ? { detail } : {}) });
  }

  private recordTicket(ticket: Ticket, outcome: VaultUseOutcome, detail?: string): void {
    const item = this.options.store.get(ticket.itemId);
    this.writeUse({
      itemId: ticket.itemId,
      itemName: item?.name ?? "",
      who: ticket.who,
      via: viaOf(ticket.use),
      target: ticket.target,
      basis: "asked",
      outcome,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  /** A use record that cannot be written is logged and skipped: the request it describes has already been decided. */
  private writeUse(use: { itemId: string; itemName: string; who: VaultRequester; via: UseVia; target: string; basis: VaultApprovalBasis; outcome: VaultUseOutcome; detail?: string }): void {
    try {
      this.options.store.recordUse(
        { itemId: use.itemId, itemName: use.itemName, requester: use.who, route: use.via.route, ...(use.via.secrets ? { secrets: use.via.secrets } : {}), target: use.target, approval: use.basis, outcome: use.outcome, ...(use.detail !== undefined ? { detail: use.detail } : {}) },
        this.now(),
      );
    } catch (error) {
      this.options.log?.("vault use not recorded", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private publish(): void {
    if (this.stopped) return;
    this.revision += 1;
    const snapshot = this.snapshot();
    const { withoutValue, withoutOtp } = snapshot;
    this.toldPresence = JSON.stringify(withoutValue && { withoutValue, withoutOtp });
    for (const client of this.clients.keys()) client.sendVaultSnapshot(snapshot);
  }

  private scheduleSweep(): void {
    this.cancelSweep = this.schedule(() => {
      this.sweepExpired();
      if (!this.stopped) this.scheduleSweep();
    }, this.options.sweepIntervalMs ?? VAULT_SWEEP_INTERVAL_MS);
  }
}
