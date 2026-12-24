/**
 * A native program Picky keeps itself: its file name, and one stable path for the newest of several versions.
 *
 * Windows differs twice. A program is a `.exe`, and a symbolic link needs Developer Mode or an administrator, so the stable path is a hard
 * link there, or a copy where the file system has none. And a program that is running cannot be replaced or deleted, only renamed.
 */
import { randomUUID } from "node:crypto";
import { copyFile, link as hardLink, mkdir, readdir, rename, rm, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { renameWithRetry } from "./atomic-file.js";

export function nativeProgramName(name: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? `${name}.exe` : name;
}

/** Whether a program's file can be deleted while the program runs. */
export function deletesRunningPrograms(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

/** Makes `link` start `target`, in place of what it started before, also while that is running. Creates the link's folder. */
export async function linkProgram(target: string, link: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const folder = path.dirname(link);
  await mkdir(folder, { recursive: true });
  const pending = `${link}.${randomUUID()}`;
  if (platform !== "win32") {
    await symlink(path.relative(folder, target), pending);
    await rename(pending, link);
    return;
  }
  await removeAsides(link);
  if (await isSameFile(target, link)) return;
  await hardLink(target, pending).catch(() => copyFile(target, pending));
  try {
    await renameWithRetry(pending, link, { platform }).catch(() => replaceRunning(pending, link));
  } catch (error) {
    await rm(pending, { force: true }).catch(() => undefined);
    throw error;
  }
}

const ASIDE_SUFFIX = ".old";

/** The running program keeps its file under another name, which the next `linkProgram` after its end removes. */
async function replaceRunning(pending: string, link: string): Promise<void> {
  const aside = `${link}.${randomUUID()}${ASIDE_SUFFIX}`;
  await rename(link, aside);
  try {
    await rename(pending, link);
  } catch (error) {
    await rename(aside, link).catch(() => undefined);
    throw error;
  }
}

async function removeAsides(link: string): Promise<void> {
  const folder = path.dirname(link);
  const prefix = `${path.basename(link)}.`;
  for (const name of await readdir(folder)) {
    // Still running: it stays until a later call.
    if (name.startsWith(prefix) && name.endsWith(ASIDE_SUFFIX)) await rm(path.join(folder, name), { force: true }).catch(() => undefined);
  }
}

/** The same hard-linked file, or a copy: copying keeps the size and the modification time. */
async function isSameFile(target: string, link: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([stat(target, { bigint: true }), stat(link, { bigint: true })]);
    return (a.dev === b.dev && a.ino === b.ino) || (a.size === b.size && a.mtimeNs === b.mtimeNs);
  } catch {
    return false;
  }
}
