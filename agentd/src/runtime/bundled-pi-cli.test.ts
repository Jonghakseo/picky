import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { BUNDLED_PI_BIN_ENV, installBundledPiCli } from "./bundled-pi-cli.js";

// Vitest has no import.meta.resolve, so tests point at the installed SDK CLI directly.
const sdkCli = join(process.cwd(), "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");

const execFileAsync = promisify(execFile);

describe("installBundledPiCli", () => {
  it("writes an executable wrapper that runs the bundled Pi CLI with the given Node", async () => {
    const appSupportDir = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      const env: NodeJS.ProcessEnv = {};
      const wrapper = await installBundledPiCli({ appSupportDir: join(appSupportDir, "with ' quote"), env, cliEntry: sdkCli });

      expect(env[BUNDLED_PI_BIN_ENV]).toBe(wrapper);
      expect((await stat(wrapper)).mode & 0o111).not.toBe(0);
      // Cron runs exactly this: the wrapper path with Pi CLI arguments.
      const { stdout } = await execFileAsync(wrapper, ["--version"]);
      expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    } finally {
      await rm(appSupportDir, { recursive: true, force: true });
    }
  });

  it("rewrites the wrapper in place so the LaunchAgent path survives an app update", async () => {
    const appSupportDir = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      const fakeCli = join(appSupportDir, "cli.js");
      await writeFile(fakeCli, "console.log('new build')\n");
      const first = await installBundledPiCli({ appSupportDir, env: {}, cliEntry: sdkCli });
      const second = await installBundledPiCli({ appSupportDir, env: {}, cliEntry: fakeCli });

      expect(second).toBe(first);
      const { stdout } = await execFileAsync(second, []);
      expect(stdout.trim()).toBe("new build");
    } finally {
      await rm(appSupportDir, { recursive: true, force: true });
    }
  });

  it("fails without writing a wrapper when the CLI entry is missing", async () => {
    const appSupportDir = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      await expect(installBundledPiCli({ appSupportDir, env: {}, cliEntry: join(appSupportDir, "missing.js") })).rejects.toThrow();
      await expect(stat(join(appSupportDir, "bin", "picky-pi"))).rejects.toThrow();
    } finally {
      await rm(appSupportDir, { recursive: true, force: true });
    }
  });
});
