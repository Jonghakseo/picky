import {
  vaultSecretSettings,
  VAULT_LIMITS,
  VAULT_OTP_DEFAULTS,
  VAULT_MAIN_SESSION_ID,
  VAULT_METHODS,
  VaultLoginTargetSchema,
  VaultTargetSchema,
  vaultUrlHost,
  type VaultAgentErrorCode,
  type VaultApprovalBasis,
  type VaultItem,
  type VaultItemPatch,
  type VaultItemsPatch,
  type VaultLoginItem,
  type VaultMethod,
  type VaultRequesterKind,
  type VaultScope,
  type VaultSecret,
} from "../domain/vault.js";

/**
 * Every judgment the Vault makes, as pure functions of what is known at the moment (docs/vault-implementation.md 5). The service
 * (`vault-service.ts`) decides nothing itself: it calls these and then changes state, so the order and the effects are in one place
 * and the judgments are in another. A model of the state machine can take these functions as they are.
 */

export function requesterKindOf(sessionId: string): VaultRequesterKind {
  return sessionId === VAULT_MAIN_SESSION_ID ? "main" : "pickle";
}

/** What an agent is told when a rule stops it. Short and free of values; the tool adds what to do next. */
export function vaultErrorMessage(code: VaultAgentErrorCode): string {
  switch (code) {
    case "vaultItemUnavailable": return "That credential is not available to you.";
    case "vaultTargetNotAllowed": return "That credential cannot be used for that.";
    case "vaultNeedsUser": return "The user has to approve this and cannot be asked right now.";
    case "vaultApprovalExpired": return "That approval is no longer open.";
    case "vaultChanged": return "The credential's settings changed while the request waited.";
    case "vaultAppUnavailable": return "Picky on the Mac is not available to read the credential.";
    case "vaultValueMissing": return "The credential's value could not be read.";
    case "vaultRequestFailed": return "The request could not be completed.";
    case "vaultInvalid": return "The request is not valid.";
    case "vaultUnavailable": return "The Vault is not available.";
    case "vaultPageMismatch": return "This tab is not on a site the login belongs to.";
    case "vaultBrowserUnavailable": return "Picky's Chrome connection is not running, or that tab does not exist.";
    case "vaultFillFailed": return "The login could not be filled in on the page.";
    case "vaultOtpMissing": return "That login has no one-time code set up in Picky.";
    case "vaultOtpExists": return "That login already has a one-time code set up in Picky.";
    case "vaultOtpNoQr": return "No QR code could be read from the picture of the page.";
    case "vaultOtpUnsupported": return "That QR code is not a time-based code Picky can generate.";
  }
}

// MARK: 5.1 steps 1 and 2: may this requester use this item for this request

/** Step 1: the item exists, is on, and its `subject` allows the requester. The three cases are not told apart. */
export function itemUsableBy(item: VaultItem | undefined, kind: VaultRequesterKind): item is VaultItem {
  return item !== undefined && item.enabled && (item.subject === "both" || item.subject === kind);
}

export function normalizeVaultMethod(method: string): string {
  return method.trim().toUpperCase();
}

export function allowedMethods(item: VaultItem): readonly VaultMethod[] {
  return item.kind === "token" ? item.target.methods ?? VAULT_METHODS : [];
}

function isVaultMethod(method: string): method is VaultMethod {
  return (VAULT_METHODS as readonly string[]).includes(method);
}

/**
 * A prefix covers a path when the path is the prefix or continues it at a segment boundary (`/api/0` covers `/api/0/x` and not
 * `/api/0evil`); a prefix that ends with `/` covers everything below it. The URL was parsed first, so `..` segments are already gone.
 */
export function pathMatchesPrefix(pathname: string, prefix: string): boolean {
  if (!pathname.startsWith(prefix)) return false;
  return prefix.endsWith("/") || pathname.length === prefix.length || pathname[prefix.length] === "/";
}

export type VaultTargetVerdict = { ok: true; method: VaultMethod; url: URL } | { ok: false };

/** A token the user tied to no destination (14): it may go to any host in a request, and into a command's environment. */
export function vaultTokenIsUnbound(item: VaultItem): boolean {
  return item.kind === "token" && item.target.hosts.length === 0;
}

/**
 * 14: a command may get an item's value only when the item is a token tied to no destination. A token with hosts is for requests to
 * those hosts; handing it to a command would let it go anywhere.
 */
export function checkVaultCommandUse(item: VaultItem | undefined, kind: VaultRequesterKind): { ok: true } | { ok: false; code: "vaultItemUnavailable" | "vaultTargetNotAllowed" } {
  if (!itemUsableBy(item, kind) || item.kind !== "token") return { ok: false, code: "vaultItemUnavailable" };
  return vaultTokenIsUnbound(item) ? { ok: true } : { ok: false, code: "vaultTargetNotAllowed" };
}

/** `ELEVENLABS_API_KEY=… python3 tts.py`: the variable with its value left out, then the command as written. Cut with an ellipsis past 300 characters. */
export function describeVaultCommand(env: string, command: string): string {
  const text = `${env}=… ${command.replace(/\s+/gu, " ").trim()}`;
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

/**
 * Step 2: the URL is `https`, has no user info, uses port 443, names one of the item's hosts exactly (after punycode and case
 * folding), and the method and path are allowed. A token with no hosts is not tied to a destination (14): any host passes, and the
 * method and path limits still count. The returned URL is the one to send, not the text the agent wrote.
 */
export function checkVaultTarget(item: VaultItem, rawMethod: string, rawUrl: string): VaultTargetVerdict {
  // A login is used through the browser only: its target has no header to put a value in.
  if (item.kind !== "token") return { ok: false };
  const method = normalizeVaultMethod(rawMethod);
  if (!isVaultMethod(method) || !allowedMethods(item).includes(method)) return { ok: false };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false };
  }
  // The WHATWG parser drops the default port, so a non-empty one is anything but 443.
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return { ok: false };
  if (!vaultTokenIsUnbound(item) && !item.target.hosts.includes(vaultUrlHost(url))) return { ok: false };
  const prefixes = item.target.pathPrefixes;
  if (prefixes) {
    // A server may decode an encoded slash after the check and land outside the allowed path.
    if (/%2f|%5c/iu.test(url.pathname)) return { ok: false };
    if (!prefixes.some((prefix) => pathMatchesPrefix(url.pathname, prefix))) return { ok: false };
  }
  url.hash = "";
  return { ok: true, method, url };
}

export type VaultUseVerdict =
  | { ok: true; method: VaultMethod; url: URL }
  | { ok: false; code: "vaultItemUnavailable" | "vaultTargetNotAllowed" };

/** Steps 1 and 2 together, in that order. Each later look at the item (5.2 step 5, 5.3, 5.4 step 2) is this call again. */
export function checkVaultUse(item: VaultItem | undefined, kind: VaultRequesterKind, method: string, rawUrl: string): VaultUseVerdict {
  if (!itemUsableBy(item, kind) || item.kind !== "token") return { ok: false, code: "vaultItemUnavailable" };
  const target = checkVaultTarget(item, method, rawUrl);
  return target.ok ? target : { ok: false, code: "vaultTargetNotAllowed" };
}

/** What the agent sent besides the target: headers and body that could not be sent as written. Returns what is wrong, or nothing. */
export function vaultRequestShapeProblem(method: string, headers: Record<string, string> | undefined, body: string | undefined): string | undefined {
  const entries = Object.entries(headers ?? {});
  if (entries.length > VAULT_LIMITS.requestHeadersMax) return `At most ${VAULT_LIMITS.requestHeadersMax} headers.`;
  for (const [name, value] of entries) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name)) return "A header name is not valid.";
    if (/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(value)) return "A header value holds a control character.";
  }
  if (body === undefined) return undefined;
  if (method === "GET" || method === "HEAD") return "A GET or HEAD request cannot have a body.";
  if (Buffer.byteLength(body, "utf8") > VAULT_LIMITS.requestBodyBytes) return "The body is over 1 MB.";
  return undefined;
}

/**
 * `GET api.example.com/v1/issues?state=open`: method, host, path, and the query as the agent wrote it, so the user sees a
 * `?_method=DELETE` too. The query holds only what the agent asked for, never the credential (that goes in a header). Cut with an
 * ellipsis past 300 characters. Used in prompts, notices, and use records.
 */
export function describeVaultTarget(method: string, rawUrl: string): string {
  const verb = normalizeVaultMethod(method).slice(0, 16);
  try {
    const url = new URL(rawUrl);
    const text = `${verb} ${vaultUrlHost(url)}${url.pathname}${url.search}`;
    return text.length > 300 ? `${text.slice(0, 299)}…` : text;
  } catch {
    return `${verb} (not a web address)`;
  }
}

// MARK: 5.1 step 3: how the use is applied

/** What the user may choose to remember. A text that came in from outside gets "once" only, so it cannot widen what a later turn may do. */
export function approvalScopes(kind: VaultRequesterKind, externalTurn: boolean): VaultScope[] {
  if (externalTurn) return ["once"];
  return kind === "pickle" ? ["once", "session", "always"] : ["once", "always"];
}

export type VaultApplication =
  | { mode: "direct"; basis: Extract<VaultApprovalBasis, "direct" | "grant"> }
  | { mode: "notify"; seconds?: number }
  | { mode: "ask"; scopes: VaultScope[]; timeoutSeconds?: number };

/** What a use puts into the page or the request, and what the session already holds a grant for. A request puts in `primary` only. */
export interface VaultSecretsInput {
  item: VaultItem;
  kind: VaultRequesterKind;
  externalTurn: boolean;
  grants: ReadonlySet<VaultSecret>;
  secrets: readonly VaultSecret[];
}

/** One secret on its own: the setting that governs it (the item's for a token or a password, the `otp` block's for the code). */
function applicationForSecret(item: VaultItem, secret: VaultSecret, kind: VaultRequesterKind, externalTurn: boolean, hasGrant: boolean): VaultApplication {
  const settings = vaultSecretSettings(item, secret);
  const ask = (): VaultApplication => ({
    mode: "ask",
    scopes: approvalScopes(kind, externalTurn),
    ...(settings?.askTimeoutSeconds !== undefined ? { timeoutSeconds: settings.askTimeoutSeconds } : {}),
  });
  // A secret the item does not have is not something to wave through: the caller refuses it, and asking is the safe reading.
  if (externalTurn || !settings) return ask();
  switch (settings.approval) {
    case "direct": return { mode: "direct", basis: "direct" };
    case "notify": return { mode: "notify", seconds: settings.notifySeconds };
    case "ask": return hasGrant ? { mode: "direct", basis: "grant" } : ask();
  }
}

/**
 * 10.4 step 4: a use that puts in several secrets is applied at the strictest of their settings. Asking beats a countdown beats
 * going direct. When it asks, the time limit is the shortest of the asking secrets'; when it counts down, the countdown is the longest
 * of the counting secrets'. A use that puts in no secret (a user name only) goes direct, except in a turn that began outside.
 */
export function decideVaultSecretsApplication(input: VaultSecretsInput): VaultApplication {
  const { item, kind, externalTurn, grants, secrets } = input;
  if (secrets.length === 0) return externalTurn ? applicationForSecret(item, "primary", kind, true, false) : { mode: "direct", basis: "direct" };
  const applications = secrets.map((secret) => applicationForSecret(item, secret, kind, externalTurn, grants.has(secret)));
  const asking = applications.filter((application): application is Extract<VaultApplication, { mode: "ask" }> => application.mode === "ask");
  if (asking.length > 0) {
    const limits = asking.flatMap((application) => (application.timeoutSeconds !== undefined ? [application.timeoutSeconds] : []));
    return { mode: "ask", scopes: asking[0]!.scopes, ...(limits.length > 0 ? { timeoutSeconds: Math.min(...limits) } : {}) };
  }
  const counting = applications.filter((application): application is Extract<VaultApplication, { mode: "notify" }> => application.mode === "notify");
  if (counting.length > 0) return { mode: "notify", seconds: Math.max(...counting.map((application) => application.seconds ?? item.notifySeconds)) };
  return { mode: "direct", basis: applications.some((application) => application.mode === "direct" && application.basis === "grant") ? "grant" : "direct" };
}

const grantsFor = (hasGrant: boolean): ReadonlySet<VaultSecret> => new Set<VaultSecret>(hasGrant ? ["primary"] : []);

/** A request with a token: the one secret is the item's own. */
export function decideVaultApplication(input: { item: VaultItem; kind: VaultRequesterKind; externalTurn: boolean; hasGrant: boolean }): VaultApplication {
  const application = decideVaultSecretsApplication({ ...input, grants: grantsFor(input.hasGrant), secrets: ["primary"] });
  return application.mode === "notify" ? { mode: "notify" } : application;
}

/** Whether an application can run: `ask` and `notify` need a dialog surface, and `notify` also a desktop that can show the notice. */
export function applicationNeedsUser(application: VaultApplication, surface: { hasUI: boolean; desktopClients: number }): boolean {
  if (application.mode === "direct") return false;
  if (!surface.hasUI) return true;
  return application.mode === "notify" && surface.desktopClients === 0;
}

// MARK: 5.3, 5.4: a use goes on only while the setting does not ask for more than it went through

/**
 * How much the user has to have said before a use goes ahead: 0 nothing (use at once), 1 a countdown they may cancel, 2 an answer.
 * A request went through some rank (`vaultBasisRank`), and the setting asks for some rank now (`currentVaultSecretsRank`).
 */
export type VaultRank = 0 | 1 | 2;

/** The rank a request went through: `asked` (the user answered) is 2, `notified` (the countdown ran) is 1, `direct` and `grant` are 0. */
export function vaultBasisRank(basis: VaultApprovalBasis): VaultRank {
  switch (basis) {
    case "asked": return 2;
    case "notified": return 1;
    case "direct":
    case "grant": return 0;
  }
}

const rankOf = (application: VaultApplication): VaultRank => (application.mode === "direct" ? 0 : application.mode === "notify" ? 1 : 2);

/** The rank the settings ask for now: what `decideVaultSecretsApplication` would do with this use if it came in at this moment. */
export function currentVaultSecretsRank(input: VaultSecretsInput): VaultRank {
  return rankOf(decideVaultSecretsApplication(input));
}

/** What a use is, as far as a later look at the item needs it: a request's target, the secrets a fill puts in, or an enrollment. */
export type VaultUseSpec =
  | { route: "http"; method: string; url: string }
  | { route: "browser"; secrets: readonly VaultSecret[] }
  | { route: "otpEnroll" }
  | { route: "command" };

export const secretsOfSpec = (spec: VaultUseSpec): readonly VaultSecret[] => (spec.route === "http" || spec.route === "command" ? ["primary"] : spec.route === "browser" ? spec.secrets : []);

export type VaultLookVerdict =
  | { ok: true; /** Only for a request: the method and URL to send. */ http?: { method: VaultMethod; url: URL } }
  | { ok: false; code: VaultAgentErrorCode };

/**
 * The item checks every later look makes (5.2 step 5, 5.3, 5.4 step 2): the item is usable by the requester and still fits the use. A
 * request still has an allowed target; a fill needs a login (and its one-time code when it puts one in); an enrollment needs a login
 * without one; a command needs a token still tied to no destination. Anything that changed is `vaultChanged`, except a one-time code that appeared meanwhile (`vaultOtpExists`).
 */
export function lookAtVaultUse(item: VaultItem | undefined, kind: VaultRequesterKind, spec: VaultUseSpec): VaultLookVerdict {
  if (!itemUsableBy(item, kind)) return { ok: false, code: "vaultChanged" };
  switch (spec.route) {
    case "http": {
      const target = checkVaultTarget(item, spec.method, spec.url);
      return target.ok ? { ok: true, http: { method: target.method, url: target.url } } : { ok: false, code: "vaultChanged" };
    }
    case "browser":
      if (item.kind !== "login" || (spec.secrets.includes("otp") && !item.otp)) return { ok: false, code: "vaultChanged" };
      return { ok: true };
    case "otpEnroll":
      if (item.kind !== "login") return { ok: false, code: "vaultChanged" };
      return item.otp ? { ok: false, code: "vaultOtpExists" } : { ok: true };
    case "command":
      // The user tied the token to a destination meanwhile: it is no longer a command's to have.
      return vaultTokenIsUnbound(item) ? { ok: true } : { ok: false, code: "vaultChanged" };
  }
}

export type VaultFireVerdict =
  | { ok: true; method: VaultMethod; url: URL }
  | { ok: false; code: VaultAgentErrorCode };

/** What a look at an item that is already known needs: who asks, the use, whether the turn began outside, and the session's grants now. */
interface VaultLookInput {
  item: VaultItem | undefined;
  kind: VaultRequesterKind;
  spec: VaultUseSpec;
  externalTurn: boolean;
  grants: ReadonlySet<VaultSecret>;
}

const currentRankOf = (input: VaultLookInput & { item: VaultItem }): VaultRank =>
  currentVaultSecretsRank({ item: input.item, kind: input.kind, externalTurn: input.externalTurn, grants: input.grants, secrets: secretsOfSpec(input.spec) });

/**
 * 5.3: a notice that fires (its time came, or the user chose "use now") looks at the item as it is then. The use is refused when the
 * item is gone, off, or no longer fit for this use, when the setting now asks for an answer (rank 2), or when no desktop is left
 * to show the notice.
 */
export function checkVaultNoticeFire(input: VaultLookInput & { desktopClients: number }): VaultLookVerdict {
  const look = lookAtVaultUse(input.item, input.kind, input.spec);
  if (!look.ok || !input.item) return look.ok ? { ok: false, code: "vaultChanged" } : look;
  if (currentRankOf({ ...input, item: input.item }) > 1) return { ok: false, code: "vaultChanged" };
  if (input.desktopClients === 0) return { ok: false, code: "vaultNeedsUser" };
  return look;
}

/**
 * The look at the item after the user answered (5.2 step 5) and after the value came back (5.4 step 2): the same item checks as at the
 * start, plus one rule for the setting: what it asks for now may not be more than the use went through. A use the user
 * answered passes it always.
 */
export function checkVaultStillAllowed(input: VaultLookInput & { basis: VaultApprovalBasis }): VaultLookVerdict {
  const look = lookAtVaultUse(input.item, input.kind, input.spec);
  if (!look.ok || !input.item) return look.ok ? { ok: false, code: "vaultChanged" } : look;
  if (currentRankOf({ ...input, item: input.item }) > vaultBasisRank(input.basis)) return { ok: false, code: "vaultChanged" };
  return look;
}

/** The request-only forms of the two looks above, for a request with a token and the grant of one session. */
interface VaultRequestLookInput {
  item: VaultItem | undefined;
  kind: VaultRequesterKind;
  method: string;
  url: string;
  externalTurn: boolean;
  hasGrant: boolean;
}

function requestVerdict(look: VaultLookVerdict): VaultFireVerdict {
  if (!look.ok) return look;
  return look.http ? { ok: true, ...look.http } : { ok: false, code: "vaultChanged" };
}

export function checkNoticeFire(input: VaultRequestLookInput & { desktopClients: number }): VaultFireVerdict {
  const { method, url, hasGrant, ...rest } = input;
  return requestVerdict(checkVaultNoticeFire({ ...rest, spec: { route: "http", method, url }, grants: grantsFor(hasGrant) }));
}

export function checkStillAllowed(input: VaultRequestLookInput & { basis: VaultApprovalBasis }): VaultFireVerdict {
  const { method, url, hasGrant, ...rest } = input;
  return requestVerdict(checkVaultStillAllowed({ ...rest, spec: { route: "http", method, url }, grants: grantsFor(hasGrant) }));
}

// MARK: 10.4, 10.5: the browser

/**
 * 10.1: the tab is on the login's site: `https`, no user info, port 443, and a host that is one of the item's `hosts` or a subdomain of
 * one (a dot boundary: `evilgithub.com` is not under `github.com`). `page` is the tab's host and path without the query, which is what
 * prompts, notices, and use records show.
 */
export type VaultPageVerdict = { ok: true; page: string } | { ok: false; code: "vaultPageMismatch" };

export function checkVaultLoginPage(item: VaultItem, rawUrl: string): VaultPageVerdict {
  const mismatch: VaultPageVerdict = { ok: false, code: "vaultPageMismatch" };
  if (item.kind !== "login") return mismatch;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return mismatch;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return mismatch;
  const host = vaultUrlHost(url);
  if (!item.target.hosts.some((site) => host === site || host.endsWith(`.${site}`))) return mismatch;
  const page = `${host}${url.pathname}`;
  return { ok: true, page: page.length > 200 ? `${page.slice(0, 199)}…` : page };
}

/** The same tab address as `checkVaultLoginPage` shows it, for a tab after the fill (no check: it is only reported). */
export function describeVaultPage(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    const page = `${vaultUrlHost(url)}${url.pathname}`;
    return page.length > 200 ? `${page.slice(0, 199)}…` : page;
  } catch {
    return undefined;
  }
}

export interface VaultFillFields {
  username?: string | undefined;
  password?: string | undefined;
  otp?: string | readonly string[] | undefined;
}

/** The fields a fill puts in, in the order it puts them in. */
export function vaultFilledFields(fields: VaultFillFields): Array<"username" | "password" | "otp"> {
  return [...(fields.username !== undefined ? ["username" as const] : []), ...(fields.password !== undefined ? ["password" as const] : []), ...(fields.otp !== undefined ? ["otp" as const] : [])];
}

/** The secrets a fill puts in: the password is the item's own, the code is the `otp` block's. A user name is not a secret. */
export function vaultSecretsOfFill(fields: VaultFillFields): VaultSecret[] {
  return [...(fields.password !== undefined ? ["primary" as const] : []), ...(fields.otp !== undefined ? ["otp" as const] : [])];
}

/** The prompt's names for the secrets of a fill. */
export const vaultPromptSecrets = (secrets: readonly VaultSecret[]): Array<"password" | "otp"> => secrets.map((secret) => (secret === "otp" ? "otp" : "password"));

/** A fill that puts in nothing is not a request. */
export function vaultFillShapeProblem(fields: VaultFillFields): string | undefined {
  return vaultFilledFields(fields).length === 0 ? "Give at least one of username, password, or otp." : undefined;
}

/** Enrolling a one-time code through Picky is asked every time, whatever the item says (10.5 step 3): a new QR can stop the user's authenticator app. */
export function decideVaultEnrollApplication(item: VaultItem): Extract<VaultApplication, { mode: "ask" }> {
  return { mode: "ask", scopes: ["once"], ...(item.askTimeoutSeconds !== undefined ? { timeoutSeconds: item.askTimeoutSeconds } : {}) };
}

// MARK: 5.5: what a change of an item does to what waits on it

export interface VaultItemChangeEffects {
  /** Which grants of the item go: all of them, or the ones for these secrets. */
  dropGrants: "all" | readonly VaultSecret[];
  /** Which waiting notices of the item end: none, all of them, or the ones that put in a one-time code. */
  endNotices: "none" | "all" | "otp";
  /** The item's last used one-time code is forgotten (the seed is gone or new). */
  forgetCode: boolean;
}

/**
 * Where the item goes, who may use it, and whether it is on are what every grant stood on, so a change of them drops every grant. A change of
 * the item's own approval settings drops the grants for its token or password; a change of the `otp` block drops the grants for the code.
 * A ticket looks again when it is answered and a notice when it fires, so nothing else is touched here.
 */
export function vaultItemChangeEffects(before: VaultItem, after: VaultItem): VaultItemChangeEffects {
  const turnedOff = before.enabled && !after.enabled;
  const otpBefore = before.kind === "login" ? before.otp : undefined;
  const otpAfter = after.kind === "login" ? after.otp : undefined;
  const everything = turnedOff || JSON.stringify(before.target) !== JSON.stringify(after.target) || before.subject !== after.subject;
  const primary = before.approval !== after.approval || before.notifySeconds !== after.notifySeconds || before.askTimeoutSeconds !== after.askTimeoutSeconds;
  const otp = JSON.stringify(otpBefore) !== JSON.stringify(otpAfter);
  const removedOtp = otpBefore !== undefined && otpAfter === undefined;
  return {
    dropGrants: everything ? "all" : [...(primary ? ["primary" as const] : []), ...(otp ? ["otp" as const] : [])],
    endNotices: turnedOff ? "all" : removedOtp ? "otp" : "none",
    forgetCode: removedOtp || (otpBefore === undefined && otpAfter !== undefined),
  };
}

// MARK: 10.3: a change the user makes to an item

const isLoginTarget = (target: VaultItem["target"]): target is VaultLoginItem["target"] => "username" in target;

/** The one-time code settings after a patch: an object registers (from the defaults) or changes what is there, `null` removes. */
function patchedOtp(current: VaultLoginItem, otp: NonNullable<VaultItemPatch["otp"]> | null | undefined): VaultLoginItem["otp"] {
  if (otp === undefined) return current.otp;
  if (otp === null) return undefined;
  const base = current.otp ?? VAULT_OTP_DEFAULTS;
  const timeout = otp.askTimeoutSeconds === undefined ? base.askTimeoutSeconds : otp.askTimeoutSeconds ?? undefined;
  return { approval: otp.approval ?? base.approval, notifySeconds: otp.notifySeconds ?? base.notifySeconds, ...(timeout !== undefined ? { askTimeoutSeconds: timeout } : {}) };
}

/** What is wrong with a patch for this item, if anything: a target or a one-time code must fit the item's kind. */
function vaultPatchProblem(current: VaultItem, patch: VaultItemPatch): string | undefined {
  if (patch.target !== undefined && isLoginTarget(patch.target) !== (current.kind === "login")) return "That target does not fit the item's kind.";
  if (patch.otp !== undefined && current.kind !== "login") return "Only a login has a one-time code.";
  return undefined;
}

/** The fields every kind of item shares, after the patch. `askTimeoutSeconds: null` removes the limit. */
function patchedCommon(current: VaultItem, patch: VaultItemPatch, updatedAt: string) {
  const askTimeoutSeconds = patch.askTimeoutSeconds === null ? undefined : patch.askTimeoutSeconds ?? current.askTimeoutSeconds;
  // A text replaces the note; an empty one or `null` removes it (16).
  const note = patch.note === undefined ? current.note : patch.note || undefined;
  return {
    id: current.id,
    name: patch.name ?? current.name,
    enabled: patch.enabled ?? current.enabled,
    subject: patch.subject ?? current.subject,
    approval: patch.approval ?? current.approval,
    notifySeconds: patch.notifySeconds ?? current.notifySeconds,
    createdAt: current.createdAt,
    updatedAt,
    ...(current.lastUsedAt !== undefined ? { lastUsedAt: current.lastUsedAt } : {}),
    ...(askTimeoutSeconds !== undefined ? { askTimeoutSeconds } : {}),
    // Where the item was imported from is fixed when it is created; a patch cannot carry it.
    ...(current.source !== undefined ? { source: current.source } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}

/** Whether a patch of the fields many items may get at once (`VaultItemsPatch`) changed anything of the item. */
export function vaultItemSettingsDiffer(before: VaultItem, after: VaultItem): boolean {
  return before.enabled !== after.enabled || before.subject !== after.subject || before.approval !== after.approval
    || before.notifySeconds !== after.notifySeconds || before.askTimeoutSeconds !== after.askTimeoutSeconds || before.note !== after.note
    || !sameVaultHosts(before.target.hosts, after.target.hosts);
}

/**
 * The change one item gets from a change of many (`VaultItemsPatch`, 13): the shared settings as they are, and the host changes as
 * the item's whole new target, checked as that kind's target is. A login without a site, or with a bare label, is refused, and so is a
 * list longer than `VAULT_LIMITS.hostsMax`, and so is removing a token's last host (only `hosts: []` ties it to no destination). The rest of the target (a token's header, methods, paths; a login's user name) stays.
 */
export function vaultItemPatchForItem(current: VaultItem, patch: VaultItemsPatch): { ok: true; patch: VaultItemPatch } | { ok: false; message: string } {
  const { hosts, addHosts, removeHosts, ...settings } = patch;
  if (hosts === undefined && addHosts === undefined && removeHosts === undefined) return { ok: true, patch: settings };
  const removed = new Set(removeHosts);
  const next = [...new Set(hosts ?? [...current.target.hosts.filter((host) => !removed.has(host)), ...(addHosts ?? [])])];
  // Tying a token to no destination lets it go anywhere, so that is only done when asked for in so many words (`hosts: []`).
  if (hosts === undefined && current.kind === "token" && current.target.hosts.length > 0 && next.length === 0) {
    return { ok: false, message: `${current.name} would be tied to no destination: pass --any-host for that.` };
  }
  const checked = current.kind === "login"
    ? VaultLoginTargetSchema.safeParse({ ...current.target, hosts: next })
    : VaultTargetSchema.safeParse({ ...current.target, hosts: next });
  if (!checked.success) {
    if (current.kind === "login" && next.length === 0) return { ok: false, message: `${current.name} is a login and keeps at least one site.` };
    if (next.length > VAULT_LIMITS.hostsMax) return { ok: false, message: `${current.name} would have more than ${VAULT_LIMITS.hostsMax} hosts.` };
    return { ok: false, message: `${current.name}: ${checked.error.issues[0]?.message ?? "those hosts are not valid."}` };
  }
  // Keep the stored order so an unrelated setting change cannot revoke grants for the same destinations.
  if (sameVaultHosts(current.target.hosts, checked.data.hosts)) {
    return { ok: true, patch: settings };
  }
  return { ok: true, patch: { ...settings, target: checked.data } };
}

/** Both lists already contain unique, normalized hosts. */
function sameVaultHosts(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((host) => right.includes(host));
}

/** The item after the user's patch: what is given replaces what was there. */
export function applyVaultItemPatch(current: VaultItem, patch: VaultItemPatch, updatedAt: string): { ok: true; item: VaultItem } | { ok: false; message: string } {
  const problem = vaultPatchProblem(current, patch);
  if (problem) return { ok: false, message: problem };
  const common = patchedCommon(current, patch, updatedAt);
  if (current.kind === "token") return { ok: true, item: { ...common, kind: "token", target: patch.target !== undefined && !isLoginTarget(patch.target) ? patch.target : current.target } };
  const otp = patchedOtp(current, patch.otp);
  const target = patch.target !== undefined && isLoginTarget(patch.target) ? patch.target : current.target;
  return { ok: true, item: { ...common, kind: "login", target, ...(otp ? { otp } : {}) } };
}
