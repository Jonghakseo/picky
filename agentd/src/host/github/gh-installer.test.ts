import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GhInstaller, GhInstallError, type GhDownloader, type GhInstallProgress } from "./gh-installer.js";
import { ghBinaryPath, ghLinkPath, ghToolsRoot } from "./gh-paths.js";
import type { CommandRunner } from "./gh-process.js";

const VERSION = "9.9.9";
const ZIP_BYTES = Buffer.from("not really a zip, only bytes the checksum is taken over");
const ZIP_SHA = createHash("sha256").update(ZIP_BYTES).digest("hex");
const TEAM = "TEAM123456";

let appSupport: string;
beforeEach(async () => {
  appSupport = await mkdtemp(path.join(tmpdir(), "picky-gh-install-"));
});
afterEach(async () => {
  await rm(appSupport, { recursive: true, force: true });
});

interface Fakes {
  downloads: string[];
  commands: string[];
  verifyExit: number;
  team: string;
  /** What the binary's certificate chain is, as `codesign -R` would find it. */
  chain: "apple" | "selfSigned";
  /** The arguments of the `codesign --verify` run. */
  verifyArgs: string[];
}

/** The network and the macOS tools, faked: the download writes fixed bytes, `ditto` lays out the release folder, `codesign` answers as told. */
function fakes(overrides: Partial<Fakes> = {}): { state: Fakes; download: GhDownloader; run: CommandRunner } {
  const state: Fakes = { downloads: [], commands: [], verifyExit: 0, team: TEAM, chain: "apple", verifyArgs: [], ...overrides };
  const download: GhDownloader = async (url, destination, options) => {
    state.downloads.push(url);
    options.onProgress(10, ZIP_BYTES.length);
    await writeFile(destination, ZIP_BYTES);
    options.onProgress(ZIP_BYTES.length, ZIP_BYTES.length);
  };
  const run: CommandRunner = async (command, args) => {
    state.commands.push(`${path.basename(command)} ${args[0]}`);
    if (command.endsWith("ditto")) {
      const destination = args.at(-1) as string;
      await mkdir(path.join(destination, `gh_${VERSION}_macOS_arm64`, "bin"), { recursive: true });
      await writeFile(path.join(destination, `gh_${VERSION}_macOS_arm64`, "bin", "gh"), "#!/bin/sh\necho gh\n");
      return { exitCode: 0, stdout: "", stderr: "", failed: false };
    }
    if (args[0] === "--verify") {
      state.verifyArgs = [...args];
      // `-R=<requirement>`: it holds only for Apple's chain with GitHub's unit, as `codesign` decides.
      const requirement = args.find((arg) => arg.startsWith("-R="))?.slice(3);
      const holds = requirement === undefined || (state.chain === "apple" && requirement.includes("anchor apple generic") && requirement.includes(`subject.OU] = "${TEAM}"`));
      return { exitCode: holds ? state.verifyExit : 3, stdout: "", stderr: "", failed: false };
    }
    return { exitCode: 0, stdout: "", stderr: `Executable=/x/gh\nTeamIdentifier=${state.team}\n`, failed: false };
  };
  return { state, download, run };
}

const installer = (f: ReturnType<typeof fakes>, extra: { platform?: NodeJS.Platform } = {}) =>
  new GhInstaller({ appSupportDir: appSupport, download: f.download, run: f.run, platform: extra.platform ?? "darwin", arch: "arm64", version: VERSION, sha256: { arm64: ZIP_SHA, amd64: "0".repeat(64) }, teamIdentifier: TEAM });

const leftovers = async (): Promise<string[]> => (await readdir(ghToolsRoot(appSupport)).catch(() => [])).filter((name) => name !== VERSION);

describe("installing gh", () => {
  it("downloads the pinned release, checks it, puts it in place, and links it for the runtimes", async () => {
    const f = fakes();
    const progress: GhInstallProgress[] = [];
    const result = await installer(f).install({ onProgress: (entry) => progress.push(entry) });

    expect(f.state.downloads).toEqual([`https://github.com/cli/cli/releases/download/v${VERSION}/gh_${VERSION}_macOS_arm64.zip`]);
    expect(result).toEqual({ version: VERSION, binaryPath: ghBinaryPath(appSupport, VERSION) });
    expect(await readFile(result.binaryPath, "utf8")).toContain("echo gh");
    expect(await realpath(ghLinkPath(appSupport))).toBe(await realpath(result.binaryPath));
    expect(await leftovers()).toEqual([]);
    expect(f.state.commands).toEqual(["ditto -x", "codesign --verify", "codesign -dv"]);
    expect([...new Set(progress.map((entry) => entry.phase))]).toEqual(["downloading", "verifying", "installing"]);
    expect(progress.filter((entry) => entry.phase === "downloading").at(-1)).toMatchObject({ receivedBytes: ZIP_BYTES.length, totalBytes: ZIP_BYTES.length });
  });

  it("replaces an older copy of Picky's own", async () => {
    await mkdir(path.dirname(ghBinaryPath(appSupport, "2.0.0")), { recursive: true });
    await writeFile(ghBinaryPath(appSupport, "2.0.0"), "old");
    await installer(fakes()).install({});
    expect(await readdir(ghToolsRoot(appSupport))).toEqual([VERSION]);
  });

  it("refuses a download whose checksum is not the pinned one, and unpacks nothing", async () => {
    const f = fakes();
    const wrong = new GhInstaller({ appSupportDir: appSupport, download: f.download, run: f.run, platform: "darwin", arch: "arm64", version: VERSION, sha256: { arm64: "f".repeat(64), amd64: "f".repeat(64) }, teamIdentifier: TEAM });
    await expect(wrong.install({})).rejects.toMatchObject({ code: "checksumMismatch" });
    expect(f.state.commands).toEqual([]);
    expect(await leftovers()).toEqual([]);
    expect(await readdir(ghToolsRoot(appSupport))).toEqual([]);
  });

  it("deletes a binary that is not signed by GitHub, and keeps the copy it would have replaced", async () => {
    await mkdir(path.dirname(ghBinaryPath(appSupport, "2.0.0")), { recursive: true });
    await writeFile(ghBinaryPath(appSupport, "2.0.0"), "old");
    const f = fakes({ team: "SOMEONEELSE" });
    await expect(installer(f).install({})).rejects.toMatchObject({ code: "signatureInvalid" });
    expect(await readdir(ghToolsRoot(appSupport))).toEqual(["2.0.0"]);
  });

  it("deletes a binary whose signature claims GitHub's Team ID but does not chain to Apple, such as a self-signed certificate with the same unit", async () => {
    const f = fakes({ chain: "selfSigned" });
    await expect(installer(f).install({})).rejects.toMatchObject({ code: "signatureInvalid" });
    expect(f.state.verifyArgs).toContain(`-R=anchor apple generic and certificate leaf[subject.OU] = "${TEAM}"`);
    expect(f.state.verifyArgs).toContain("--strict");
    expect(await readdir(ghToolsRoot(appSupport))).toEqual([]);
  });

  it("deletes a binary codesign rejects", async () => {
    const f = fakes({ verifyExit: 1 });
    await expect(installer(f).install({})).rejects.toMatchObject({ code: "signatureInvalid" });
    expect(f.state.commands).not.toContain("codesign -dv");
    expect(await readdir(ghToolsRoot(appSupport))).toEqual([]);
  });

  it("reports a failed download as such and leaves nothing behind", async () => {
    const f = fakes();
    const broken = new GhInstaller({ appSupportDir: appSupport, download: async () => { throw new Error("offline"); }, run: f.run, platform: "darwin", arch: "arm64", version: VERSION, sha256: { arm64: ZIP_SHA, amd64: ZIP_SHA }, teamIdentifier: TEAM });
    await expect(broken.install({})).rejects.toMatchObject({ code: "downloadFailed", message: expect.stringContaining("offline") });
    expect(await readdir(ghToolsRoot(appSupport))).toEqual([]);
  });

  it("stops when cancelled during the download, and leaves nothing behind", async () => {
    const controller = new AbortController();
    const f = fakes();
    const waiting = new GhInstaller({
      appSupportDir: appSupport,
      download: (_url, _destination, options) => new Promise<void>((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        controller.abort();
      }),
      run: f.run,
      platform: "darwin",
      arch: "arm64",
      version: VERSION,
      sha256: { arm64: ZIP_SHA, amd64: ZIP_SHA },
      teamIdentifier: TEAM,
    });
    const failure = await waiting.install({ signal: controller.signal }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GhInstallError);
    expect((failure as GhInstallError).code).toBe("cancelled");
    expect(await readdir(ghToolsRoot(appSupport))).toEqual([]);
  });

  it("downloads for macOS only", async () => {
    await expect(installer(fakes(), { platform: "linux" }).install({})).rejects.toMatchObject({ code: "unsupportedPlatform" });
  });
});
