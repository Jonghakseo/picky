import { z } from "zod";
import { isoTimestamp } from "../protocol-base.js";

/**
 * The Vault's items and the messages about them as every side reads them (docs/vault-implementation.md): the Host keeps the items,
 * rules, and use records (`host/vault-*`), the Mac app draws the Hub page and keeps the values in the Keychain, and agents' tools
 * reach the Host over their daemon's link (`vaultRequested`, `completeVaultRequest`). A value appears in one type here: the `command`
 * of a done outcome, the token a command gets in its environment (14). The frames between the app, the CLI, and the Host that carry
 * one live in `host/vault-protocol.ts`.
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
  usernameMax: 200,
  /** The user's note on when to use an item, in code points. Agents read it (16), so it is short. */
  noteMax: 200,
  /** The name of the environment variable a command gets a token in. */
  envNameMax: 128,
  /** The command a token is used in, as the agent wrote it. */
  commandMax: 8_000,
  /** The longest value (a token or a password) one message may carry. */
  valueMax: 16_384,
  /** How many items one `createVaultItems` (an import) may carry, and one `removeVaultItems` or `updateVaultItems` may name. */
  itemsBatchMax: 500,
  /** The label of an item's import source (the Chrome profile's name). */
  sourceLabelMax: 80,
  /** A field of the page as the engine's snapshot names it (`1_4`). */
  uidMax: 128,
  /** Fields of a code typed one digit at a time. */
  otpFieldsMax: 12,
} as const;

export const VAULT_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
export const VaultMethodSchema = z.enum(VAULT_METHODS);
export type VaultMethod = z.infer<typeof VaultMethodSchema>;

export const VaultKindSchema = z.enum(["token", "login"]);
export const VaultSubjectSchema = z.enum(["main", "pickle", "both"]);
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
  /**
   * Lower-case host names, no wildcard. The request's host must equal one of them. Empty (or absent): the token is not tied to a
   * destination (14): a request may take it to any host, and a command may get it in its environment.
   */
  hosts: z.array(hostSchema).max(VAULT_LIMITS.hostsMax).transform(uniqueStrings).default([]),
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

/** A web login's target (docs/vault-implementation.md 10.3): the sites it belongs to (each also covers its subdomains) and the user name, which is not a secret. */
export const VaultLoginTargetSchema = z.object({
  // The page's host may be a subdomain of one of these (`google.com` covers `accounts.google.com`), so a bare label such as `com` is refused.
  hosts: z.array(hostSchema.refine((host) => host.includes("."), "A login's site needs a domain such as example.com.")).min(1).max(VAULT_LIMITS.hostsMax).transform(uniqueStrings),
  username: z.string().max(VAULT_LIMITS.usernameMax).refine((value) => !CONTROL_CHARACTERS.test(value), "A user name holds no control characters."),
});

const nameSchema = z.string().transform(normalizeVaultName).pipe(
  z.string().min(1).max(VAULT_LIMITS.nameMax).refine((value) => !CONTROL_CHARACTERS.test(value), "Names hold no control characters."),
);
/** A note may hold line breaks and tabs, and no other control character. */
const NOTE_CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f]/u;

/** The note's length as the limit counts it: code points, so the app (which counts Unicode scalars) and the Host agree. */
export function vaultNoteLength(note: string): number {
  return [...note].length;
}

/** The note as stored: Unicode-normalized, without the space around it. */
export function normalizeVaultNote(note: string): string {
  return note.normalize("NFC").trim();
}

/**
 * The note as a message carries it (16): when to use the item, in the user's words. Not a secret: agents read it. An empty one means
 * "no note".
 */
const noteInputSchema = z.string().max(VAULT_LIMITS.noteMax * 8).transform(normalizeVaultNote).pipe(
  z.string()
    .refine((value) => vaultNoteLength(value) <= VAULT_LIMITS.noteMax, `A note holds at most ${VAULT_LIMITS.noteMax} characters.`)
    .refine((value) => !NOTE_CONTROL_CHARACTERS.test(value), "A note holds no control characters."),
);
const notifySecondsSchema = z.number().int().min(VAULT_LIMITS.notifySeconds.min).max(VAULT_LIMITS.notifySeconds.max);
const askTimeoutSecondsSchema = z.number().int().min(VAULT_LIMITS.askTimeoutSeconds.min).max(VAULT_LIMITS.askTimeoutSeconds.max);

/** How a login's one-time code is approved. Its presence means the app holds the seed on this Mac. */
export const VaultOtpSettingsSchema = z.object({
  approval: VaultApprovalSchema,
  notifySeconds: notifySecondsSchema,
  askTimeoutSeconds: askTimeoutSecondsSchema.optional(),
});
export type VaultOtpSettings = z.infer<typeof VaultOtpSettingsSchema>;
export const VAULT_OTP_DEFAULTS: VaultOtpSettings = { approval: "notify", notifySeconds: VAULT_LIMITS.notifySeconds.default };

/** What a use puts into the page or the request: the item's own secret (a token, a password) or the one-time code. */
export const VaultSecretSchema = z.enum(["primary", "otp"]);
export type VaultSecret = z.infer<typeof VaultSecretSchema>;

/** Where an imported item came from (docs/vault-implementation.md 11.7). Set when the item is created and never changed; the Hub page groups by it. */
export const VaultSourceSchema = z.object({
  kind: z.enum(["chrome", "file"]),
  /** The Chrome profile's display name; absent for a file. */
  label: z.string().min(1).max(VAULT_LIMITS.sourceLabelMax).refine((value) => !CONTROL_CHARACTERS.test(value), "A source label holds no control characters.").optional(),
});

const itemShape = {
  id: z.string().min(1).max(64),
  name: nameSchema,
  enabled: z.boolean(),
  subject: VaultSubjectSchema,
  approval: VaultApprovalSchema,
  notifySeconds: notifySecondsSchema,
  askTimeoutSeconds: askTimeoutSecondsSchema.optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
  lastUsedAt: isoTimestamp.optional(),
  source: VaultSourceSchema.optional(),
  /** When to use the item, as the user wrote it for agents (16). Never empty: an item without a note has no field. */
  note: noteInputSchema.pipe(z.string().min(1)).optional(),
};

export const VaultTokenItemSchema = z.object({ ...itemShape, kind: z.literal("token"), target: VaultTargetSchema });
export const VaultLoginItemSchema = z.object({ ...itemShape, kind: z.literal("login"), target: VaultLoginTargetSchema, otp: VaultOtpSettingsSchema.optional() });
export type VaultTokenItem = z.infer<typeof VaultTokenItemSchema>;
export type VaultLoginItem = z.infer<typeof VaultLoginItemSchema>;
export const VaultItemSchema = z.discriminatedUnion("kind", [VaultTokenItemSchema, VaultLoginItemSchema]);
export type VaultItem = z.infer<typeof VaultItemSchema>;

const draftShape = {
  id: z.string().min(1).max(64),
  name: nameSchema,
  enabled: z.boolean().optional(),
  subject: VaultSubjectSchema.optional(),
  approval: VaultApprovalSchema.optional(),
  notifySeconds: notifySecondsSchema.optional(),
  askTimeoutSeconds: askTimeoutSecondsSchema.optional(),
  source: VaultSourceSchema.optional(),
  /** Empty is the same as absent. */
  note: noteInputSchema.optional(),
};

/**
 * What the app sends to create an item: the id and name are its own, everything else has a default (`applyVaultDraftDefaults`).
 * A login is created without its one-time code settings: the app registers the seed and then sends `patch.otp`.
 */
export const VaultItemDraftSchema = z.discriminatedUnion("kind", [
  z.object({ ...draftShape, kind: z.literal("token"), target: VaultTargetSchema }),
  z.object({ ...draftShape, kind: z.literal("login"), target: VaultLoginTargetSchema }),
]);
export type VaultItemDraft = z.infer<typeof VaultItemDraftSchema>;

/** A change of the one-time code settings: what is given replaces what was there (or the defaults, when the item had none). `askTimeoutSeconds: null` removes the limit. */
export const VaultOtpPatchSchema = z.object({
  approval: VaultApprovalSchema.optional(),
  notifySeconds: notifySecondsSchema.optional(),
  askTimeoutSeconds: askTimeoutSecondsSchema.nullable().optional(),
});

/**
 * The fields of an item the user may change. `askTimeoutSeconds: null` removes the limit. `target` must be the item's kind (the login
 * form, which has `username`, is tried first; a token target never has one). `otp`: an object registers or changes the one-time code
 * settings (login only), `null` removes them. `note`: a text replaces the note, an empty one or `null` removes it.
 */
export const VaultItemPatchSchema = z.object({
  name: nameSchema.optional(),
  target: z.union([VaultLoginTargetSchema, VaultTargetSchema]).optional(),
  enabled: z.boolean().optional(),
  subject: VaultSubjectSchema.optional(),
  approval: VaultApprovalSchema.optional(),
  notifySeconds: notifySecondsSchema.optional(),
  askTimeoutSeconds: askTimeoutSecondsSchema.nullable().optional(),
  otp: VaultOtpPatchSchema.nullable().optional(),
  note: noteInputSchema.nullable().optional(),
});
export type VaultItemPatch = z.infer<typeof VaultItemPatchSchema>;

const hostListSchema = z.array(hostSchema).max(VAULT_LIMITS.hostsMax).transform(uniqueStrings);

/**
 * The fields one change may set on many items at once (docs/vault-implementation.md 12): whether agents may use them, who may, and what
 * happens before a use. A name, the rest of a target, and the one-time code settings belong to one item and are not here. The note and
 * the hosts are here for `picky vault-set`, which has this one change to send; the app's bulk edit never sets them. At least one field
 * is given.
 *
 * The hosts (13) change `target.hosts` of each item: `hosts` replaces the list (empty: a token tied to no destination, 14), or
 * `removeHosts` then `addHosts` change it. A login keeps at least one site with a domain; the Host refuses the change otherwise.
 */
export const VaultItemsPatchSchema = VaultItemPatchSchema
  .pick({ enabled: true, subject: true, approval: true, notifySeconds: true, askTimeoutSeconds: true, note: true })
  .extend({
    hosts: hostListSchema.optional(),
    addHosts: hostListSchema.pipe(z.array(z.string()).min(1)).optional(),
    removeHosts: hostListSchema.pipe(z.array(z.string()).min(1)).optional(),
  })
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), "Give at least one field to change.")
  .refine((patch) => patch.hosts === undefined || (patch.addHosts === undefined && patch.removeHosts === undefined), "Replace the hosts, or add and remove some, not both.")
  .refine((patch) => !(patch.addHosts ?? []).some((host) => (patch.removeHosts ?? []).includes(host)), "A host cannot be both added and removed.");
export type VaultItemsPatch = z.infer<typeof VaultItemsPatchSchema>;

/** A new item as the Host stores it: direct additions are on, usable by both, and told to the user with a short wait to cancel (notify). */
export function applyVaultDraftDefaults(draft: VaultItemDraft, nowIso: string): VaultItem {
  const common = {
    id: draft.id,
    name: draft.name,
    enabled: draft.enabled ?? true,
    subject: draft.subject ?? "both",
    approval: draft.approval ?? "notify",
    notifySeconds: draft.notifySeconds ?? VAULT_LIMITS.notifySeconds.default,
    ...(draft.askTimeoutSeconds !== undefined ? { askTimeoutSeconds: draft.askTimeoutSeconds } : {}),
    ...(draft.source !== undefined ? { source: draft.source } : {}),
    ...(draft.note ? { note: draft.note } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return draft.kind === "token" ? { ...common, kind: "token", target: draft.target } : { ...common, kind: "login", target: draft.target };
}

/** The settings that govern one secret of an item: the token or password follows the item's own, the one-time code its own. Undefined when the item has no such secret. */
export function vaultSecretSettings(item: VaultItem, secret: VaultSecret): { approval: VaultApproval; notifySeconds: number; askTimeoutSeconds?: number } | undefined {
  if (secret === "primary") {
    return { approval: item.approval, notifySeconds: item.notifySeconds, ...(item.askTimeoutSeconds !== undefined ? { askTimeoutSeconds: item.askTimeoutSeconds } : {}) };
  }
  return item.kind === "login" ? item.otp : undefined;
}

// MARK: Who, grants, notices, uses

export const VaultRequesterKindSchema = z.enum(["main", "pickle"]);
/** A Task's title as the Vault shows it; a longer one is cut by whoever sends it. */
export const VAULT_TASK_TITLE_MAX = 200;
export type VaultRequesterKind = z.infer<typeof VaultRequesterKindSchema>;

export const VaultRequesterSchema = z.object({
  kind: VaultRequesterKindSchema,
  sessionId: z.string().min(1),
  /** The session's name for people: the main agent's display name or the Pickle's title. */
  label: z.string().optional(),
  /** Set when a Task of the main agent asks (docs/vault-implementation.md 15): the Task's title. The rules still see the main agent. */
  task: z.string().min(1).max(VAULT_TASK_TITLE_MAX).optional(),
});
export type VaultRequester = z.infer<typeof VaultRequesterSchema>;

export const VaultGrantSchema = z.object({
  itemId: z.string(),
  sessionId: z.string(),
  sessionLabel: z.string().optional(),
  /** What the grant covers: the token or password, or the one-time code. Absent in a message from a build that only had tokens. */
  secret: VaultSecretSchema.default("primary"),
  createdAt: isoTimestamp,
});
export type VaultGrant = z.infer<typeof VaultGrantSchema>;

export const VaultRouteSchema = z.enum(["http", "browser", "otpEnroll", "command"]);
export type VaultRoute = z.infer<typeof VaultRouteSchema>;

/** The secrets a browser fill puts in, as people name them (the stored `primary` of a login is its `password`). */
export const VaultPromptSecretsSchema = z.array(z.enum(["password", "otp"]));

export const VaultNoticeSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  itemName: z.string(),
  requester: VaultRequesterSchema,
  route: VaultRouteSchema,
  /** Where, with no verb: `GET api.example.com/v1/issues` for a request, the tab's host and path (`github.com/login`) for the browser routes, `NAME=… command` for a command. */
  target: z.string(),
  /** The secrets a browser fill puts in; absent for the other routes. The app words the notice from the route, the target, and these. */
  secrets: VaultPromptSecretsSchema.optional(),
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
  route: VaultRouteSchema,
  /** `GET api.example.com/v1/issues?state=open` for a request, the tab's host and path (`github.com/login`) for the browser routes. */
  target: z.string(),
  /** The secrets a browser fill put in. Absent for the other routes, and in a record written before it was kept (whose `target` may then read `fill github.com/login (password)`: show it as it is). */
  secrets: VaultPromptSecretsSchema.optional(),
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
  "vaultPageMismatch",
  "vaultBrowserUnavailable",
  "vaultFillFailed",
  "vaultOtpMissing",
  "vaultOtpExists",
  "vaultOtpNoQr",
  "vaultOtpUnsupported",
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

const uidSchema = z.string().min(1).max(VAULT_LIMITS.uidMax);
const pageIdSchema = z.string().regex(/^[0-9]{1,9}$/u);

/** Where the login's values go, as uids of the page's `picky chrome take_snapshot`. No value travels here: the Host holds the user name, the app the password and the seed. */
export const VaultBrowserFieldsSchema = z.object({
  username: uidSchema.optional(),
  password: uidSchema.optional(),
  /** One uid takes the whole code; a list takes it one digit per field. */
  otp: z.union([uidSchema, z.array(uidSchema).min(1).max(VAULT_LIMITS.otpFieldsMax)]).optional(),
});
export type VaultBrowserFields = z.infer<typeof VaultBrowserFieldsSchema>;

export const VaultBrowserSubmitSchema = z.union([z.object({ click: uidSchema }), z.object({ key: z.literal("Enter") })]);
export type VaultBrowserSubmit = z.infer<typeof VaultBrowserSubmitSchema>;

export const VaultBrowserActionSchema = z.object({
  route: z.literal("browser"),
  callId: z.string().min(1).max(128),
  item: z.string().min(1).max(200),
  /** The engine's id of the tab, from `picky chrome list_pages`. */
  pageId: pageIdSchema,
  fields: VaultBrowserFieldsSchema,
  submit: VaultBrowserSubmitSchema.optional(),
});

export const VaultOtpEnrollActionSchema = z.object({
  route: z.literal("otpEnroll"),
  callId: z.string().min(1).max(128),
  item: z.string().min(1).max(200),
  pageId: pageIdSchema,
  /** The uid of the QR code's element; without it the tab's whole viewport is read. */
  qr: uidSchema.optional(),
});

/** The name a command reads the token under. */
export const VAULT_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** A command the agent runs with the token in its environment (14). The daemon runs it; the Host only decides and hands the value over. */
export const VaultCommandActionSchema = z.object({
  route: z.literal("command"),
  callId: z.string().min(1).max(128),
  item: z.string().min(1).max(200),
  /** The environment variable the command reads the token from, such as `ELEVENLABS_API_KEY`. */
  env: z.string().min(1).max(VAULT_LIMITS.envNameMax).regex(VAULT_ENV_NAME),
  /** The shell command, shown to the user as written and run as written. */
  command: z.string().min(1).max(VAULT_LIMITS.commandMax).refine((value) => !value.includes("\u0000") && value.trim() !== "", "The command is empty."),
});
export type VaultCommandAction = z.infer<typeof VaultCommandActionSchema>;

export const VaultActionSchema = z.discriminatedUnion("route", [VaultHttpActionSchema, VaultBrowserActionSchema, VaultOtpEnrollActionSchema, VaultCommandActionSchema]);
export type VaultAction = z.infer<typeof VaultActionSchema>;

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
      /** The title of the main agent's Task that asks (15). Only the primary sends it; it is ignored for a Pickle. */
      task: z.string().min(1).max(VAULT_TASK_TITLE_MAX).optional(),
    }),
    action: VaultActionSchema,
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
  /** An address (`GET api.example.com/v1/issues?state=open`) for a request, or the tab's host and path (`github.com/login`) for the browser. */
  target: z.string(),
  /** Absent in a prompt from a build that only had requests: read as `http`. */
  route: VaultRouteSchema.optional(),
  /** The secrets a browser fill puts in (`password`, `otp`); absent for a request. */
  secrets: VaultPromptSecretsSchema.optional(),
  scopes: z.array(VaultScopeSchema).min(1),
  timeoutSeconds: z.number().int().positive().optional(),
});
export type VaultApprovalPrompt = z.infer<typeof VaultApprovalPromptSchema>;

export const VaultOutcomeSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("done"),
    /** An HTTP request's answer. */
    response: VaultHttpResponseSchema.optional(),
    /** A browser fill: what went in and where the tab is now (host and path). The page's own content is never in it. */
    fill: z.object({ filled: z.array(z.enum(["username", "password", "otp"])), submitted: z.boolean(), page: z.string().optional() }).optional(),
    /** An OTP enrollment: what the authenticator key says it is for. The key is not here. */
    enroll: z.object({ issuer: z.string().optional(), account: z.string().optional() }).optional(),
    /**
     * A command (14): the token, for the daemon to put in the command's environment under `env`. The only outcome that carries a
     * value. It goes from the Host to the daemon that asked, which never passes it to the model and never logs it.
     */
    command: z.object({ env: z.string(), value: z.string() }).optional(),
  }),
  z.object({ status: z.literal("needsApproval"), ticketId: z.string(), prompt: VaultApprovalPromptSchema }),
  z.object({ status: z.literal("denied"), reason: z.enum(["user", "timeout", "cancelled"]) }),
]);
export type VaultOutcome = z.infer<typeof VaultOutcomeSchema>;

export const VaultListedItemSchema = z.object({
  name: z.string(),
  kind: VaultKindSchema,
  hosts: z.array(z.string()),
  approval: VaultApprovalSchema,
  /** A login's user name (not a secret), whether it has a one-time code, and how that code is approved. */
  username: z.string().optional(),
  hasOtp: z.boolean().optional(),
  otpApproval: VaultApprovalSchema.optional(),
  /** The user's note on when to use it (16). */
  note: z.string().optional(),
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
  action: VaultAction;
}

/**
 * What a browser route's request says when the daemon gave up waiting for the Host (the Host may still have been typing). The tool
 * tells the agent to look at the page before anything is sent again; a request's own timeout is told apart by this text.
 */
export const VAULT_BROWSER_TIMED_OUT = "The Vault did not finish in time";

/** The tool call a `resolve` answers: which route it was and its id, so a daemon that gives up can tell the Host to stop. */
export interface VaultResolveCall {
  route: VaultRoute;
  callId: string;
}

/** The Vault as an agent's tools see it. The daemon implements it over its link to the Host; tests fake it. */
export interface VaultAccess {
  /** The items this session may use: no value. */
  list(sessionId: string): Promise<VaultListedItem[]>;
  begin(sessionId: string, input: VaultBeginInput): Promise<VaultOutcome>;
  resolve(sessionId: string, ticketId: string, decision: VaultDecision, call?: VaultResolveCall): Promise<VaultOutcome>;
  /** The turn of tool call `callId` was stopped. Does not wait on, and does not undo, a request that was already sent. */
  cancel(sessionId: string, callId: string): Promise<void>;
}
