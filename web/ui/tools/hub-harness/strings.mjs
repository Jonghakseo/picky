/** The Mac catalog's copy for the Hub. A key the Hub names and the catalog lacks stops the build. */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewStrings } from "../review-harness/strings.mjs";

const uiDir = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HUB_KEY = /["'`]((?:hub|mainAgent\.name|settings|footer|common|hud|enum|usageLimits|permission|onboarding|shortcuts?|markdown)\.[A-Za-z0-9_.]*[A-Za-z0-9_])["'`]/g;

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));

/** Every catalog key the Hub's code names, by file. */
export function hubKeys() {
  return walk(join(uiDir, "src/hub")).filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(HUB_KEY)].filter(([, key]) => !key.endsWith(".css")).map(([, key]) => ({ file, key })));
}

export function hubStrings() {
  // It reads every source of web/ui, the Hub's included.
  const strings = reviewStrings();
  // What the Mac has in its code instead of the catalog, as the page's build adds it.
  const folder = join(uiDir, "i18n/hub");
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".json"))) {
    for (const [key, value] of Object.entries(JSON.parse(readFileSync(join(folder, file), "utf8")))) {
      if (key.startsWith("$")) continue;
      strings.ko[key] = value.ko;
      strings.en[key] = value.en;
    }
  }
  const missing = hubKeys().filter(({ key }) => strings.en[key] === undefined || strings.ko[key] === undefined);
  if (missing.length > 0) throw new Error(`Not in the Mac catalog: ${missing.map(({ file, key }) => `${key} (${file.slice(uiDir.length + 1)})`).join(", ")}`);
  return strings;
}
