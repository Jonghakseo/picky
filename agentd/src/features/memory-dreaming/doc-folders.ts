import { stat } from "node:fs/promises";
import type { CleanupGroup } from "./cleanup-plan.js";

export interface DocFolderResolvers {
  projectIdOf: (cwd: string) => Promise<string>;
  repositoryRootOf: (cwd: string) => Promise<string>;
  workingFolders: () => Promise<string[]>;
  /** Read in every pass: the user's Pi folder with its AGENTS.md and skills. */
  globalFolders: readonly string[];
}

/** At most this many recent working folders are checked for a project without a queued compaction. */
const MAX_FOLDERS_TRIED = 30;

/**
 * The folders whose documents a pass may read: the project's checkout (from its compactions, else from a recent
 * Pickle in the same project) and the global folders. A project whose folder is gone gets the global folders only.
 */
export async function docFoldersFor(group: CleanupGroup, resolvers: DocFolderResolvers): Promise<string[]> {
  const folders = [...resolvers.globalFolders];
  if (group.projectId === null) return folders;
  const fromCompactions = [...group.compactions].reverse().flatMap((record) => [record.docRoot, record.cwd].filter((folder): folder is string => !!folder));
  const candidates = [...new Set([...fromCompactions, ...(await resolvers.workingFolders().catch(() => []))])].slice(0, MAX_FOLDERS_TRIED);
  for (const cwd of candidates) {
    if (!(await stat(cwd).catch(() => undefined))?.isDirectory()) continue;
    if ((await resolvers.projectIdOf(cwd).catch(() => undefined)) !== group.projectId) continue;
    return [await resolvers.repositoryRootOf(cwd).catch(() => cwd), ...folders];
  }
  return folders;
}
