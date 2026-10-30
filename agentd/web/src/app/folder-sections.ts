/**
 * The New Pickle sheet's folder sections, matching the Mac picker: pinned folders, then up to three frequent folders, then
 * recent folders not already shown. Each folder appears once.
 */
import type { RemoteFolders } from "../../../src/remote/protocol";

export const MAX_FREQUENT_FOLDERS = 3;

export interface FolderSections {
  pinned: string[];
  frequent: string[];
  recent: string[];
}

export function folderSections(folders: RemoteFolders): FolderSections {
  const pinned = [...new Set(folders.pinned)];
  const frequent = [...new Set(folders.frequent ?? [])].filter((path) => !pinned.includes(path)).slice(0, MAX_FREQUENT_FOLDERS);
  const shown = new Set([...pinned, ...frequent]);
  const recent = [...new Set(folders.recent)].filter((path) => !shown.has(path));
  return { pinned, frequent, recent };
}
