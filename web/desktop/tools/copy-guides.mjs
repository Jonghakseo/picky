/**
 * The Mac app's own guides beside the built pages (`guides/`): the repository keeps one copy, in Picky/Resources.
 * `src/hub/shared/guides.ts` reads them.
 */
import { constants, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const resources = fileURLToPath(new URL("../../../Picky/Resources/", import.meta.url));

export function copyGuides(outDir) {
  // The pictures come to 100 MB: where the disk can, a copy shares the original's bytes.
  const copy = (from, to) => copyFileSync(join(resources, from), join(outDir, "guides", to), constants.COPYFILE_FICLONE);
  mkdirSync(join(outDir, "guides/media"), { recursive: true });
  copy("hub-guides.json", "hub-guides.json");
  // Named by the catalog, so that a picture no guide shows does not ship.
  const names = JSON.parse(readFileSync(join(resources, "hub-guides.json"), "utf8")).flatMap(({ steps }) => steps.flatMap(({ media }) => [media.en, media.ko]));
  for (const name of new Set(names)) copy(join("HubGuides", name), join("media", name));
}
