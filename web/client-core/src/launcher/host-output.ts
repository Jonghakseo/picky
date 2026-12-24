/** What the Host's own output says about it. */
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { parseHostAlreadyRunningLine, type HostHolder } from "@src/host/lifetime";
import { AGENTD_STDERR_LOG, AGENTD_STDOUT_LOG, logsDir, MAX_LOG_FILE_SIZE, MAX_LOG_ROTATIONS, rotateLogFile } from "@src/host/log-files";
import { UNSUPPORTED_NODE_TOKEN } from "@src/node-version-guard";

/** A flood without a line end (P21-049). */
const MAX_LINE_BYTES = 1024 * 1024;
const MAX_KEPT_ERRORS = 32 * 1024;
const LISTENING = /^picky-host listening on 127\.0\.0\.1:(\d+)$/;

export interface HostDiagnosis {
  holder?: HostHolder;
  /** Its port belongs to another program, or to Windows itself. */
  portTaken?: number;
  portReserved?: number;
  nodeTooOld?: { installed: string; required: string };
}

/** The output of one run. */
export class HostOutput {
  private line: Buffer = Buffer.alloc(0);
  private errors = "";

  constructor(private readonly onListening: (port: number) => void) {}

  read(stream: "stdout" | "stderr", chunk: Buffer): void {
    if (stream === "stderr") {
      this.errors = (this.errors + chunk.toString("utf8")).slice(-MAX_KEPT_ERRORS);
      return;
    }
    this.line = Buffer.concat([this.line, chunk]);
    for (let end = this.line.indexOf(10); end !== -1; end = this.line.indexOf(10)) {
      const port = LISTENING.exec(this.line.subarray(0, end).toString("utf8").trimEnd())?.[1];
      this.line = this.line.subarray(end + 1);
      if (port) this.onListening(Number(port));
    }
    if (this.line.length > MAX_LINE_BYTES) this.line = Buffer.alloc(0);
  }

  diagnosis(): HostDiagnosis {
    const lines = this.errors.split(/\r?\n/);
    const holder = lines.map(parseHostAlreadyRunningLine).find((found) => found !== undefined);
    const port = (code: string): number | undefined => {
      const found = new RegExp(`${code}[^\\n]*127\\.0\\.0\\.1:(\\d+)`).exec(this.errors)?.[1];
      return found === undefined ? undefined : Number(found);
    };
    const node = lines.find((line) => line.startsWith(UNSUPPORTED_NODE_TOKEN))?.split(":");
    const [portTaken, portReserved] = [port("EADDRINUSE"), port("EACCES")];
    return {
      ...(holder ? { holder } : {}),
      ...(portTaken === undefined ? {} : { portTaken }),
      ...(portReserved === undefined ? {} : { portReserved }),
      ...(node ? { nodeTooOld: { installed: node[1] ?? "unknown", required: (node[2] ?? "").replace("required=", "") } } : {}),
    };
  }
}

/** `Logs/agentd.stdout.log` and `agentd.stderr.log`, where every client of the Host looks for them. */
export class HostLogs {
  private readonly files = new Map<"stdout" | "stderr", { path: string; fd: number; written: number }>();

  constructor(private readonly supportDir: string) {}

  /** Never throws: a full disk must not stop the Host. */
  write(stream: "stdout" | "stderr", chunk: Buffer): void {
    try {
      const file = this.files.get(stream) ?? this.open(stream);
      writeSync(file.fd, chunk);
      file.written += chunk.length;
      if (file.written < MAX_LOG_FILE_SIZE / 50) return;
      file.written = 0;
      rotateLogFile(file.path, MAX_LOG_FILE_SIZE, MAX_LOG_ROTATIONS, file.fd);
    } catch {
      // The next chunk tries again.
    }
  }

  close(): void {
    for (const { fd } of this.files.values()) closeSync(fd);
    this.files.clear();
  }

  private open(stream: "stdout" | "stderr"): { path: string; fd: number; written: number } {
    mkdirSync(logsDir(this.supportDir), { recursive: true });
    const path = join(logsDir(this.supportDir), stream === "stdout" ? AGENTD_STDOUT_LOG : AGENTD_STDERR_LOG);
    rotateLogFile(path, MAX_LOG_FILE_SIZE, MAX_LOG_ROTATIONS);
    const file = { path, fd: openSync(path, "a", 0o600), written: 0 };
    this.files.set(stream, file);
    return file;
  }
}
