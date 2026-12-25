/** `<support folder>/GeneratedReports`: a Markdown copy of every report that was opened (`PickySessionReportRouter.persist`), for 30 days (PickyGeneratedReportsPruner.swift). */
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@src/platform/atomic-file";
import { errorMessage, type Log } from "../log";

const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** What `reportFileName` of web/ui makes: one file of this folder, and no hidden one. */
export const REPORT_FILE_NAME = /^[A-Za-z0-9][\w.-]{0,150}\.md$/;

export const reportsFolder = (supportDir: string): string => join(supportDir, "GeneratedReports");

/** A window and the card can ask for the same file at once: one write after another, the newest last. */
const writes = new Map<string, Promise<string>>();

export function writeReport(supportDir: string, fileName: string, markdown: string): Promise<string> {
  const key = join(supportDir, fileName);
  const write = (): Promise<string> => writeNow(supportDir, fileName, markdown);
  const next = (writes.get(key) ?? Promise.resolve("")).then(write, write);
  writes.set(key, next);
  const forget = (): void => { if (writes.get(key) === next) writes.delete(key); };
  next.then(forget, forget);
  return next;
}

async function writeNow(supportDir: string, fileName: string, markdown: string): Promise<string> {
  const folder = reportsFolder(supportDir);
  await mkdir(folder, { recursive: true });
  const file = join(folder, fileName);
  await writeFileAtomic(file, markdown, { temporaryPath: `${file}.${process.pid}.tmp`, mode: 0o600 });
  return file;
}

/** Only Markdown files of the folder itself. One that is open in an editor stays until the next start. */
export async function pruneReports(supportDir: string, log: Log, now = Date.now()): Promise<void> {
  const folder = reportsFolder(supportDir);
  const names = await readdir(folder).catch(() => []);
  for (const name of names) {
    if (name.startsWith(".") || !/\.md$/i.test(name)) continue;
    try {
      const file = join(folder, name);
      const info = await stat(file);
      if (info.isFile() && info.mtimeMs < now - KEPT_MS) await unlink(file);
    } catch (error) {
      log("an old report stays", { name, error: errorMessage(error) });
    }
  }
}
