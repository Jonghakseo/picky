import { createHash } from "node:crypto";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

/**
 * The files of a skill or extension folder, and the fingerprint that names their content. The fingerprint is the one the Mac app writes into
 * its installs, byte for byte, so either side recognizes a copy the other made: SHA-256 over each path (with `/`), NUL, content, NUL.
 */
export interface PluginFile {
  /** With `/` on every system. */
  path: string;
  data: Buffer;
}

export type PluginFilesKind = "skill" | "extension";

export const INSTALL_METADATA_FILE: Readonly<Record<PluginFilesKind, string>> = { skill: ".picky-skill-install.json", extension: ".picky-extension-install.json" };
/** Skills are small. A folder with more than this is not verified rather than read into memory. */
const MOST_SKILL_BYTES = 16 * 1024 * 1024;

/**
 * Undefined when the folder cannot be verified: something in it is unreadable, or, in a skill, a link (on Windows also a junction), another
 * special file, or too much. An extension's links are left out instead.
 */
export async function readPluginFiles(root: string, kind: PluginFilesKind): Promise<PluginFile[] | undefined> {
  const files: PluginFile[] = [];
  let remaining = kind === "skill" ? MOST_SKILL_BYTES : Number.POSITIVE_INFINITY;
  const readFolder = async (folder: string, prefix: string): Promise<boolean> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const [file, name] = [path.join(folder, entry.name), prefix + entry.name];
      // AppleDouble companions, which macOS leaves out of a folder's listing.
      if (entry.name.startsWith("._")) continue;
      if (entry.isDirectory()) {
        if (!(await readFolder(file, `${name}/`))) return false;
        continue;
      }
      if (!entry.isFile()) {
        if (kind === "skill") return false;
        continue;
      }
      if (kind === "skill" ? name === INSTALL_METADATA_FILE.skill || entry.name === ".DS_Store" : entry.name === INSTALL_METADATA_FILE.extension) continue;
      if ((await stat(file)).size > remaining) return false;
      const data = await readFile(file);
      if (data.length > remaining) return false;
      remaining -= data.length;
      files.push({ path: name, data });
    }
    return true;
  };
  try {
    if (!(await lstat(root)).isDirectory() || !(await readFolder(root, ""))) return undefined;
  } catch {
    return undefined;
  }
  return files.sort((one, other) => compareSwiftStrings(one.path, other.path));
}

export function fingerprintOf(files: readonly PluginFile[]): string {
  const hash = createHash("sha256");
  for (const file of files) hash.update(file.path, "utf8").update("\0").update(file.data).update("\0");
  return hash.digest("hex");
}

export async function readFingerprint(root: string, kind: PluginFilesKind): Promise<string | undefined> {
  const files = await readPluginFiles(root, kind);
  return files && fingerprintOf(files);
}

/** The order of `<` on Swift strings: by Unicode scalar of the composed form. JavaScript's own order is by UTF-16 unit. */
export function compareSwiftStrings(one: string, other: string): number {
  return Buffer.compare(Buffer.from(one.normalize("NFC"), "utf8"), Buffer.from(other.normalize("NFC"), "utf8"));
}
