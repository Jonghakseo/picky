import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ghArchitectureFor, ghDownloadUrl, ghZipName, ghZipRootDirectory, GH_RELEASE_BASE_URL, GH_TEAM_IDENTIFIER, PINNED_GH_VERSION, PINNED_GH_ZIP_SHA256, type GhArchitecture } from "./gh-pins.js";
import { ghBinaryPath, ghLinkDirectory, ghLinkPath, ghToolsRoot, ghVersionDirectory } from "./gh-paths.js";
import { compareGhVersions, isGhVersionName } from "./gh-version.js";
import type { CommandRunner } from "./gh-process.js";

/**
 * Downloads the pinned `gh` into the app support folder (docs/github-connector-plan.md 4.2). The zip's SHA256 and the binary's Apple
 * signature (valid, chained to Apple's root, and issued to GitHub's Team ID) must both hold before anything is placed; a copy that fails either is deleted,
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
  private readonly sha256: Readonly<Record<GhArchitecture, string>>;
  private readonly teamIdentifier: string;

  constructor(private readonly options: GhInstallerOptions) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.version = options.version ?? PINNED_GH_VERSION;
    this.sha256 = options.sha256 ?? PINNED_GH_ZIP_SHA256;
    this.teamIdentifier = options.teamIdentifier ?? GH_TEAM_IDENTIFIER;
  }

  get pinnedVersion(): string {
    return this.version;
  }

  async install(request: { signal?: AbortSignal; onProgress?: (progress: GhInstallProgress) => void }): Promise<GhInstallResult> {
    const { signal } = request;
    const report = request.onProgress ?? (() => {});
    const architecture = ghArchitectureFor(this.arch);
    if (this.platform !== "darwin" || architecture === undefined) {
      throw new GhInstallError("unsupportedPlatform", "Picky downloads gh for macOS only.");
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
      const zipPath = path.join(staging, ghZipName(this.version, architecture));
      report({ phase: "downloading", receivedBytes: 0 });
      try {
        await this.options.download(ghDownloadUrl(this.version, architecture), zipPath, {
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
      if (digest !== this.sha256[architecture]) {
        throw new GhInstallError("checksumMismatch", "The downloaded file does not match the expected checksum.");
      }
      const extracted = path.join(staging, "extracted");
      await mkdir(extracted, { recursive: true });
      const unpack = await this.options.run("/usr/bin/ditto", ["-x", "-k", zipPath, extracted], { ...(signal ? { signal } : {}), timeoutMs: 120_000 });
      checkCancelled();
      if (unpack.exitCode !== 0) throw new GhInstallError("extractFailed", "The downloaded file could not be unpacked.");
      const unpacked = path.join(extracted, ghZipRootDirectory(this.version, architecture));
      const binary = path.join(unpacked, "bin", "gh");
      if (!(await stat(binary).then((entry) => entry.isFile(), () => false))) {
        throw new GhInstallError("extractFailed", "The downloaded file does not hold gh.");
      }
      await chmod(binary, 0o755);
      await this.verifySignature(binary, signal);
      checkCancelled();

      report({ phase: "installing", receivedBytes: 0 });
      const destination = ghVersionDirectory(appSupportDir, this.version);
      try {
        await rm(destination, { recursive: true, force: true });
        await rename(unpacked, destination);
        await removeOtherVersions(appSupportDir, this.version);
        await ensureGhLink(appSupportDir);
      } catch (error) {
        await rm(destination, { recursive: true, force: true }).catch(() => undefined);
        throw new GhInstallError("installFailed", `gh could not be put in place: ${describe(error)}`);
      }
      return { version: this.version, binaryPath: ghBinaryPath(appSupportDir, this.version) };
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
}

/** Puts `Tools/gh-bin/gh` on the newest installed copy; removes the link when there is none. */
export async function ensureGhLink(appSupportDir: string): Promise<void> {
  const versions = await installedVersions(appSupportDir);
  const link = ghLinkPath(appSupportDir);
  const newest = versions[0];
  if (newest === undefined) {
    await rm(link, { force: true });
    return;
  }
  await mkdir(ghLinkDirectory(appSupportDir), { recursive: true });
  const target = path.relative(ghLinkDirectory(appSupportDir), ghBinaryPath(appSupportDir, newest));
  const pending = `${link}.${randomUUID()}`;
  await symlink(target, pending);
  await rename(pending, link);
}

/** The versions with a `bin/gh`, newest first. */
export async function installedVersions(appSupportDir: string): Promise<string[]> {
  const names = await readdir(ghToolsRoot(appSupportDir)).catch(() => [] as string[]);
  const found: string[] = [];
  for (const name of names) {
    if (!isGhVersionName(name)) continue;
    if (await stat(ghBinaryPath(appSupportDir, name)).then((entry) => entry.isFile(), () => false)) found.push(name);
  }
  return found.sort((a, b) => compareGhVersions(b, a));
}

async function removeOtherVersions(appSupportDir: string, keep: string): Promise<void> {
  const names = await readdir(ghToolsRoot(appSupportDir)).catch(() => [] as string[]);
  for (const name of names) {
    if (name !== keep && isGhVersionName(name)) await rm(path.join(ghToolsRoot(appSupportDir), name), { recursive: true, force: true });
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
