/**
 * The `gh` release Picky downloads when the user has none (docs/github-connector-plan.md 4.2). The version and the zip's SHA256 are
 * pinned in source, like the Node runtime (`agentd/package.json#engines.node`, `scripts/fetch-node-runtime.sh`); a Picky release
 * raises them together. The values come from the release's own `gh_<version>_checksums.txt`.
 */

export const PINNED_GH_VERSION = "2.103.3";

/** The Apple Team ID GitHub signs `gh` for macOS with (`Developer ID Application: GitHub (VEKTX9H2N7)`). */
export const GH_TEAM_IDENTIFIER = "VEKTX9H2N7";

/** The organization in the certificate GitHub signs `gh.exe` with (Authenticode). */
export const GH_WINDOWS_PUBLISHER = "GitHub, Inc.";

export const GH_RELEASE_BASE_URL = "https://github.com/cli/cli/releases/download";

export type GhArchitecture = "arm64" | "amd64";

/** What a release has for one system. */
export interface GhRelease {
  /** The system's part of the zip's name. */
  system: "macOS" | "windows";
  /** The zip holds everything in a folder with the zip's name; the Windows zip starts with `bin`. */
  hasRootFolder: boolean;
  /** SHA256 of `gh_<PINNED_GH_VERSION>_<system>_<arch>.zip`. */
  sha256: Readonly<Record<GhArchitecture, string>>;
}

/** The systems Picky downloads `gh` for. */
export const GH_RELEASES: Readonly<Partial<Record<NodeJS.Platform, GhRelease>>> = {
  darwin: {
    system: "macOS",
    hasRootFolder: true,
    sha256: {
      arm64: "d700207eae9ae98fe2b89535c2c087c07823d4628c56364695a5a07ef311c062",
      amd64: "a2f86418f4350ae6e9ec60d5000bdf7665728436946a97fc27fe50e6ae752682",
    },
  },
  win32: {
    system: "windows",
    hasRootFolder: false,
    sha256: {
      arm64: "197211c98687d7770ac331fe8a3b6c198c389108c1536cdbedf659fe4703e484",
      amd64: "98d0cfa794721665d7973dd728c78aff7bd836d58f10f6d7a03568eccb0a22e0",
    },
  },
};

/** Node's `process.arch` as the release names it. Only these two have a build for both systems. */
export function ghArchitectureFor(nodeArch: string): GhArchitecture | undefined {
  if (nodeArch === "arm64") return "arm64";
  if (nodeArch === "x64") return "amd64";
  return undefined;
}

function releaseName(version: string, architecture: GhArchitecture, release: GhRelease): string {
  return `gh_${version}_${release.system}_${architecture}`;
}

export function ghZipName(version: string, architecture: GhArchitecture, release: GhRelease): string {
  return `${releaseName(version, architecture, release)}.zip`;
}

export function ghDownloadUrl(version: string, architecture: GhArchitecture, release: GhRelease): string {
  return `${GH_RELEASE_BASE_URL}/v${version}/${ghZipName(version, architecture, release)}`;
}

/** The folder in the zip that holds `bin`. */
export function ghZipRootDirectory(version: string, architecture: GhArchitecture, release: GhRelease): string {
  return release.hasRootFolder ? releaseName(version, architecture, release) : ".";
}

/**
 * The oldest `gh` the Host uses. `gh auth status --json` (`GH_AUTH_STATUS_ARGS`) came in 2.81.0
 * (https://github.com/cli/cli/releases/tag/v2.81.0); an older one cannot report its login status. A `gh` the user installed that is
 * older than this is passed over for Picky's copy (`gh-locator.ts`); the user's own install is never touched.
 */
export const MIN_GH_VERSION = "2.81.0";
