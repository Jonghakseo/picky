import { closeSync, openSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseReadyFd, reportReadyOnFd } from "./ready-fd.js";

describe("ready fd", () => {
  it("accepts only an fd past the standard streams", () => {
    expect(parseReadyFd("3")).toBe(3);
    expect(parseReadyFd(" 7 ")).toBe(7);
    for (const value of [undefined, "", "0", "1", "2", "-1", "3x", "abc"]) expect(parseReadyFd(value)).toBeUndefined();
  });

  it("writes the ready line to the fd and closes it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "picky-ready-fd-"));
    try {
      const file = path.join(dir, "ready");
      const fd = openSync(file, "w");
      reportReadyOnFd(fd, "picky-agentd listening on 127.0.0.1:5000");
      expect(readFileSync(file, "utf8")).toBe("picky-agentd listening on 127.0.0.1:5000\n");
      // Closed by the call: closing again fails.
      expect(() => closeSync(fd)).toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not throw when the fd is not open", () => {
    expect(() => reportReadyOnFd(987_654, "x")).not.toThrow();
  });
});
