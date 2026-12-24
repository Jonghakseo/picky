import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/** Builds the debug page into a temporary folder. */
export async function buildDebugSite(): Promise<{ root: string; remove(): Promise<void> }> {
  const source = fileURLToPath(new URL("../../debug-page/", import.meta.url));
  const root = await mkdtemp(join(tmpdir(), "picky-client-core-page-"));
  await build({ entryPoints: [join(source, "page.ts")], outfile: join(root, "page.js"), bundle: true, format: "esm", target: "chrome120", logLevel: "warning" });
  for (const name of ["index.html", "page.css"]) await cp(join(source, name), join(root, name));
  return { root, remove: () => rm(root, { recursive: true, force: true }) };
}
