import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { nodeLauncherCommand } from "../platform/node-launcher.js";
import { execFile } from "../platform/spawn.js";
import { exposeInternalPickyCli, installInternalPickyCli } from "./internal-picky-cli.js";

describe("internal Picky CLI installer", () => {
  it("lets a child resolve the existing wrapper without rewriting it or inheriting caller identity", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-child-cli-"));
    const bin = join(root, "bin");
    await mkdir(bin);
    const wrapper = join(bin, "picky");
    await writeFile(wrapper, "primary-owned wrapper");
    const env: NodeJS.ProcessEnv = { PATH: `/usr/bin${delimiter}${bin}${delimiter}/bin` };
    exposeInternalPickyCli(root, env);
    exposeInternalPickyCli(root, env);
    expect(env.PATH?.split(delimiter)).toEqual([bin, "/usr/bin", "/bin"]);
    expect(await readFile(wrapper, "utf8")).toBe("primary-owned wrapper");
    expect(env).not.toHaveProperty("PICKY_CLI_CONTEXT");
  });

  // The text of the shell wrapper; Windows runs its launcher instead (below, and `platform/node-launcher.test.ts`).
  it.skipIf(process.platform === "win32")("installs a caller-tagged compiled CLI wrapper and prepends it to PATH", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-internal-cli-"));
    const appSupportDir = join(root, "Application Support", "Picky's Test");
    const applicationDir = join(root, "dist", "application");
    await mkdir(applicationDir, { recursive: true });
    await writeFile(join(root, "dist", "cli.js"), "// fixture", "utf8");
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin" };

    const wrapper = await installInternalPickyCli({
      appSupportDir,
      env,
      execPath: "/bundled/node",
      execArgv: ["--inspect"],
      moduleUrl: pathToFileURL(join(applicationDir, "internal-picky-cli.js")).href,
    });

    const script = await readFile(wrapper, "utf8");
    // The wrapper is shared by every session hosted in the primary daemon, so it
    // must stay caller-neutral: main-agent identity is claimed per invocation via
    // --from-main, never via ambient environment.
    expect(script).not.toContain("PICKY_CLI_CALLER");
    expect(script).toContain("PICKY_APP_SUPPORT_DIR='/");
    expect(script).toContain("Picky'\\''s Test'");
    expect(script).toContain("exec '/bundled/node' '");
    expect(script).toContain("/dist/cli.js' \"$@\"");
    expect(script).not.toContain("--inspect");
    expect(env.PATH?.split(delimiter)[0]).toBe(join(appSupportDir, "bin"));
  });

  it.skipIf(process.platform === "win32")("reuses the current tsx loader arguments for source development", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-internal-cli-source-"));
    const applicationDir = join(root, "src", "application");
    await mkdir(applicationDir, { recursive: true });
    await writeFile(join(root, "src", "cli.ts"), "// fixture", "utf8");

    const wrapper = await installInternalPickyCli({
      appSupportDir: join(root, "support"),
      env: { PATH: "/usr/bin" },
      execPath: "/usr/bin/node",
      execArgv: ["--import", "/repo/node_modules/tsx/dist/loader.mjs"],
      moduleUrl: pathToFileURL(join(applicationDir, "internal-picky-cli.ts")).href,
    });

    const script = await readFile(wrapper, "utf8");
    expect(script).toContain("'--import' '/repo/node_modules/tsx/dist/loader.mjs'");
    expect(script).toContain("/src/cli.ts' \"$@\"");
  });

  it("installs a Windows launcher that brings the app-support folder and the arguments to the CLI", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-internal-cli-windows-"));
    const appSupportDir = join(root, "피클's support");
    const applicationDir = join(root, "dist", "application");
    await mkdir(applicationDir, { recursive: true });
    await writeFile(join(root, "dist", "package.json"), '{"type":"module"}');
    await writeFile(join(root, "dist", "cli.js"), "console.log(JSON.stringify({ args: process.argv.slice(2), support: process.env.PICKY_APP_SUPPORT_DIR, caller: process.env.PICKY_CLI_CALLER }));");

    const wrapper = await installInternalPickyCli({
      appSupportDir, env: {}, execPath: process.execPath, execArgv: ["--inspect"], platform: "win32",
      moduleUrl: pathToFileURL(join(applicationDir, "internal-picky-cli.js")).href,
    });

    expect(wrapper).toBe(join(appSupportDir, "bin", "picky.cmd"));
    const [node, ...args] = nodeLauncherCommand(wrapper)!;
    expect(args).not.toContain("--inspect");
    const { stdout } = await promisify(execFile)(node!, [...args, "submit", "/compact"]);
    expect(JSON.parse(stdout)).toEqual({ args: ["submit", "/compact"], support: appSupportDir });
  });

  it("puts the CLI's folder first on the one PATH a Windows environment has", () => {
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows;C:\\Support\\BIN" };
    exposeInternalPickyCli("C:\\Support", env, "win32");
    expect(Object.keys(env)).toEqual(["PATH"]);
    expect(env.PATH?.split(";").slice(1)).toContain("C:\\Windows");
  });
});
