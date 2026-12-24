import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { renameWithRetry } from "../../platform/atomic-file.js";
import { linkProgram } from "../../platform/native-program.js";
import { authenticodeCommand, parseAuthenticode, unzipCommand } from "../../platform/windows-package.js";
import {
  ghArchitectureFor,
  ghDownloadUrl,
  ghPlatformFor,
  ghZipName,
  ghZipRootDirectory,
  GH_RELEASE_BASE_URL,
  GH_TEAM_IDENTIFIER,
  GH_WINDOWS_PUBLISHER,
  PINNED_GH_VERSION,
  pinnedGhZipSha256,
  type GhArchitecture,
  type GhPlatform,
} from "./gh-pins.js";
import { ghBinaryPath, ghLinkPath, ghToolsRoot, ghVersionDirectory } from "./gh-paths.js";
import { compareGhVersions, isGhVersionName } from "./gh-version.js";
import type { CommandRunner } from "./gh-process.js";

/**
 * Downloads the pinned `gh` into the app support folder (docs/github-connector-plan.md 4.2). The zip's SHA256 and the binary's Apple
 * signature (valid, chained to Apple's root, and issued to GitHub's Team ID; on Windows a valid Authenticode signature of GitHub's)
 * must both hold before anything is placed; a copy that fails either is deleted,
 * and an older copy of Picky's own is replaced. Everything is checked and unpacked in a staging folder next to the final one, so
 * a failed or cancelled install leaves no half-installed `gh` behind.
 */

export type GhInstallErrorCode =
  | "unsupportedPlatform"
  | "downloadFailed"
  | "checksumMismatch"
  | "extractFailed"
  | "signatureInvalid"
  | "installFailed"
  | "cancelled";

export class GhInstallError extends Error {
  constructor(readonly code: GhInstallErrorCode, message: string) {
    super(message);
    this.name = "GhInstallError";
  }
}

export type GhInstallPhase = "downloading" | "verifying" | "installing";

export interface GhInstallProgress {
  phase: GhInstallPhase;
  receivedBytes: number;
  totalBytes?: number;
}

export type GhDownloader = (url: string, destination: string, options: { signal?: AbortSignal; onProgress: (receivedBytes: number, totalBytes?: number) => void }) => Promise<void>;

export interface GhInstallerOptions {
  appSupportDir: string;
  download: GhDownloader;
  run: CommandRunner;
  platform?: NodeJS.Platform;
  /** Node's `process.arch`. */
  arch?: string;
  /** For tests: a different pin. */
  version?: string;
  sha256?: Readonly<Record<GhArchitecture, string>>;
  teamIdentifier?: string;
  /** The organization that must have signed `gh.exe`. */
  windowsPublisher?: string;
}

export interface GhInstallResult {
  version: string;
  binaryPath: string;
}

/**
 * The requirement `codesign` checks the binary against: Apple's own chain, and a leaf certificate whose organizational unit is the
 * Team ID. The Team ID alone is only text in the signature, and a self-signed certificate can carry the same unit.
 */
export function teamRequirement(teamIdentifier: string): string {
  if (!/^[A-Z0-9]{10}$/.test(teamIdentifier)) throw new Error("A Team ID is ten letters and digits.");
  return `anchor apple generic and certificate leaf[subject.OU] = "${teamIdentifier}"`;
}

export function parseCodesignTeamIdentifier(output: string): string | undefined {
  return /^TeamIdentifier=(\S+)/m.exec(output)?.[1];
}

export class GhInstaller {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly version: string;
  private readonly sha256: Readonly<Record<GhArchitecture, string>> | undefined;
  private readonly teamIdentifier: string;
  private readonly windowsPublisher: string;

  constructor(private readonly options: GhInstallerOptions) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.version = options.version ?? PINNED_GH_VERSION;
    this.sha256 = options.sha256;
    this.teamIdentifier = options.teamIdentifier ?? GH_TEAM_IDENTIFIER;
    this.windowsPublisher = options.windowsPublisher ?? GH_WINDOWS_PUBLISHER;
  }

  get pinnedVersion(): string {
    return this.version;
  }

  async install(request: { signal?: AbortSignal; onProgress?: (progress: GhInstallProgress) => void }): Promise<GhInstallResult> {
    const { signal } = request;
    const report = request.onProgress ?? (() => {});
    const architecture = ghArchitectureFor(this.arch);
    const platform = ghPlatformFor(this.platform);
    if (platform === undefined || architecture === undefined) {
      throw new GhInstallError("unsupportedPlatform", "Picky downloads gh for macOS and Windows only.");
    }
    const { appSupportDir } = this.options;
    const root = ghToolsRoot(appSupportDir);
    const staging = path.join(root, `.staging-${randomUUID()}`);
    const cancelled = (): GhInstallError => new GhInstallError("cancelled", "The install was cancelled.");
    const checkCancelled = (): void => {
      if (signal?.aborted) throw cancelled();
    };
    try {
      checkCancelled();
      await mkdir(staging, { recursive: true });
      const zipPath = path.join(staging, ghZipName(this.version, architecture, platform));
      report({ phase: "downloading", receivedBytes: 0 });
      try {
        await this.options.download(ghDownloadUrl(this.version, architecture, platform), zipPath, {
          ...(signal ? { signal } : {}),
          onProgress: (receivedBytes, totalBytes) => report({ phase: "downloading", receivedBytes, ...(totalBytes === undefined ? {} : { totalBytes }) }),
        });
      } catch (error) {
        if (signal?.aborted) throw cancelled();
        throw new GhInstallError("downloadFailed", `The download failed: ${describe(error)}`);
      }
      checkCancelled();

      report({ phase: "verifying", receivedBytes: 0 });
      const digest = await sha256Of(zipPath);
      if (digest !== (this.sha256 ?? pinnedGhZipSha256(platform))[architecture]) {
        throw new GhInstallError("checksumMismatch", "The downloaded file does not match the expected checksum.");
      }
      const extracted = path.join(staging, "extracted");
      await mkdir(extracted, { recursive: true });
      const unpack = await this.options.run(...unzipFor(platform, zipPath, extracted), { ...(signal ? { signal } : {}), timeoutMs: 120_000 });
      checkCancelled();
      if (unpack.exitCode !== 0) throw new GhInstallError("extractFailed", "The downloaded file could not be unpacked.");
      const unpacked = path.join(extracted, ghZipRootDirectory(this.version, architecture, platform));
      const binary = path.join(unpacked, "bin", path.basename(ghBinaryPath(appSupportDir, this.version, platform)));
      if (!(await stat(binary).then((entry) => entry.isFile(), () => false))) {
        throw new GhInstallError("extractFailed", "The downloaded file does not hold gh.");
      }
      await chmod(binary, 0o755);
      if (platform === "win32") await this.verifyAuthenticode(binary, signal);
      else await this.verifySignature(binary, signal);
      checkCancelled();

      report({ phase: "installing", receivedBytes: 0 });
      const destination = ghVersionDirectory(appSupportDir, this.version);
      try {
        await rm(destination, { recursive: true, force: true });
        await renameWithRetry(unpacked, destination, { platform });
        await removeOtherVersions(appSupportDir, this.version, platform);
        await ensureGhLink(appSupportDir, platform);
      } catch (error) {
        await rm(destination, { recursive: true, force: true }).catch(() => undefined);
        throw new GhInstallError("installFailed", `gh could not be put in place: ${describe(error)}`);
      }
      return { version: this.version, binaryPath: ghBinaryPath(appSupportDir, this.version, platform) };
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** `codesign --verify --strict` passes against GitHub's requirement (Apple's chain, GitHub's Team ID), and the signature names that Team ID. */
  private async verifySignature(binary: string, signal: AbortSignal | undefined): Promise<void> {
    const options = { ...(signal ? { signal } : {}), timeoutMs: 60_000 };
    const verified = await this.options.run("/usr/bin/codesign", ["--verify", "--strict", `-R=${teamRequirement(this.teamIdentifier)}`, binary], options);
    if (verified.exitCode !== 0) throw new GhInstallError("signatureInvalid", "The downloaded gh has no valid signature from GitHub.");
    const described = await this.options.run("/usr/bin/codesign", ["-dv", "--verbose=4", binary], options);
    const team = parseCodesignTeamIdentifier(`${described.stderr}\n${described.stdout}`);
    if (described.exitCode !== 0 || team !== this.teamIdentifier) {
      throw new GhInstallError("signatureInvalid", "The downloaded gh is not signed by GitHub.");
    }
  }

  /** The signature is intact, chains to a root Windows trusts, and names GitHub as the organization. */
  private async verifyAuthenticode(binary: string, signal: AbortSignal | undefined): Promise<void> {
    const query = authenticodeCommand(binary);
    const checked = await this.options.run(query.command, query.args, { ...(signal ? { signal } : {}), timeoutMs: 60_000, env: query.env });
    const signature = checked.exitCode === 0 ? parseAuthenticode(checked.stdout) : undefined;
    if (!signature?.valid) throw new GhInstallError("signatureInvalid", "The downloaded gh has no valid signature from GitHub.");
    if (signature.organization !== this.windowsPublisher) throw new GhInstallError("signatureInvalid", "The downloaded gh is not signed by GitHub.");
  }
}

function unzipFor(platform: GhPlatform, zip: string, destination: string): [string, readonly string[]] {
  if (platform === "darwin") return ["/usr/bin/ditto", ["-x", "-k", zip, destination]];
  const { command, args } = unzipCommand(zip, destination);
  return [command, args];
}

/** Puts `Tools/gh-bin/gh` on the newest installed copy; removes the link when there is none. */
export async function ensureGhLink(appSupportDir: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const versions = await installedVersions(appSupportDir, platform);
  const link = ghLinkPath(appSupportDir, platform);
  const newest = versions[0];
  if (newest === undefined) {
    await rm(link, { force: true });
    return;
  }
  await linkProgram(ghBinaryPath(appSupportDir, newest, platform), link, platform);
}

/** The versions with a `bin/gh`, newest first. */
export async function installedVersions(appSupportDir: string, platform: NodeJS.Platform = process.platform): Promise<string[]> {
  const names = await readdir(ghToolsRoot(appSupportDir)).catch(() => [] as string[]);
  const found: string[] = [];
  for (const name of names) {
    if (!isGhVersionName(name)) continue;
    if (await stat(ghBinaryPath(appSupportDir, name, platform)).then((entry) => entry.isFile(), () => false)) found.push(name);
  }
  return found.sort((a, b) => compareGhVersions(b, a));
}

async function removeOtherVersions(appSupportDir: string, keep: string, platform: GhPlatform): Promise<void> {
  const names = await readdir(ghToolsRoot(appSupportDir)).catch(() => [] as string[]);
  for (const name of names) {
    if (name === keep || !isGhVersionName(name)) continue;
    try {
      await rm(path.join(ghToolsRoot(appSupportDir), name), { recursive: true, force: true });
    } catch (error) {
      // Windows does not delete a program that is running. The newest version is used either way, and the next install tries again.
      if (platform !== "win32") throw error;
    }
  }
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Only the release host of `cli/cli` is downloaded from; a redirect to its asset host is followed. */
export const fetchGhZip: GhDownloader = async (url, destination, options) => {
  if (!url.startsWith(`${GH_RELEASE_BASE_URL}/`)) throw new Error("Refusing to download from outside the gh release page.");
  const response = await fetch(url, { redirect: "follow", ...(options.signal ? { signal: options.signal } : {}) });
  if (!response.ok || !response.body) throw new Error(`GitHub answered ${response.status}.`);
  const length = Number(response.headers.get("content-length"));
  const total = Number.isFinite(length) && length > 0 ? length : undefined;
  let received = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      options.onProgress(received, total);
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), counter, createWriteStream(destination), ...(options.signal ? [{ signal: options.signal }] : []));
};

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
