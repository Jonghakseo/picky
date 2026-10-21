import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { PickleDaemonLaunch } from "./environment.js";

/**
 * `<appSupportDir>/Host/daemons.json`: which daemons this Host started, so a restarted Host can
 * find the ones still running (docs/multi-platform-plan.md 6.4 decision 2). It holds process ids
 * and ports only, never the token.
 */
const PositiveInt = z.number().int().positive();

/** The latest spawn's launch values, as `PickleDaemonLaunch`; the thinking level is a string the Host passes on as is. */
const RecordedLaunchSchema = z.object({
  piCodingAgentDir: z.string().min(1),
  piBinaryPath: z.string().optional(),
  archivedPickleAutoDelete: z.boolean(),
  pickleModel: z.string().optional(),
  pickleThinkingLevel: z.string().optional(),
});

/**
 * Every daemon is recorded as soon as its process exists, so a Host that dies mid-start leaves a
 * trace the next Host can act on. A primary and a child have no port until they reported ready (each
 * binds a free one: the Host owns the port clients know), and a primary records whether it did.
 */
export const PrimaryEntrySchema = z.object({ role: z.literal("primary"), pid: PositiveInt, port: PositiveInt.optional(), ready: z.boolean() });
export const ChildEntrySchema = z.object({
  role: z.literal("child"),
  sessionId: z.string().min(1),
  cwd: z.string(),
  pid: PositiveInt,
  port: PositiveInt.optional(),
  generation: PositiveInt,
});
export type PrimaryEntry = z.infer<typeof PrimaryEntrySchema>;
export type ChildEntry = z.infer<typeof ChildEntrySchema>;
export type RegistryEntry = PrimaryEntry | ChildEntry;
/** An entry that can be probed and adopted: a daemon that reported its port. */
export type AdoptableEntry = (PrimaryEntry & { port: number }) | (ChildEntry & { port: number });

export function isAdoptable(entry: RegistryEntry): entry is AdoptableEntry {
  return entry.port !== undefined;
}

const RegistryFileSchema = z.object({
  version: z.literal(1),
  hostPid: PositiveInt,
  /** The app pid the daemons watch. Daemons recorded for another app are on their way out. */
  parentPid: PositiveInt.optional(),
  /**
   * The one-time id the app passed for this launch (`PICKY_APP_RUN_ID`). A pid can be reused by a later app run, so
   * only this id says which run `childSessions` and `launch` belong to.
   */
  appRunId: z.string().min(1).optional(),
  primary: PrimaryEntrySchema.omit({ role: true }).optional(),
  children: z.array(ChildEntrySchema.omit({ role: true })),
  /** Last generation handed out per session; never reset, so a generation names one spawn forever. */
  generations: z.record(z.string(), PositiveInt),
  /**
   * The Pickle sessions this Host spawned or adopted a child for during the app run `parentPid` names, with
   * the folder each child was started in. Only these sessions may get a child started again by the Host; a
   * registry written for another app run is not read (see `HostSupervisor`).
   */
  childSessions: z.record(z.string(), z.object({ cwd: z.string() })).optional(),
  /** The launch values of the latest spawn the app asked for: what a respawn uses. */
  launch: RecordedLaunchSchema.optional(),
});

export interface RegistryState {
  hostPid: number;
  parentPid?: number | undefined;
  appRunId?: string | undefined;
  primary?: Omit<PrimaryEntry, "role"> | undefined;
  children: Array<Omit<ChildEntry, "role">>;
  generations: Record<string, number>;
  childSessions?: Record<string, { cwd: string }> | undefined;
  launch?: PickleDaemonLaunch | undefined;
}

export const REGISTRY_DIRECTORY = "Host";
export const REGISTRY_FILE = "daemons.json";

export function registryPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, REGISTRY_FILE);
}

/**
 * The spawn records a restarted Host may use to start a Pickle's child again: those written for the app run this Host
 * serves (the same run id). A registry from an earlier app run, one without a run id, or a Host that was given none
 * yields nothing, so a session from another run keeps going to the primary. The app pid is not enough: it can be
 * reused, and a dev Host has none.
 */
export function respawnRecordsFor(state: RegistryState | undefined, appRunId: string | undefined): Pick<RegistryState, "childSessions" | "launch"> {
  return state && appRunId !== undefined && state.appRunId === appRunId ? { childSessions: state.childSessions, launch: state.launch } : {};
}

/** Entries to consider for adoption, primary first. */
export function registryEntries(state: RegistryState): RegistryEntry[] {
  return [
    ...(state.primary ? [{ role: "primary" as const, ...state.primary }] : []),
    ...state.children.map((child) => ({ role: "child" as const, ...child })),
  ];
}

export class RegistryStore {
  constructor(private readonly filePath: string) {}

  /** A missing, unreadable, or corrupt file reads as nothing to adopt. */
  read(): RegistryState | undefined {
    let raw: string;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch {
      return undefined;
    }
    try {
      const parsed = RegistryFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return undefined;
      const { version: _version, ...state } = parsed.data;
      return state;
    } catch {
      return undefined;
    }
  }

  /** Atomic: the file is either the previous snapshot or this one, never a torn write. */
  write(state: RegistryState): void {
    const directory = path.dirname(this.filePath);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const file = RegistryFileSchema.parse({ version: 1, ...state });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.filePath);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }
}
