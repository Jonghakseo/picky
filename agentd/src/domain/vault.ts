import { z } from "zod";
import { isoTimestamp } from "../protocol-base.js";

/**
 * The Vault's items and the messages about them as every side reads them (docs/vault-implementation.md): the Host keeps the items,
 * rules, and use records (`host/vault-*`), the Mac app draws the Hub page and keeps the values in the Keychain, and agents' tools
 * reach the Host over their daemon's link (`vaultRequested`, `completeVaultRequest`). No value appears in any type here except the
 * one a `completeVaultValueRequest` frame carries, which lives in `host/vault-protocol.ts`.
 */

/** The main agent's session id; every other session is a Pickle. */
export const VAULT_MAIN_SESSION_ID = "picky";

export const VAULT_LIMITS = {
  nameMax: 80,
  hostsMax: 10,
  hostMax: 253,
  headerMax: 100,
  prefixMax: 100,
  pathPrefixesMax: 20,
  pathPrefixMax: 200,
  notifySeconds: { min: 1, max: 60, default: 5 },
  askTimeoutSeconds: { min: 10, max: 600 },
  requestBodyBytes: 1_000_000,
  requestHeadersMax: 50,
  urlMax: 4_000,
} as const;

export const VAULT_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
export const VaultMethodSchema = z.enum(VAULT_METHODS);
export type VaultMethod = z.infer<typeof VaultMethodSchema>;

export const VaultKindSchema = z.literal("token");
export const VaultSubjectSchema = z.enum(["main", "pickle", "both"]);
export type VaultSubject = z.infer<typeof VaultSubjectSchema>;
export const VaultApprovalSchema = z.enum(["ask", "notify", "direct"]);
export type VaultApproval = z.infer<typeof VaultApprovalSchema>;
export const VaultScopeSchema = z.enum(["once", "session", "always"]);
export type VaultScope = z.infer<typeof VaultScopeSchema>;

// MARK: Pure helpers

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The key an item name is unique under: case-insensitive, after Unicode normalization and trimming. */
export function vaultNameKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase();
}

/** The name as stored: trimmed and Unicode-normalized, with its case kept. */
export function normalizeVaultName(name: string): string {
  return name.normalize("NFC").trim();
}

/**
 * A host name as an item's `hosts` list and a request's URL compare it: lower case, punycode for non-ASCII labels, one trailing dot
 * removed. Anything that is not a bare name (a scheme, a path, a port, user info, a wildcard, white space, an IP literal in brackets)
 * is refused with `undefined`, so a pasted URL never silently becomes a different host.
 */
export function normalizeVaultHost(input: string): string | undefined {
  const trimmed = input.trim();
  if (trimmed === "" || /[\s/:@?#\\*[\]%]/u.test(trimmed)) return undefined;
  const withoutDot = trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
  // The WHATWG parser does the punycode (and, in a browser or Node alike, refuses what is not a host); this file is bundled for the phone too.
  let ascii: string;
  try {
    ascii = new URL(`https://${withoutDot.toLowerCase()}`).hostname;
  } catch {
    return undefined;
  }
  if (ascii === "" || ascii.length > VAULT_LIMITS.hostMax) return undefined;
  return ascii.split(".").every((label) => DNS_LABEL.test(label)) ? ascii : undefined;
}

/** The host of a parsed request URL in the same form as `normalizeVaultHost`. */
export function vaultUrlHost(url: URL): string {
  const host = url.hostname.toLowerCase();
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

// MARK: Item

const hostSchema = z.string().max(VAULT_LIMITS.hostMax * 2).transform((value, context) => {
  const host = normalizeVaultHost(value);
  if (host === undefined) {
    context.addIssue({ code: "custom", message: "Not a plain host name." });
    return z.NEVER;
  }
  return host;
});

const uniqueStrings = (values: readonly string[]): string[] => [...new Set(values)];

export const VaultTargetSchema = z.object({
  /** Lower-case host names, no wildcard. The request's host must equal one of them. */
  hosts: z.array(hostSchema).min(1).max(VAULT_LIMITS.hostsMax).transform(uniqueStrings),
  /** The request header the value goes into. */
  header: z.string().min(1).max(VAULT_LIMITS.headerMax).regex(HEADER_NAME).default("Authorization"),
  /** Put before the value in that header; may be empty. */
  prefix: z.string().max(VAULT_LIMITS.prefixMax).refine((value) => !CONTROL_CHARACTERS.test(value)).default("Bearer "),
  /** Absent: every method in `VAULT_METHODS`. */
  methods: z.array(VaultMethodSchema).min(1).transform((methods) => uniqueStrings(methods) as VaultMethod[]).optional(),
  /** Absent: every path. Each starts with `/` and holds no query or fragment. */
  pathPrefixes: z.array(
    z.string().min(1).max(VAULT_LIMITS.pathPrefixMax).regex(/^\/[^\s?#]*$/u),
  ).min(1).max(VAULT_LIMITS.pathPrefixesMax).transform(uniqueStrings).optional(),
});
export type VaultTarget = z.infer<typeof VaultTargetSchema>;

const nameSchema = z.string().transform(normalizeVaultName).pipe(
  z.string().min(1).max(VAULT_LIMITS.nameMax).refine((value) => !CONTROL_CHARACTERS.test(value), "Names hold no control characters."),
);
const notifySecondsSchema = z.number().int().min(VAULT_LIMITS.notifySeconds.min).max(VAULT_LIMITS.notifySeconds.max);
const askTimeoutSecondsSchema = z.number().int().min(VAULT_LIMITS.askTimeoutSeconds.min).max(VAULT_LIMITS.askTimeoutSeconds.max);

export const VaultItemSchema = z.object({
  id: z.string().min(1).max(64),
  name: nameSchema,
  kind: VaultKindSchema,
  target: VaultTargetSchema,
  enabled: z.boolean(),
  subject: VaultSubjectSchema,
  approval: VaultApprovalSchema,
  notifySeconds: notifySecondsSchema,
  askTimeoutSeconds: askTimeoutSecondsSchema.optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
  lastUsedAt: isoTimestamp.optional(),
});
export type VaultItem = z.infer<typeof VaultItemSchema>;

/** What the app sends to create an item: the id and name are its own, everything else has a default (`applyVaultDraftDefaults`). */
export const VaultItemDraftSchema = z.object({
  id: z.string().min(1).max(64),
  name: nameSchema,
  kind: VaultKindSchema,
  target: VaultTargetSchema,
  enabled: z.boolean().optional(),
  subject: VaultSubjectSchema.optional(),
  approval: VaultApprovalSchema.optional(),
  notifySeconds: notifySecondsSchema.optional(),
  askTimeoutSeconds: askTimeoutSecondsSchema.optional(),
});
export type VaultItemDraft = z.infer<typeof VaultItemDraftSchema>;

/** The fields of an item the user may change. `askTimeoutSeconds: null` removes the limit. */
export const VaultItemPatchSchema = z.object({
  name: nameSchema.optional(),
  target: VaultTargetSchema.optional(),
  enabled: z.boolean().optional(),
  subject: VaultSubjectSchema.optional(),
  approval: VaultApprovalSchema.optional(),
  notifySeconds: notifySecondsSchema.optional(),
  askTimeoutSeconds: askTimeoutSecondsSchema.nullable().optional(),
});
export type VaultItemPatch = z.infer<typeof VaultItemPatchSchema>;

/** A new item as the Host stores it: direct additions are on, usable by both, and ask first. */
export function applyVaultDraftDefaults(draft: VaultItemDraft, nowIso: string): VaultItem {
  return {
    id: draft.id,
    name: draft.name,
    kind: draft.kind,
    target: draft.target,
    enabled: draft.enabled ?? true,
    subject: draft.subject ?? "both",
    approval: draft.approval ?? "ask",
    notifySeconds: draft.notifySeconds ?? VAULT_LIMITS.notifySeconds.default,
    ...(draft.askTimeoutSeconds !== undefined ? { askTimeoutSeconds: draft.askTimeoutSeconds } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

// MARK: Who, grants, notices, uses

export const VaultRequesterKindSchema = z.enum(["main", "pickle"]);
export type VaultRequesterKind = z.infer<typeof VaultRequesterKindSchema>;

export const VaultRequesterSchema = z.object({
  kind: VaultRequesterKindSchema,
  sessionId: z.string().min(1),
  /** The session's name for people: the main agent's display name or the Pickle's title. */
  label: z.string().optional(),
});
export type VaultRequester = z.infer<typeof VaultRequesterSchema>;

export const VaultGrantSchema = z.object({
  itemId: z.string(),
  sessionId: z.string(),
  sessionLabel: z.string().optional(),
  createdAt: isoTimestamp,
});
export type VaultGrant = z.infer<typeof VaultGrantSchema>;

export const VaultNoticeSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  itemName: z.string(),
  requester: VaultRequesterSchema,
  /** `GET api.example.com/v1/issues`: method, host, and path. Never the query, which may carry a secret. */
  target: z.string(),
  startedAt: isoTimestamp,
  firesAt: isoTimestamp,
});
export type VaultNotice = z.infer<typeof VaultNoticeSchema>;

export const VaultApprovalBasisSchema = z.enum(["direct", "grant", "asked", "notified"]);
export type VaultApprovalBasis = z.infer<typeof VaultApprovalBasisSchema>;
export const VaultUseOutcomeSchema = z.enum(["used", "denied", "timeout", "cancelled", "refused", "failed"]);
export type VaultUseOutcome = z.infer<typeof VaultUseOutcomeSchema>;

export const VaultUseSchema = z.object({
  id: z.number().int().nonnegative(),
  itemId: z.string(),
  itemName: z.string(),
  requester: VaultRequesterSchema,
  route: z.literal("http"),
  target: z.string(),
  approval: VaultApprovalBasisSchema,
  outcome: VaultUseOutcomeSchema,
  /** `refused`: the error code. `failed`: a short reason with no value in it. */
  detail: z.string().optional(),
  at: isoTimestamp,
});
export type VaultUse = z.infer<typeof VaultUseSchema>;

// MARK: Agent requests (the daemon's link to the Host)

export const VaultAgentErrorCodeSchema = z.enum([
  "vaultItemUnavailable",
  "vaultTargetNotAllowed",
  "vaultNeedsUser",
  "vaultApprovalExpired",
  "vaultChanged",
  "vaultAppUnavailable",
  "vaultValueMissing",
  "vaultRequestFailed",
  "vaultInvalid",
  "vaultUnavailable",
]);
export type VaultAgentErrorCode = z.infer<typeof VaultAgentErrorCodeSchema>;

export const VaultHttpActionSchema = z.object({
  route: z.literal("http"),
  /** The item's name; the Host looks it up without regard to case. */
  item: z.string().min(1).max(200),
  method: z.string().min(1).max(16),
  url: z.string().min(1).max(VAULT_LIMITS.urlMax),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional(),
  /** The tool call this request belongs to, unique per call (the tool's `toolCallId`). `cancel` names it when the turn is stopped. */
  callId: z.string().min(1).max(128),
});
export type VaultHttpAction = z.infer<typeof VaultHttpActionSchema>;

export const VaultDecisionSchema = z.enum(["once", "session", "always", "deny", "dismissed"]);
export type VaultDecision = z.infer<typeof VaultDecisionSchema>;

export const VaultAgentOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list") }),
  z.object({
    op: z.literal("begin"),
    requester: z.object({
      label: z.string().optional(),
      /** The main agent's turn began from text that came in from outside (`picky submit`, a handoff, a result). */
      externalTurn: z.boolean(),
      /** The session has a dialog surface to ask on. */
      hasUI: z.boolean(),
    }),
    action: VaultHttpActionSchema,
  }),
  z.object({ op: z.literal("resolve"), ticketId: z.string().min(1), decision: VaultDecisionSchema }),
  // The user stopped the turn of the tool call `callId`: whatever that call still waits on ends, and nothing of it is sent. The answer is empty.
  z.object({ op: z.literal("cancel"), callId: z.string().min(1).max(128) }),
]);
export type VaultAgentOperation = z.infer<typeof VaultAgentOperationSchema>;

export const VaultHttpResponseSchema = z.object({
  status: z.number().int(),
  statusText: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
  truncated: z.boolean(),
});
export type VaultHttpResponse = z.infer<typeof VaultHttpResponseSchema>;

export const VaultApprovalPromptSchema = z.object({
  itemName: z.string(),
  requester: VaultRequesterSchema,
  target: z.string(),
  scopes: z.array(VaultScopeSchema).min(1),
  timeoutSeconds: z.number().int().positive().optional(),
});
export type VaultApprovalPrompt = z.infer<typeof VaultApprovalPromptSchema>;

export const VaultOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), response: VaultHttpResponseSchema }),
  z.object({ status: z.literal("needsApproval"), ticketId: z.string(), prompt: VaultApprovalPromptSchema }),
  z.object({ status: z.literal("denied"), reason: z.enum(["user", "timeout", "cancelled"]) }),
]);
export type VaultOutcome = z.infer<typeof VaultOutcomeSchema>;

export const VaultListedItemSchema = z.object({
  name: z.string(),
  kind: VaultKindSchema,
  hosts: z.array(z.string()),
  approval: VaultApprovalSchema,
});
export type VaultListedItem = z.infer<typeof VaultListedItemSchema>;

export const VaultAgentResultSchema = z.object({
  items: z.array(VaultListedItemSchema).optional(),
  outcome: VaultOutcomeSchema.optional(),
});
export type VaultAgentResult = z.infer<typeof VaultAgentResultSchema>;

/** The Host refused or failed an agent's request. `code` is one of `VaultAgentErrorCodeSchema`. */
export class VaultRequestError extends Error {
  constructor(readonly code: VaultAgentErrorCode, message: string) {
    super(message);
  }
}

/** What an agent's `begin` carries before the daemon adds the session's name and the turn's origin. */
export interface VaultBeginInput {
  hasUI: boolean;
  action: VaultHttpAction;
}

/** The Vault as an agent's tools see it. The daemon implements it over its link to the Host; tests fake it. */
export interface VaultAccess {
  /** The items this session may use: no value. */
  list(sessionId: string): Promise<VaultListedItem[]>;
  begin(sessionId: string, input: VaultBeginInput): Promise<VaultOutcome>;
  resolve(sessionId: string, ticketId: string, decision: VaultDecision): Promise<VaultOutcome>;
  /** The turn of tool call `callId` was stopped. Does not wait on, and does not undo, a request that was already sent. */
  cancel(sessionId: string, callId: string): Promise<void>;
}
