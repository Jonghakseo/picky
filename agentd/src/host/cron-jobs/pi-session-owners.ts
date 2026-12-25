import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { folderKey } from "../../platform/paths.js";

/** Whose conversation a Pi session is: a Pickle's, or the main agent's current one. */
export type PiSessionOwner = { kind: "pickle"; sessionId: string; archived: boolean } | { kind: "main" };

interface StoredOwner {
  stamp: string;
  owner?: { sessionId: string; piSessionFile: string; archived: boolean };
}

/**
 * Finds the Pickle that keeps a Pi session, from the sessions' own files (`sessions/<id>/<id>.json`, `sessions/<id>.json`) and the main
 * agent's (`picky.json`). A file is read again only after it changed.
 */
export class PiSessionOwners {
  private readonly files = new Map<string, StoredOwner>();

  constructor(private readonly appSupportDir: string) {}

  /** Resolves each session; several at once share one look at the folder. */
  async lookup(): Promise<(session: { id?: string | undefined; file?: string | undefined }) => PiSessionOwner | undefined> {
    const [pickles, main] = await Promise.all([this.pickles(), readJson(path.join(this.appSupportDir, "picky.json"))]);
    const mainFile = typeof main?.sessionFilePath === "string" ? main.sessionFilePath : undefined;
    return ({ id, file }) => {
      const belongs = (candidate: string): boolean => (file !== undefined && folderKey(candidate) === folderKey(file)) || (id !== undefined && id !== "" && piSessionIdOf(candidate) === id);
      const pickle = pickles.find((candidate) => belongs(candidate.piSessionFile));
      if (pickle) return { kind: "pickle", sessionId: pickle.sessionId, archived: pickle.archived };
      return mainFile !== undefined && belongs(mainFile) ? { kind: "main" } : undefined;
    };
  }

  private async pickles(): Promise<NonNullable<StoredOwner["owner"]>[]> {
    const root = path.join(this.appSupportDir, "sessions");
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const paths = entries.flatMap((entry) => (entry.isDirectory() ? [path.join(root, entry.name, `${entry.name}.json`)] : entry.name.endsWith(".json") ? [path.join(root, entry.name)] : []));
    for (const known of this.files.keys()) if (!paths.includes(known)) this.files.delete(known);
    const found: NonNullable<StoredOwner["owner"]>[] = [];
    for (const file of paths) {
      const info = await stat(file).catch(() => undefined);
      if (!info) continue;
      const stamp = `${info.mtimeMs}:${info.size}`;
      let stored = this.files.get(file);
      if (stored?.stamp !== stamp) {
        const session = await readJson(file);
        const isPickle = typeof session?.id === "string" && typeof session.piSessionFilePath === "string";
        stored = { stamp, ...(isPickle ? { owner: { sessionId: session.id as string, piSessionFile: session.piSessionFilePath as string, archived: session.archived === true } } : {}) };
        this.files.set(file, stored);
      }
      if (stored.owner) found.push(stored.owner);
    }
    return found;
  }
}

/** Pi names a session file `<timestamp>_<session id>.jsonl`. */
export function piSessionIdOf(file: string): string | undefined {
  const name = path.win32.basename(file).replace(/\.[^.]*$/, "");
  const separator = name.lastIndexOf("_");
  return separator === -1 ? undefined : name.slice(separator + 1) || undefined;
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
