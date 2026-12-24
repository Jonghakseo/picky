/**
 * The user's home folder in tests. `os.homedir()` reads `HOME` on POSIX and `USERPROFILE` on Windows, where programs also keep their data
 * under `APPDATA` and `LOCALAPPDATA`, so a test that sets only `HOME` works in the developer's real profile there.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

/** The variables that make `dir` the home folder on a platform. */
export function homeVariables(dir: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== "win32") return { HOME: dir };
  return { HOME: dir, USERPROFILE: dir, APPDATA: join(dir, "AppData", "Roaming"), LOCALAPPDATA: join(dir, "AppData", "Local") };
}

/** Use instead of `vi.stubEnv("HOME", dir)`; `vi.unstubAllEnvs()` undoes it. The folder is not created. */
export function stubHome(dir: string, platform: NodeJS.Platform = process.platform): void {
  for (const [name, value] of Object.entries(homeVariables(dir, platform))) vi.stubEnv(name, value);
}

/** On Windows, gives this test process an empty home folder of its own and returns it. Nothing changes on POSIX, where tests set `HOME` themselves. */
export function isolateTestHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "win32") return undefined;
  const home = mkdtempSync(join(tmpdir(), "picky-test-home-"));
  const variables = homeVariables(home, platform);
  for (const folder of [variables.APPDATA, variables.LOCALAPPDATA]) if (folder) mkdirSync(folder, { recursive: true });
  Object.assign(env, variables);
  process.once("exit", () => {
    try {
      rmSync(home, { recursive: true, force: true });
    } catch {
      // A file in it is still open; the system's temporary folder keeps the rest.
    }
  });
  return home;
}
