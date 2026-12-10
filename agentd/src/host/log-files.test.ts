import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HostLogFiles, logsDir, rotateLogFile } from "./log-files.js";

describe("a background Host's log files", () => {
  it("rotates by copying and truncating, keeping the descriptor that writes to the live path", () => {
    const dir = mkdtempSync(join(tmpdir(), "picky-host-logs-"));
    const files = HostLogFiles.open(dir, { maxSize: 5, maxRotations: 2 });
    const live = join(logsDir(dir), "agentd.stdout.log");
    writeFileSync(files.stdout, "first line\n");
    files.rotateIfNeeded();
    writeFileSync(files.stdout, "second\n");
    files.rotateIfNeeded();
    writeFileSync(files.stdout, "third\n");
    expect(readFileSync(live, "utf8")).toBe("third\n");
    expect(readFileSync(`${live}.1`, "utf8")).toBe("second\n");
    expect(readFileSync(`${live}.2`, "utf8")).toBe("first line\n");
    files.close();
  });

  it("drops the oldest copy beyond the count", () => {
    const dir = mkdtempSync(join(tmpdir(), "picky-host-logs-"));
    const file = join(dir, "x.log");
    for (const text of ["aaaa", "bbbb", "cccc"]) {
      writeFileSync(file, text);
      expect(rotateLogFile(file, 4, 1)).toBe(true);
    }
    expect(readFileSync(`${file}.1`, "utf8")).toBe("cccc");
    expect(existsSync(`${file}.2`)).toBe(false);
  });
});
