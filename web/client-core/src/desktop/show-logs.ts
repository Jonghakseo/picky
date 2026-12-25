/** "Show logs" on the service's notice (`performDaemonHealthAction`): the Host's error log selected in the file manager, or the folder while there is no log. */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { AGENTD_STDERR_LOG, logsDir } from "@src/host/log-files";
import type { ShellPort } from "../shell/port";

export function showLogs(shell: Pick<ShellPort, "revealFile" | "openFile">, supportDir: string): Promise<void> {
  const folder = logsDir(supportDir);
  const log = join(folder, AGENTD_STDERR_LOG);
  if (existsSync(log)) return shell.revealFile(log);
  mkdirSync(folder, { recursive: true });
  return shell.openFile(folder);
}
