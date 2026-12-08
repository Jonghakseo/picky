import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";

/** `all`: the main agent and every Pickle connect to the server. `main`: the main agent only. */
export const PickyMcpScopeSchema = z.enum(["all", "main"]);
export type PickyMcpScope = z.infer<typeof PickyMcpScopeSchema>;

export const PickyMcpServerSchema = z.object({
  name: z.string().min(1),
  pickyScope: PickyMcpScopeSchema,
  enabled: z.boolean(),
  exposure: z.string(),
  transport: z.string(),
  state: z.enum(["disabled", "connecting", "connected", "disconnected", "needs-auth", "failed", "closed"]),
  tools: z.array(z.string()),
  error: z.string().optional(),
  usesOAuth: z.boolean(),
  /** The entry as JSON text, secret-looking `env`/`headers` values masked. Older daemons omit it. */
  configJson: z.string().optional(),
});

/** A server change the main agent proposed; nothing is written until the user applies it. */
export const PickyMcpServerProposalSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["add", "update"]),
  configJson: z.string(),
  secrets: z.array(z.object({ path: z.string().min(1), hint: z.string().optional(), template: z.string().optional() })),
  summary: z.string(),
  source: z.string().optional(),
  previousConfigJson: z.string().optional(),
  createdAt: isoTimestamp,
  error: z.string().optional(),
});

const PickyHubWorkCategorySchema = z.enum(["fix", "research", "create", "review", "unclassified"]);
const PickyHubPickleRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  project: z.string(),
  cwd: z.string().nullable().optional(),
  createdAt: isoTimestamp,
  lastActivityAt: isoTimestamp,
  status: z.string().optional(),
  followUpCount: z.number().int().nonnegative(),
  delegationCount: z.number().int().nonnegative(),
  reviewCount: z.number().int().nonnegative(),
  category: PickyHubWorkCategorySchema,
  // Added after the first Hub statistics release; older payloads omit them.
  changedFileCount: z.number().int().nonnegative().default(0),
  artifactCount: z.number().int().nonnegative().default(0),
  toolCallCount: z.number().int().nonnegative().default(0),
  subagentCount: z.number().int().nonnegative().default(0),
  activeDurationMs: z.number().int().nonnegative().default(0),
  totalTokens: z.number().int().nonnegative().default(0),
});
const PickyHubUsageSampleSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  provider: z.string(),
  model: z.string(),
  project: z.string().nullable().optional(),
  // Who spent the tokens. Older daemons omit it, and only know main and pickle.
  owner: z.enum(["main", "pickle", "task", "cron", "memoryCleanup"]).optional(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheTokens: z.number().int().nonnegative(),
  // Parts of cacheTokens. Omitted for history recorded before the split.
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  // API list-price estimate in US dollars, not a charge. Older daemons and unpriced models omit it.
  costUsd: z.number().nonnegative().optional(),
});
const PickyHubRecentUsageSampleSchema = z.object({
  /** Start of the UTC hour. */
  hourStart: isoTimestamp,
  provider: z.string(),
  model: z.string(),
  project: z.string().nullable().optional(),
  owner: z.enum(["main", "pickle", "task", "cron", "memoryCleanup"]).optional(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().optional(),
});
export const PickyHubStatisticsSnapshotSchema = z.object({
  generatedAt: isoTimestamp,
  records: z.array(PickyHubPickleRecordSchema),
  usageSamples: z.array(PickyHubUsageSampleSchema),
  // The last 24 hours by hour. Older daemons omit it.
  recentUsageSamples: z.array(PickyHubRecentUsageSampleSchema).optional(),
  pendingClassificationCount: z.number().int().nonnegative(),
  // Legacy snapshots predate the consent field. Treat omission as disabled.
  classificationEnabled: z.boolean().default(false),
});
export type PickyHubStatisticsSnapshot = z.infer<typeof PickyHubStatisticsSnapshotSchema>;

/**
 * The Hub tab: MCP server administration plus local Pickle statistics.
 *
 * `reloadPlugins` deliberately stays in `server.ts`. It reaches into live
 * sessions (queued `/reload` follow-ups, session logs), so it is not a
 * session-state-free Hub command and would blur what this slice measures.
 */
export const hubCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("listMcpServers") }),
  CommandBaseSchema.extend({ type: z.literal("addMcpServer"), name: z.string().min(1), configJson: z.string().min(1), pickyScope: PickyMcpScopeSchema }),
  // `configJson` replaces the whole entry (the Hub's edit form); a masked value keeps the file's value.
  CommandBaseSchema.extend({ type: z.literal("updateMcpServer"), name: z.string().min(1), enabled: z.boolean().optional(), pickyScope: PickyMcpScopeSchema.optional(), configJson: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("removeMcpServer"), name: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("signInMcpServer"), name: z.string().min(1) }),
  // Stops the browser sign-in that `signInMcpServer` started; that command then answers with `cancelled`.
  CommandBaseSchema.extend({ type: z.literal("cancelMcpServerSignIn"), name: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("signOutMcpServer"), name: z.string().min(1) }),
  // `secrets` maps each proposal secret path (`env.NAME`) to the value the user typed.
  CommandBaseSchema.extend({ type: z.literal("applyMcpServerProposal"), proposalId: z.string().min(1), secrets: z.record(z.string(), z.string()), pickyScope: PickyMcpScopeSchema }),
  CommandBaseSchema.extend({ type: z.literal("dismissMcpServerProposal"), proposalId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("getHubStatistics") }),
  CommandBaseSchema.extend({ type: z.literal("resetHubStatistics") }),
  CommandBaseSchema.extend({ type: z.literal("configureHubStatistics"), classificationEnabled: z.boolean() }),
] as const;

export const hubEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("hubStatisticsResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    errorMessage: z.string().nullable().optional(),
    snapshot: PickyHubStatisticsSnapshotSchema.optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("mcpServerList"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    configPath: z.string().optional(),
    servers: z.array(PickyMcpServerSchema),
    configErrors: z.array(z.string()),
    errorMessage: z.string().optional(),
    proposals: z.array(PickyMcpServerProposalSchema).optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("mcpServerOperationCompleted"),
    requestId: z.string().min(1),
    operation: z.enum(["add", "update", "remove", "signIn", "cancelSignIn", "signOut", "applyProposal", "dismissProposal"]),
    // Empty for a proposal that no longer exists.
    name: z.string(),
    ok: z.boolean(),
    errorCode: z.enum(["duplicate", "invalid", "notFound", "cancelled"]).optional(),
    errorMessage: z.string().optional(),
    /** `applyProposal`: the server's state after connecting, and how many tools it offers. */
    state: z.string().optional(),
    toolCount: z.number().int().nonnegative().optional(),
  }),
  /**
   * Broadcast by the primary daemon when the content of Pi's global `mcp.json` changes, whoever
   * changed it. The app applies it to running sessions with `reloadPlugins` and refreshes the Hub list.
   */
  EventBaseSchema.extend({ type: z.literal("mcpServersChanged") }),
  /** Broadcast by the primary daemon with every open proposal whenever one is added, replaced, applied, or dismissed. */
  EventBaseSchema.extend({ type: z.literal("mcpServerProposalsChanged"), proposals: z.array(PickyMcpServerProposalSchema) }),
] as const;
