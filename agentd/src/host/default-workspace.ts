import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../platform/atomic-file.js";
import { DEFAULT_WORKSPACE_AGENTS_MARKDOWN } from "./default-workspace-agents.js";

/**
 * SHA-256 of every complete default an earlier release wrote (`PickyLegacyWorkspaceDefaults`; the files are in `PickyTests/Fixtures/Workspace`).
 * Only a file with exactly these bytes is replaced: after the first start the file is the user's, and a likeness is not enough.
 */
const EARLIER_DEFAULTS: ReadonlySet<string> = new Set([
  "1b5b4c9e945550a12ff0ce69133b5fd9af0a26f7203319508658842adaf9450c",
  "d2f0f0e3f7c0630a3280ea8a53f8a8baa15c39759fcf6afc5af788bdd05ec616",
  "9bf890b3ebbf4f9a2b845bbbd92f22895b05e7d5581e6c2030baf79d900f3a9b",
  "a51cb73cc976670185eb0270eeb495920c00239a2d35c13b3a51a3e1df56933c",
  "eb764f2457de051cba5804b278b5ebd6b4479d174f1e31c93443905d39fa9ade",
  "4c5e336c32a0f6edffcd344045bf0829b6927e0ba12b84c7eed5fc7253bfe302",
  "a15d22c311587b7ea9ecb3f6d05a02c7c59c43a1b42ef51192a0d70fa65b784a",
  "2d7be196dd3b294a25359713605caaa81b70579e84c3b7a7aa79f02e7c6c5a53",
]);

/**
 * The folder the main agent and new Pickles start in while the settings name none (`buildBackgroundLaunchEnvironment`), with a starter
 * `AGENTS.md`. The Mac app makes it itself (`PickyWorkspaceSeeder`), so only a Host without one does. Never throws: Picky starts without it.
 */
export function seedDefaultWorkspace(appSupportDir: string, log: (event: string, fields?: Record<string, string>) => void = () => {}): void {
  const folder = path.join(appSupportDir, "Workspace");
  const file = path.join(folder, "AGENTS.md");
  try {
    mkdirSync(folder, { recursive: true });
    if (existsSync(file) && !EARLIER_DEFAULTS.has(createHash("sha256").update(readFileSync(file)).digest("hex"))) return;
    writeFileAtomicSync(file, DEFAULT_WORKSPACE_AGENTS_MARKDOWN, { temporaryPath: `${file}.${process.pid}.tmp` });
    log("default workspace written");
  } catch (error) {
    log("default workspace not written", { error: error instanceof Error ? error.message : String(error) });
  }
}
