/**
 * The Mac app's own guides beside the built pages (`guides/`), and the sample pages of the first-run setup (`onboarding/`): the repository
 * keeps one copy, in Picky/Resources. `src/hub/shared/guides.ts` reads the guides; client-core opens a sample page in the browser.
 */
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

/** The key the page names, as a Windows keyboard has it. */
const KEY = { "onboarding-sample.html": ["<kbd>Control twice</kbd>", "<kbd>Ctrl twice</kbd>"], "onboarding-sample-ko.html": ["<kbd>Control 두 번</kbd>", "<kbd>Ctrl 두 번</kbd>"] };

export function copySamplePages(outDir) {
  mkdirSync(join(outDir, "onboarding"), { recursive: true });
  for (const [name, [mac, windows]] of Object.entries(KEY)) {
    const page = readFileSync(join(resources, name), "utf8");
    if (!page.includes(mac)) throw new Error(`desktop: ${name} does not say ${mac} any more`);
    writeFileSync(join(outDir, "onboarding", name), page.replace(mac, windows));
  }
}
