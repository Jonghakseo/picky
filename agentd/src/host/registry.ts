import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

/**
 * `<appSupportDir>/Host/daemons.json`: which daemons this Host started, so a restarted Host can
 * find the ones still running (docs/multi-platform-plan.md 6.4 decision 2). It holds process ids
 * and ports only, never the token.
 */
const PositiveInt = z.number().int().positive();

/**
 * Every daemon is recorded as soon as its process exists, so a Host that dies mid-start leaves a
 * trace the next Host can act on. A primary and a child have no port until they reported ready (each
 * binds a free one: the Host owns the port clients know), and a primary records whether it did.
 */
/**
 * `buildId` is the build of the Host that started the daemon (`host/lifetime.ts`), the same build the daemon runs. A background Host
 * adopts only daemons of its own build; one recorded without it is of another build.
 */
const BuildId = z.string().min(1).optional();
/** Windows only: the name the process listens under for its stop request (`platform/process-control.ts`). The key it needs is not in here. */
const ControlId = z.string().min(1).optional();
export const PrimaryEntrySchema = z.object({ role: z.literal("primary"), pid: PositiveInt, port: PositiveInt.optional(), ready: z.boolean(), buildId: BuildId, controlId: ControlId });
export const ChildEntrySchema = z.object({
  role: z.literal("child"),
  sessionId: z.string().min(1),
  cwd: z.string(),
  pid: PositiveInt,
  port: PositiveInt.optional(),
  generation: PositiveInt,
  buildId: BuildId,
  controlId: ControlId,
});
export type PrimaryEntry = z.infer<typeof PrimaryEntrySchema>;
export type ChildEntry = z.infer<typeof ChildEntrySchema>;
export type RegistryEntry = PrimaryEntry | ChildEntry;
/** An entry that can be probed and adopted: a daemon that reported its port. */
export type AdoptableEntry = (PrimaryEntry & { port: number }) | (ChildEntry & { port: number });

export function isAdoptable(entry: RegistryEntry): entry is AdoptableEntry {
  return entry.port !== undefined;
}

const RegistryEntrySchema = z.discriminatedUnion("role", [PrimaryEntrySchema, ChildEntrySchema]);

const RegistryFileSchema = z.object({
  version: z.literal(1),
  hostPid: PositiveInt,
  /** The app pid the daemons watch. Daemons recorded for another app are on their way out. */
  parentPid: PositiveInt.optional(),
  /**
   * The one-time id the app passed for this launch (`PICKY_APP_RUN_ID`). A pid can be reused by a later app run, so
   * only this id says which run `childSessions` belongs to.
   */
  appRunId: z.string().min(1).optional(),
  /** How the Host that wrote the file lives. Absent in files written before background Hosts existed: `app`. */
  hostLifetime: z.enum(["app", "background"]).optional(),
  /** The build of the Host that wrote the file. A background Host's `childSessions` are valid for the next Host of the same build. */
  hostBuildId: z.string().min(1).optional(),
  primary: PrimaryEntrySchema.omit({ role: true }).optional(),
  children: z.array(ChildEntrySchema.omit({ role: true })),
  /**
   * Daemons an earlier Host recorded that this one could not tell from another program before it had to go on: the next Host looks at
   * them again. Absent when there are none.
   */
  undecided: z.array(RegistryEntrySchema).optional(),
  /** Windows only: the remote gateway a background Host runs. It ends with its Host, so no Host adopts it. */
  gateway: z.object({ pid: PositiveInt, controlId: z.string().min(1) }).optional(),
  /** Last generation handed out per session; never reset, so a generation names one spawn forever. */
  generations: z.record(z.string(), PositiveInt),
  /**
   * The Pickle sessions this Host spawned or adopted a child for during the app run `parentPid` names, with
   * the folder each child was started in. Only these sessions may get a child started again by the Host; a
   * registry written for another app run is not read (see `HostSupervisor`).
   */
  childSessions: z.record(z.string(), z.object({ cwd: z.string() })).optional(),
});

export interface RegistryState {
  hostPid: number;
  parentPid?: number | undefined;
  appRunId?: string | undefined;
  hostLifetime?: "app" | "background" | undefined;
  hostBuildId?: string | undefined;
  primary?: Omit<PrimaryEntry, "role"> | undefined;
  children: Array<Omit<ChildEntry, "role">>;
  undecided?: RegistryEntry[] | undefined;
  gateway?: { pid: number; controlId: string } | undefined;
  generations: Record<string, number>;
  childSessions?: Record<string, { cwd: string }> | undefined;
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
export function respawnRecordsFor(state: RegistryState | undefined, appRunId: string | undefined): Pick<RegistryState, "childSessions"> {
  return state && appRunId !== undefined && state.appRunId === appRunId ? { childSessions: state.childSessions } : {};
}

/**
 * A background Host's counterpart of `respawnRecordsFor`: there is no app run, so the records belong to the line of Hosts of one build.
 * A registry a background Host of the same build wrote yields its records; one of another build, or of an app-run Host, yields nothing.
 */
export function backgroundRespawnRecords(state: RegistryState | undefined, buildId: string): Pick<RegistryState, "childSessions"> {
  return state && state.hostLifetime === "background" && state.hostBuildId === buildId ? { childSessions: state.childSessions } : {};
}

/** Entries to consider for adoption, primary first. */
export function registryEntries(state: RegistryState): RegistryEntry[] {
  return [
    ...(state.primary ? [{ role: "primary" as const, ...state.primary }] : []),
    ...state.children.map((child) => ({ role: "child" as const, ...child })),
    ...(state.undecided ?? []),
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
