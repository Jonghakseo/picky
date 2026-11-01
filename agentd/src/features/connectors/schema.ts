import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

export const ConnectorIdSchema = z.enum(["notion", "google"]);
export type ConnectorId = z.infer<typeof ConnectorIdSchema>;

/** The Google service groups a user picks. `docs` covers Docs and Sheets; `drive` is `drive.file` only. */
export const GoogleServiceSchema = z.enum(["calendar", "docs", "drive", "gmail"]);
export type GoogleService = z.infer<typeof GoogleServiceSchema>;

export const ConnectorStateSchema = z.enum(["disconnected", "connecting", "connected", "needsReauth", "partial", "unavailable"]);
export type ConnectorState = z.infer<typeof ConnectorStateSchema>;

export const ConnectorStatusSchema = z.object({
  id: ConnectorIdSchema,
  state: ConnectorStateSchema,
  /** The signed-in account's email. Google only. */
  account: z.string().optional(),
  /** Google: the services whose every scope the user allowed. */
  grantedServices: z.array(z.string()).optional(),
  /** Google: the services the user asked for in the last connect. */
  requestedServices: z.array(z.string()).optional(),
  /** Google: whether Picky asks before each Gmail search, read, or draft. Off until the user turns it on; kept after a disconnect. */
  confirmGmail: z.boolean().optional(),
  /** Notion: how many tools the MCP server offers while connected. */
  toolCount: z.number().int().nonnegative().optional(),
  unavailableReason: z.enum(["clientNotConfigured", "secretStoreUnavailable"]).optional(),
  /** With `needsReauth`: `servicesChanged` when the user changed the Google items and Picky ended the old sign-in first. Absent when the sign-in expired. */
  needsReauthReason: z.enum(["servicesChanged"]).optional(),
  error: z.string().optional(),
});
export type ConnectorStatus = z.infer<typeof ConnectorStatusSchema>;

export const ConnectorOperationSchema = z.enum(["connect", "disconnect"]);
export type ConnectorOperation = z.infer<typeof ConnectorOperationSchema>;

export const ConnectorErrorCodeSchema = z.enum([
  /** The user cancelled, or the app dropped its connection while waiting. */
  "cancelled",
  /** Nobody finished the browser sign-in within the 5 minute limit. */
  "timeout",
  /** The user declined on the consent page. */
  "denied",
  "clientNotConfigured",
  "secretStoreUnavailable",
  "alreadyConnecting",
  "failed",
]);
export type ConnectorErrorCode = z.infer<typeof ConnectorErrorCodeSchema>;

export const ConnectorAccessErrorCodeSchema = z.enum(["notConnected", "needsReauth", "clientNotConfigured", "refreshFailed"]);

/**
 * Service connections (Notion through Pi's MCP sign-in, Google Workspace through Picky's own OAuth broker).
 * Primary-only: a child daemon rejects these. `connectConnector` is a long command; it answers when the
 * browser sign-in ends (5 minutes at most). `getConnectorAccess` is not sent by the app: Google tools running
 * in a Pickle's daemon or a Task worker use it to learn what is granted and to get a short-lived token.
 */
export const connectorsCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("listConnectors") }),
  CommandBaseSchema.extend({
    type: z.literal("connectConnector"),
    connectorId: ConnectorIdSchema,
    googleServices: z.array(GoogleServiceSchema).optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("cancelConnectorSignIn"), connectorId: ConnectorIdSchema }),
  CommandBaseSchema.extend({ type: z.literal("disconnectConnector"), connectorId: ConnectorIdSchema }),
  /** Sets a connector preference. Answers with `connectorList` (the list after the change, or `ok: false`). */
  CommandBaseSchema.extend({ type: z.literal("updateConnectorSettings"), connectorId: z.literal("google"), confirmGmail: z.boolean() }),
  CommandBaseSchema.extend({
    type: z.literal("getConnectorAccess"),
    connectorId: z.literal("google"),
    withToken: z.boolean().optional(),
    /** With `withToken`: the token the caller had was rejected (HTTP 401), so refresh now. */
    forceRefresh: z.boolean().optional(),
    /** The rejected token, so a caller that lost a race gets the newer one and a rejected fresh one ends the sign-in. */
    rejectedToken: z.string().optional(),
  }),
] as const;

export const connectorsEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("connectorList"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    connectors: z.array(ConnectorStatusSchema),
    errorMessage: z.string().optional(),
  }),
  /** Google sign-in: the app opens this URL in the browser. (Notion's sign-in opens the browser from the daemon.) */
  EventBaseSchema.extend({
    type: z.literal("connectorAuthUrlRequested"),
    requestId: z.string().min(1),
    connectorId: ConnectorIdSchema,
    url: z.string().url(),
  }),
  EventBaseSchema.extend({
    type: z.literal("connectorOperationCompleted"),
    requestId: z.string().min(1),
    operation: ConnectorOperationSchema,
    connectorId: ConnectorIdSchema,
    ok: z.boolean(),
    errorCode: ConnectorErrorCodeSchema.optional(),
    errorMessage: z.string().optional(),
    /** The connector's status after the operation, when the daemon could read it. */
    connector: ConnectorStatusSchema.optional(),
  }),
  /** Broadcast when a connector's state may have changed, whoever changed it. The app re-lists. */
  EventBaseSchema.extend({ type: z.literal("connectorsChanged"), connectorId: ConnectorIdSchema.optional() }),
  EventBaseSchema.extend({
    type: z.literal("connectorAccess"),
    commandId: z.string().min(1),
    connectorId: z.literal("google"),
    ok: z.boolean(),
    state: ConnectorStateSchema,
    grantedServices: z.array(z.string()),
    /** Whether Gmail tools ask the user before each call. A lookup that failed reports `true`. */
    confirmGmail: z.boolean(),
    /** Present when `withToken` was set and `ok`. */
    accessToken: z.string().optional(),
    /** Epoch milliseconds. */
    expiresAt: z.number().optional(),
    errorCode: ConnectorAccessErrorCodeSchema.optional(),
    errorMessage: z.string().optional(),
  }),
] as const;
