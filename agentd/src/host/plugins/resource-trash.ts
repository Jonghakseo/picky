import { stat } from "node:fs/promises";
import { folderKey, pathFor, resolveBelow, toForwardSlashes } from "../../platform/paths.js";
import { moveToTrash } from "../../platform/trash.js";
import { PluginCatalogError } from "./bundled-plugins.js";

/** Pi's resource folders are always called this. */
const ROOT_NAMES: ReadonlySet<string> = new Set(["skills", "extensions"]);

/**
 * Whether a path is an entry directly inside a folder of Pi resources, by its text (`PickyDuplicateResourceTrash.validate`). The daemon only
 * reports such paths; this is checked again so that a malformed one cannot send the folder itself, or the home folder, away.
 */
export function isResourceEntry(file: string, platform: NodeJS.Platform = process.platform): boolean {
  const flavor = pathFor(platform);
  if (!flavor.isAbsolute(file)) return false;
  const parts = toForwardSlashes(file.slice(flavor.parse(file).root.length), platform).replace(/\/$/, "").split("/");
  if (parts.length < 2 || parts.some((part) => part === "" || part === "." || part === "..")) return false;
  const [parent, name] = parts.slice(-2).map((part) => folderKey(part, platform)) as [string, string];
  return ROOT_NAMES.has(parent) && !ROOT_NAMES.has(name) && resolveBelow(flavor.dirname(file), flavor.basename(file), platform) !== undefined;
}

export async function trashResource(file: string, move: (file: string) => Promise<void> = moveToTrash): Promise<void> {
  if (!isResourceEntry(file)) throw new PluginCatalogError("pluginTrashRefused", `Refusing to move ${file} because it is not a skill or extension entry.`);
  if (!(await stat(file).then(() => true, () => false))) throw new PluginCatalogError("pluginTrashMissing", `${file} no longer exists.`);
  try {
    await move(file);
  } catch (error) {
    throw new PluginCatalogError("pluginTrashFailed", error instanceof Error ? error.message : String(error));
  }
}
