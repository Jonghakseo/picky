/**
 * How the Host lists the files of a folder that is not a Git repository (the review window's file
 * browser). Ports `listFolder` in `Picky/HUD/Review/PickyReviewGitService.swift` (deleted in step 3a-3c), which enumerated
 * with `[.skipsHiddenFiles, .skipsPackageDescendants]`:
 *
 * - hidden means a name that starts with a dot OR the macOS hidden flag (`UF_HIDDEN`, which
 *   `~/Library` has). Node cannot read that flag.
 * - a package (an `.app`, a Keynote document, ...) is neither listed nor entered.
 *
 * So on macOS the walk is done by `/usr/bin/find`, which can test the flag, with the absolute path
 * because a GNU `find` earlier in `PATH` has no `-flags`. Everywhere else the caller walks with
 * Node and skips dot names only. This is the one place agentd decides that per operating system
 * (docs/multi-platform-plan.md, section 4.1).
 */

/**
 * File name extensions macOS treats as packages, lower case. This list is an APPROXIMATION.
 * Foundation asks the system whether a folder is a package, and the system also decides by the
 * document types apps declare and by a Finder "bundle" bit, which a name list cannot know. It was
 * measured on one Mac with `URLResourceValues.isPackage` on an empty folder of each name. Measured
 * NOT to be packages, and therefore left out: `framework`, `xcassets`, `xcframework`, `lproj`,
 * `momd`, `usdz`, `scnassets`, `webarchive`. `pdf` is left out too: a folder named `*.pdf` read as
 * a package, but that is an oddity no one relies on.
 */
export const MACOS_PACKAGE_EXTENSIONS: readonly string[] = [
  "app", "appex", "bundle", "plugin", "kext", "xpc", "xcodeproj", "xcworkspace", "playground",
  "xcdatamodeld", "xcdatamodel", "xcarchive", "dsym", "docset", "rtfd", "key", "pages", "numbers",
  "photoslibrary", "musiclibrary", "band", "imovielibrary", "sparsebundle", "pkg", "mpkg", "prefpane",
  "saver", "qlgenerator", "mdimporter", "wdgt", "scptd", "workflow", "action", "swiftpm", "nib",
  "storyboardc", "mlpackage", "mlmodelc", "theater", "lpdf",
];

/** A program to run in the folder, and its arguments, whose output `parsePlainFolderWalk` reads. */
export interface PlainFolderWalkCommand {
  executable: "/usr/bin/find";
  args: string[];
}

/**
 * The command that lists the folder's files, or `undefined` where the caller walks the folder
 * itself. `skippedFolderNames` are folders (never files) left out at any depth.
 */
export function plainFolderWalkCommand(
  skippedFolderNames: readonly string[],
  platform: NodeJS.Platform = process.platform,
): PlainFolderWalkCommand | undefined {
  if (platform !== "darwin") return undefined;
  const directoryNames = [
    ...skippedFolderNames.flatMap((name) => ["-name", name, "-o"]),
    ...MACOS_PACKAGE_EXTENSIONS.flatMap((extension) => ["-iname", `*.${extension}`, "-o"]),
  ];
  directoryNames.pop(); // the trailing -o
  return {
    executable: "/usr/bin/find",
    args: [
      ".",
      "-mindepth", "1",
      // Hidden: a dot name or the flag. A hidden folder is not entered; a hidden file is not printed.
      "(", "-name", ".*", "-o", "-flags", "+hidden", ")", "-prune", "-o",
      // Skipped folders and packages: directories only, so a file named `build` is listed.
      "(", "-type", "d", "(", ...directoryNames, ")", ")", "-prune", "-o",
      "!", "-type", "d", "-print0",
    ],
  };
}

/**
 * The paths `plainFolderWalkCommand`'s output holds, relative to the folder, in the order `find`
 * printed them. A path cut short because the output hit its cap (no NUL after it) is dropped.
 */
export function parsePlainFolderWalk(stdout: Uint8Array): string[] {
  const bytes = Buffer.from(stdout.buffer, stdout.byteOffset, stdout.byteLength);
  const paths: string[] = [];
  let start = 0;
  for (;;) {
    const end = bytes.indexOf(0, start);
    if (end < 0) break;
    const item = bytes.subarray(start, end).toString("utf8");
    paths.push(item.startsWith("./") ? item.slice(2) : item);
    start = end + 1;
  }
  return paths;
}
