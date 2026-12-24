/** Which project folders the folder-only list offers (`PickyHubPluginsPage.folderChoices`, `PickyProjectResourceProbe`). Runs where the files are. */
import { parentOf } from "../shared/text";

export interface FolderProbe {
  home: string;
  exists(path: string): boolean;
}

const MOST_FOLDERS = 8;
const MOST_PARENTS = 12;
const OWN_FILES = [".pi/extensions", ".pi/skills", ".pi/settings.json"];

/** Pi also finds `.agents/skills` in the folders above, up to the repository. The home folder's copy is the user's own. */
export function hasProjectResources(folder: string, { home, exists }: FolderProbe): boolean {
  if (OWN_FILES.some((file) => exists(`${folder}/${file}`))) return true;
  for (let [at, step] = [folder, 0]; step < MOST_PARENTS; step += 1) {
    const above = parentOf(at);
    if (at === home || above === "" || above === at) return false;
    if (exists(`${at}/.agents/skills`)) return true;
    if (exists(`${at}/.git`)) return false;
    at = above;
  }
  return false;
}

/** The default folder, then the pinned and the recent ones. */
export function projectFolders(defaultFolder: string, pinned: readonly string[], recent: readonly string[], probe: FolderProbe): string[] {
  const paths = [defaultFolder, ...pinned, ...recent].filter(Boolean).map((path) => path.replace(/^~(?=[\\/]|$)/, probe.home).replace(/(?<=.)[\\/]+$/, ""));
  return [...new Set(paths)].filter((path) => probe.exists(path) && hasProjectResources(path, probe)).slice(0, MOST_FOLDERS);
}
