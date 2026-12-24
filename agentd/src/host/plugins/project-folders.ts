import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { expandHome, folderKey, normalizeFolder } from "../../platform/paths.js";

/** Which project folders the folder-only list offers (`PickyHubPluginsPage.folderChoices`, `PickyProjectResourceProbe`). */

const MOST_FOLDERS = 8;
const MOST_PARENTS = 12;
const OWN_FILES = ["extensions", "skills", "settings.json"];

const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);
const isFolder = (file: string): Promise<boolean> => stat(file).then((found) => found.isDirectory(), () => false);

/** Pi also finds `.agents/skills` in the folders above, up to the repository. The home folder's copy is the user's own. */
export async function hasProjectResources(folder: string, home: string = homedir()): Promise<boolean> {
  const root = normalizeFolder(folder);
  for (const file of OWN_FILES) if (await exists(path.join(root, ".pi", file))) return true;
  for (let [at, step] = [root, 0]; step < MOST_PARENTS; step += 1) {
    const above = path.dirname(at);
    // Its own parent is the root of a drive or of a network share.
    if (folderKey(at) === folderKey(home) || above === at) return false;
    if (await exists(path.join(at, ".agents", "skills"))) return true;
    if (await exists(path.join(at, ".git"))) return false;
    at = above;
  }
  return false;
}

/** The folders of `candidates`, in that order, that exist and add their own Pi resources. */
export async function projectFolders(candidates: readonly string[], home: string = homedir()): Promise<string[]> {
  const [folders, seen] = [[] as string[], new Set<string>()];
  for (const candidate of candidates) {
    if (candidate === "") continue;
    const folder = normalizeFolder(expandHome(candidate, home));
    if (seen.has(folderKey(folder))) continue;
    seen.add(folderKey(folder));
    if (!path.isAbsolute(folder) || !(await isFolder(folder)) || !(await hasProjectResources(folder, home))) continue;
    folders.push(folder);
    if (folders.length === MOST_FOLDERS) break;
  }
  return folders;
}
