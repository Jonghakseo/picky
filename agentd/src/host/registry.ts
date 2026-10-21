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
  primary: PrimaryEntrySchema.omit({ role: true }).optional(),
  children: z.array(ChildEntrySchema.omit({ role: true })),
  /** Last generation handed out per session; never reset, so a generation names one spawn forever. */
  generations: z.record(z.string(), PositiveInt),
});

export interface RegistryState {
  hostPid: number;
  parentPid?: number | undefined;
  primary?: Omit<PrimaryEntry, "role"> | undefined;
  children: Array<Omit<ChildEntry, "role">>;
  generations: Record<string, number>;
}

export const REGISTRY_DIRECTORY = "Host";
export const REGISTRY_FILE = "daemons.json";

export function registryPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, REGISTRY_FILE);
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
