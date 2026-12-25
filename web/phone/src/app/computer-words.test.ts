/** A phone paired with a PC reads "PC", and one paired with a Mac reads what the catalogs say, to the byte. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { createTranslator, setWording, type StringTables } from "@ui/i18n";
import { pcWords } from "@src/remote/computer-words";
import { nameComputer } from "./computer-words";

const at = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const read = (file: string): Record<string, any> => JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
const jsonIn = (folder: string): string[] => readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => join(folder, name));
const own = Object.assign({}, ...["../../i18n", "../../i18n/lazy", "../../../ui/i18n", "../../../ui/i18n/lazy"].flatMap((folder) => jsonIn(at(folder))).map(read)) as Record<string, { ko: string; en: string }>;
const catalog = read(at("../../../../Picky/Resources/Localizable.xcstrings")).strings as Record<string, { localizations: Record<string, { stringUnit?: { value: string } }> }>;
/** What the phone takes from the Mac app's catalog and names the Mac. */
const SHARED = ["hub.pickleCard.detail.unavailable", "hud.composer.settings.notifyMacOS", "hud.menu.notifyMacOSOnCompletion", "vault.approval.enroll.detail.main", "vault.approval.enroll.detail.pickle", "vault.approval.enroll.detail.pickleUnnamed"];
const windows = read(at("../../../ui/i18n/windows/strings.json")) as Record<string, { ko: string; en: string }>;
const tables: StringTables = { ko: {}, en: {} };
for (const [key, value] of Object.entries(own)) if (typeof value === "object") for (const locale of ["ko", "en"] as const) tables[locale][key] = value[locale];
for (const key of SHARED) for (const locale of ["ko", "en"] as const) tables[locale][key] = catalog[key]!.localizations[locale]!.stringUnit!.value;

const page = (computer?: string) => ({ dataset: (computer === undefined ? {} : { computer }) as DOMStringMap });
afterEach(() => setWording(undefined));

// parity: P24-045
it("says PC in every sentence, with the particle that fits, once the page says that it comes from one", () => {
  nameComputer(page("pc"));
  for (const locale of ["ko", "en"] as const) {
    const t = createTranslator(tables, locale);
    const left = Object.keys(tables[locale]).filter((key) => /\bmac(?!ro)|\ub9e5|keychain|\ud0a4\uccb4\uc778|PC[\uc774\uc744\uc740\uacfc](?![\uac00-\ud7a3])/i.test(t(key)));
    expect(left).toEqual([]);
    // Where the desktop has a sentence of its own for Windows, the phone says the same.
    for (const key of SHARED) expect(t(key), key).toBe(windows[key]![locale]);
  }
  const [ko, en] = [createTranslator(tables, "ko"), createTranslator(tables, "en")];
  expect(["remote.room.voice.macUnavailable", "remote.room.voice.macUnavailable.service.hint", "remote.room.voice.macUnavailable.appClosed.hint"].map((key) => [en(key), ko(key)])).toEqual([
    ["Can't transcribe on your PC", "PC\uc5d0\uc11c \ubc1b\uc544\uc4f8 \uc218 \uc5c6\uc5b4\uc694"],
    ["Check the speech recognition service in Picky settings on your PC", "PC\uc758 Picky \uc124\uc815\uc5d0\uc11c \uc74c\uc131 \uc778\uc2dd \uc11c\ube44\uc2a4\ub97c \ud655\uc778\ud574 \uc8fc\uc138\uc694"],
    ["Open Picky on your PC to use dictation", "PC\uc5d0\uc11c Picky\ub97c \uc5f4\uba74 \ubc1b\uc544\uc4f8 \uc218 \uc788\uc5b4\uc694"],
  ]);
  expect([pcWords("Mac\uc774 \uc7a0\uc790\uae30"), pcWords("Mac\uc744 \uc4f0\ub294"), pcWords("Mac\uacfc \uac19\uc740"), pcWords("your Mac's address")]).toEqual(["PC\uac00 \uc7a0\uc790\uae30", "PC\ub97c \uc4f0\ub294", "PC\uc640 \uac19\uc740", "your PC's address"]);
});

it("leaves what was put into a sentence alone", () => {
  nameComputer(page("pc"));
  const t = createTranslator({ ko: {}, en: { asked: "%@ asks your Mac" } }, "en");
  expect(t("asked", "Fix the Mac build")).toBe("Fix the Mac build asks your PC");
});

it("changes nothing for a Mac", () => {
  for (const computer of [undefined, "", "mac"]) {
    nameComputer(page(computer));
    for (const locale of ["ko", "en"] as const) {
      const t = createTranslator(tables, locale);
      expect(Object.fromEntries(Object.keys(tables[locale]).map((key) => [key, t(key)]))).toEqual(tables[locale]);
    }
  }
});
