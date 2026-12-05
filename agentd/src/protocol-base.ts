import { z } from "zod";

/**
 * Wire envelope primitives shared by `protocol.ts` and every `features/<slice>/schema.ts`.
 *
 * Slice schemas extend `CommandBaseSchema`/`EventBaseSchema`, and `protocol.ts`
 * composes the slice schemas back into the single wire union. That composition
 * would be a module cycle if the bases lived in `protocol.ts`, so they live here
 * instead; `protocol.ts` re-exports `PROTOCOL_VERSION` for existing importers.
 */
export const PROTOCOL_VERSION = "2026-08-25";

export const isoTimestamp = z.string().datetime({ offset: true });

/** Pi thinking levels. Shared here so feature slices can use it without importing `protocol.ts`. */
export const ThinkingLevelSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

/** What `PICKY_CLI_CONTEXT` carries: the runtime-issued binding a CLI caller presents. Only the owning daemon can validate it. */
export const PickyCliCallerContextSchema = z.object({
  bindingId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(256),
  piSessionId: z.string().min(1).max(256),
  generation: z.number().int().nonnegative(),
});

/** What `picky whoami` answers, and what a command that must know its caller reads first. */
export const PickyCliIdentitySchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.enum(["picky", "pickle"]),
  id: z.string(),
  name: z.string(),
  status: z.string(),
  cwd: z.string().nullable(),
  createdAt: isoTimestamp.nullable(),
  group: z.object({ id: z.string(), name: z.string() }).nullable(),
  /**
   * The caller's current turn began on the phone (a request that may not drive the Mac's screen, microphone, or windows). Absent otherwise.
   * The daemon says it for the main agent; the Host adds it for a Pickle, whose input it saw (`host/remote-turn-origins.ts`).
   */
  remote: z.literal(true).optional(),
});

export const CommandBaseSchema = z.object({
  id: z.string(),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  caller: z.literal("mainAgent").optional(),
});

export const EventBaseSchema = z.object({ id: z.string(), protocolVersion: z.literal(PROTOCOL_VERSION), timestamp: isoTimestamp });

/**
 * Which process answered. The Host (`agentd/src/host/`) reads it from `hello` to confirm that a
 * daemon it finds still running is the one it recorded before adopting it. Additive: older
 * clients ignore it, and a daemon built without it simply cannot be adopted.
 */
export const DaemonInstanceSchema = z.object({
  pid: z.number().int().positive(),
  mode: z.enum(["primary", "child"]),
  sessionId: z.string().optional(),
});
export type DaemonInstance = z.infer<typeof DaemonInstanceSchema>;
