import {
  VAULT_LIMITS,
  VAULT_MAIN_SESSION_ID,
  VAULT_METHODS,
  vaultUrlHost,
  type VaultAgentErrorCode,
  type VaultApprovalBasis,
  type VaultItem,
  type VaultMethod,
  type VaultRequesterKind,
  type VaultScope,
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
    case "vaultTargetNotAllowed": return "That credential cannot be used for that request.";
    case "vaultNeedsUser": return "The user has to approve this and cannot be asked right now.";
    case "vaultApprovalExpired": return "That approval is no longer open.";
    case "vaultChanged": return "The credential's settings changed while the request waited.";
    case "vaultAppUnavailable": return "Picky on the Mac is not available to read the credential.";
    case "vaultValueMissing": return "The credential's value could not be read.";
    case "vaultRequestFailed": return "The request could not be completed.";
    case "vaultInvalid": return "The request is not valid.";
    case "vaultUnavailable": return "The Vault is not available.";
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
  return item.target.methods ?? VAULT_METHODS;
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

/**
 * Step 2: the URL is `https`, has no user info, uses port 443, names one of the item's hosts exactly (after punycode and case
 * folding), and the method and path are allowed. The returned URL is the one to send, not the text the agent wrote.
 */
export function checkVaultTarget(item: VaultItem, rawMethod: string, rawUrl: string): VaultTargetVerdict {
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
  if (!item.target.hosts.includes(vaultUrlHost(url))) return { ok: false };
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
  if (!itemUsableBy(item, kind)) return { ok: false, code: "vaultItemUnavailable" };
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

/** `GET api.example.com/v1/issues`: method, host, and path, never the query. Used in prompts, notices, and use records. */
export function describeVaultTarget(method: string, rawUrl: string): string {
  const verb = normalizeVaultMethod(method).slice(0, 16);
  try {
    const url = new URL(rawUrl);
    return `${verb} ${vaultUrlHost(url)}${url.pathname}`.slice(0, 300);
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
  | { mode: "notify" }
  | { mode: "ask"; scopes: VaultScope[]; timeoutSeconds?: number };

export function decideVaultApplication(input: { item: VaultItem; kind: VaultRequesterKind; externalTurn: boolean; hasGrant: boolean }): VaultApplication {
  const { item, kind, externalTurn, hasGrant } = input;
  const ask = (): VaultApplication => ({
    mode: "ask",
    scopes: approvalScopes(kind, externalTurn),
    ...(item.askTimeoutSeconds !== undefined ? { timeoutSeconds: item.askTimeoutSeconds } : {}),
  });
  if (externalTurn) return ask();
  switch (item.approval) {
    case "direct": return { mode: "direct", basis: "direct" };
    case "notify": return { mode: "notify" };
    case "ask": return hasGrant ? { mode: "direct", basis: "grant" } : ask();
  }
}

/** Whether an application can run: `ask` and `notify` need a dialog surface, and `notify` also a desktop that can show the notice. */
export function applicationNeedsUser(application: VaultApplication, surface: { hasUI: boolean; desktopClients: number }): boolean {
  if (application.mode === "direct") return false;
  if (!surface.hasUI) return true;
  return application.mode === "notify" && surface.desktopClients === 0;
}

// MARK: 5.3, 5.4: using without asking only while the setting still allows it

/** Whether the item's setting still lets a use that was not asked for go on. A use the user answered (`asked`) is not subject to it. */
export function permitsUnasked(item: VaultItem, basis: VaultApprovalBasis): boolean {
  switch (basis) {
    case "asked": return true;
    case "notified": return item.approval !== "ask";
    case "direct": return item.approval === "direct";
    case "grant": return item.approval === "ask";
  }
}

export type VaultFireVerdict =
  | { ok: true; method: VaultMethod; url: URL }
  | { ok: false; code: VaultAgentErrorCode };

/**
 * 5.3: a notice that fires (its time came, or the user chose "use now") looks at the item as it is then. The use is refused when the
 * item is gone, off, or no longer fit for this request, when the setting became `ask`, or when no desktop is left to show the notice.
 */
export function checkNoticeFire(input: { item: VaultItem | undefined; kind: VaultRequesterKind; method: string; url: string; desktopClients: number }): VaultFireVerdict {
  const { item } = input;
  if (!itemUsableBy(item, input.kind)) return { ok: false, code: "vaultChanged" };
  const target = checkVaultTarget(item, input.method, input.url);
  if (!target.ok || !permitsUnasked(item, "notified")) return { ok: false, code: "vaultChanged" };
  if (input.desktopClients === 0) return { ok: false, code: "vaultNeedsUser" };
  return target;
}

/**
 * The look at the item after the user answered (5.2 step 5) and after the value came back (5.4 step 2): the same item checks as at the
 * start, plus the setting that let a use go without asking, plus the grant a `grant` use stands on. Anything that changed is `vaultChanged`.
 */
export function checkStillAllowed(input: { item: VaultItem | undefined; kind: VaultRequesterKind; method: string; url: string; basis: VaultApprovalBasis; grantStillHeld: boolean }): VaultFireVerdict {
  const { item } = input;
  if (!itemUsableBy(item, input.kind)) return { ok: false, code: "vaultChanged" };
  const target = checkVaultTarget(item, input.method, input.url);
  if (!target.ok || !permitsUnasked(item, input.basis)) return { ok: false, code: "vaultChanged" };
  if (input.basis === "grant" && !input.grantStillHeld) return { ok: false, code: "vaultChanged" };
  return target;
}
