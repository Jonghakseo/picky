/** The Mac catalog's copy for every key web/ui/src/review names, as the page's build inlines it (web/desktop/build.mjs). */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const uiDir = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const KEY_LITERAL = /["'`]([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+)["'`]/g;

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sources(join(dir, entry.name)) : [join(dir, entry.name)]))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
}

export function reviewStrings() {
  const catalog = JSON.parse(readFileSync(join(uiDir, "../../Picky/Resources/Localizable.xcstrings"), "utf8")).strings;
  const strings = { ko: {}, en: {} };
  for (const file of sources(join(uiDir, "src"))) {
    for (const [, key] of readFileSync(file, "utf8").matchAll(KEY_LITERAL)) {
      const plural = catalog[key] ? undefined : /^(.*)\.(one|other)$/.exec(key);
      const entry = catalog[key] ?? catalog[plural?.[1]];
      for (const lang of entry ? ["ko", "en"] : []) {
        const { stringUnit, variations } = entry.localizations[lang];
        strings[lang][key] = stringUnit?.value ?? (variations.plural[plural?.[2] ?? "other"] ?? variations.plural.other).stringUnit.value;
      }
      if (!entry && key.startsWith("hud.review.")) throw new Error(`${file}: ${key} is not in the Mac catalog`);
    }
  }
  return strings;
}
