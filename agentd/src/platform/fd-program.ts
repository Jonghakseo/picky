/**
 * Where `fd` may be, best first: it lists the files for `@` completion. The Pi SDK downloads one into its own folder. After that POSIX
 * has the usual install folders, and Windows, which has none, the user's PATH.
 */
import { homedir } from "node:os";
import { executableNames, findExecutable, type FindExecutableOptions } from "./find-executable.js";
import { pathFor } from "./paths.js";

export function fdCandidates(home: string = homedir(), rules: FindExecutableOptions = {}): string[] {
  const platform = rules.platform ?? process.platform;
  const downloaded = pathFor(platform).join(home, ".pi", "agent", "bin", "fd");
  if (platform !== "win32") return [downloaded, "/opt/homebrew/bin/fd", "/usr/local/bin/fd", "/usr/bin/fd"];
  const installed = findExecutable("fd", { ...rules, platform });
  return [...executableNames(downloaded, { ...rules, platform }), ...(installed === undefined ? [] : [installed])];
}
