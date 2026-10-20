import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, PROTOCOL_VERSION, ThinkingLevelSchema } from "../protocol-base.js";

/**
 * The Host's own wire protocol (docs/multi-platform-plan.md section 6). It shares the envelope with
 * the daemon protocol but has its own command set, so a daemon never needs handlers for Host
 * commands and the Host never needs the daemon's 117-command union (or the Pi SDK behind it).
 *
 * Fixtures: `contracts/host/*.json`, one per message.
 */

export const PickleDaemonLaunchSchema = z.object({
  piCodingAgentDir: z.string().min(1),
  piBinaryPath: z.string().optional(),
  archivedPickleAutoDelete: z.boolean(),
  pickleModel: z.string().optional(),
  pickleThinkingLevel: ThinkingLevelSchema.optional(),
});

export const HostCommandEnvelopeSchema = z.discriminatedUnion("type", [
  CommandBaseSchema.extend({
    type: z.literal("spawnPickleDaemon"),
    sessionId: z.string().min(1),
    cwd: z.string().min(1),
    launch: PickleDaemonLaunchSchema,
  }),
  /** Compare-and-kill: the generation must still be the live one, or nothing is signalled. */
  CommandBaseSchema.extend({
    type: z.literal("releasePickleDaemon"),
    sessionId: z.string().min(1),
    generation: z.number().int().positive(),
  }),
  CommandBaseSchema.extend({ type: z.literal("releaseAllPickleDaemons") }),
  CommandBaseSchema.extend({ type: z.literal("listPickleDaemons") }),
]);
export type HostCommandEnvelope = z.infer<typeof HostCommandEnvelopeSchema>;

export const HostErrorCodeSchema = z.enum([
  "invalidCommand",
  "hostShuttingDown",
  "pickleDaemonAlreadyRunning",
  "pickleDaemonNotRunning",
  "pickleDaemonGenerationMismatch",
  "pickleDaemonSpawnTimeout",
  "pickleDaemonSpawnFailed",
]);
export type HostErrorCode = z.infer<typeof HostErrorCodeSchema>;

const HostPickleDaemonListEntrySchema = z.object({
  sessionId: z.string(),
  generation: z.number().int().positive(),
  port: z.number().int().positive(),
  /** True for a daemon found still running after a Host restart, not spawned by this Host process. */
  adopted: z.boolean(),
});

export const HostEventEnvelopeSchema = z.discriminatedUnion("type", [
  EventBaseSchema.extend({
    type: z.literal("hello"),
    serverName: z.literal("picky-host"),
    supportedProtocolVersions: z.array(z.string()),
  }),
  EventBaseSchema.extend({
    type: z.literal("pickleDaemonSpawned"),
    commandId: z.string(),
    sessionId: z.string(),
    generation: z.number().int().positive(),
    port: z.number().int().positive(),
  }),
  /** Sent after the process has really exited. */
  EventBaseSchema.extend({
    type: z.literal("pickleDaemonReleased"),
    commandId: z.string(),
    sessionId: z.string(),
    generation: z.number().int().positive(),
  }),
  EventBaseSchema.extend({
    type: z.literal("allPickleDaemonsReleased"),
    commandId: z.string(),
    released: z.array(z.object({ sessionId: z.string(), generation: z.number().int().positive() })),
  }),
  EventBaseSchema.extend({
    type: z.literal("pickleDaemonList"),
    commandId: z.string(),
    primary: z.object({ pid: z.number().int().positive(), port: z.number().int().positive() }).optional(),
    children: z.array(HostPickleDaemonListEntrySchema),
  }),
  /** Broadcast to every client for each child exit, requested or not. */
  EventBaseSchema.extend({
    type: z.literal("pickleDaemonExited"),
    sessionId: z.string(),
    generation: z.number().int().positive(),
    exitCode: z.number().int().optional(),
    signal: z.string().optional(),
    requested: z.boolean(),
  }),
  EventBaseSchema.extend({
    type: z.literal("error"),
    code: HostErrorCodeSchema,
    message: z.string(),
    commandId: z.string().optional(),
    /** `pickleDaemonSpawnFailed` for a child that exited before it was ready: its exit code, when it had one. */
    exitCode: z.number().int().optional(),
    /** `pickleDaemonSpawnTimeout`: how long the Host waited for the child to become ready. */
    timeoutSeconds: z.number().positive().optional(),
  }),
]);
export type HostEventEnvelope = z.infer<typeof HostEventEnvelopeSchema>;

/** An event body before the envelope (`id`, `protocolVersion`, `timestamp`) is added. */
export type HostEventBody = HostEventEnvelope extends infer E
  ? E extends HostEventEnvelope ? Omit<E, "id" | "protocolVersion" | "timestamp"> : never
  : never;

export { PROTOCOL_VERSION };
