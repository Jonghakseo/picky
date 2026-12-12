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

/** A folder pin or unpin the sheet sent: where focus goes once the Host's new lists show it. */
export interface PendingPin {
  path: string;
  /** True for a pin, false for an unpin. */
  pinned: boolean;
}

/**
 * The folder whose pin button should take focus now, or undefined while the lists do not show the change yet. A pinned or
 * unpinned folder moves to another section, where its row (and the button that had focus) is drawn anew; the command's answer
 * and the new lists arrive in either order, so only the lists say when the new row exists.
 */
export function pinFocusTarget(pending: PendingPin | undefined, folders: RemoteFolders): string | undefined {
  if (!pending) return undefined;
  return folderSections(folders).pinned.includes(pending.path) === pending.pinned ? pending.path : undefined;
}
