/** `<support folder>/GeneratedReports`: the Markdown copies of reports the user wanted as a file, for 30 days (PickyGeneratedReportsPruner.swift). */
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@src/platform/atomic-file";
import { errorMessage, type Log } from "../log";

const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** What `reportFileName` of web/ui makes: one file of this folder, and no hidden one. */
export const REPORT_FILE_NAME = /^[A-Za-z0-9][\w.-]{0,150}\.md$/;

export const reportsFolder = (supportDir: string): string => join(supportDir, "GeneratedReports");

export async function writeReport(supportDir: string, fileName: string, markdown: string): Promise<string> {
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
