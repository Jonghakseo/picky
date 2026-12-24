#!/usr/bin/env node
// The desktop pages show the Mac catalog's strings, and on Windows web/ui/i18n/windows/strings.json replaces the ones that name the Mac.
// Fails when a string a desktop page can show has a Mac-only term and neither a Windows text nor a mark in same.json (key -> why the
// Mac's text is right on Windows too), and when an entry of either file names a key no desktop page can show any more.
//
//   node scripts/check-windows-wording.mjs           the check, after its self-test
//   node scripts/check-windows-wording.mjs --list    every string with a Mac-only term, as JSON
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { desktopStrings } from "../web/desktop/build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COPY = "web/ui/i18n";
const WINDOWS = `${COPY}/windows`;

/**
 * What only a Mac has, in the words of the catalog. Picky's own dock is a product term, and Korean calls the Recycle Bin what it calls
 * the Trash, so neither is here.
 */
const TERMS = {
  "Mac": /\bMacs?\b|MacBook|맥북/,
  "macOS": /macOS|\bOS X\b/,
  "Finder": /Finder|파인더/,
  "Trash": /\bTrash\b/,
  "Keychain": /Keychain|키체인/i,
  "System Settings": /System (?:Settings|Preferences)|시스템 (?:환경 ?)?설정/,
  "a page of System Settings": /Privacy & Security|개인정보 보호 및 보안|Accessibility access|손쉬운 사용|Screen Recording|화면 기록|System Audio Recording|시스템 오디오 녹음|Device Control and Data Access|기기 제어 및 데이터 접근|Spoken Content|읽기 및 말하기|Login Items?|login item|로그인 항목|Dictation Settings|받아쓰기 설정/,
  "menu bar": /menu ?bar|메뉴 ?막대/i,
  "the macOS Dock": /macOS Dock|Dock icon|Dock 아이콘/i,
  "an Apple name": /\bApple\b|애플(?!리)|iCloud|Spotlight|Touch ID|Face ID|\bSiri\b|\bSafari\b|AirDrop|Launchpad|Mission Control/,
  "the Screenshot app": /with Screenshot\b|스크린샷 앱/,
  "Mac sleep": /잠자기/,
  "Reduce Motion": /Reduce Motion|동작 줄이기/,
  "a Mac program": /Amphetamine|KeepingYouAwake|caffeinate|Xcode/,
  "a Mac command": /Homebrew|\bbrew\b|xcode-select|\bpython3\b/,
  "a key sign": /[⌘⌥⌃⇧↩⎋⌫⇥]/,
  "a Mac key name": /\b(?:Command|Option|Control|Cmd)(?:[-+](?!line)\w| key\b| ?키)|\bReturn\b(?! to\b)|\besc\b/,
  "a Mac path": /\.app\b|~\/|\/Applications\b|\/Users\//,
};
const LOCALES = ["ko", "en"];

const termsIn = (text) => Object.keys(TERMS).filter((name) => TERMS[name].test(text));
const macTerms = (value) => [...new Set(LOCALES.flatMap((locale) => termsIn(value[locale])))];
/** The arguments a text takes, in an order that does not depend on the sentence. */
const specifiers = (text) => (text.match(/%%|%(?:\d+\$)?(?:@|lld|ld|d|s)/g) ?? []).sort().join(" ");

/** `visible` and `overrides` map a key to { ko, en }; `same` maps a key to a reason. */
function problems(visible, overrides, same) {
  const found = [];
  for (const [key, value] of Object.entries(visible)) {
    const terms = macTerms(value);
    if (terms.length > 0 && !overrides[key] && !same[key]) found.push(`${key} names ${terms.join(", ")}: write its Windows text in ${WINDOWS}/strings.json, or say in ${WINDOWS}/same.json why the text is right there too`);
  }
  for (const [key, value] of Object.entries(overrides)) {
    const mac = visible[key];
    if (!mac) {
      found.push(`${WINDOWS}/strings.json: no desktop page can show ${key} any more; remove it`);
      continue;
    }
    if (same[key]) found.push(`${key} has a Windows text and a mark in same.json; keep one`);
    for (const locale of LOCALES) {
      const text = value[locale];
      if (typeof text !== "string" || text === "") found.push(`${WINDOWS}/strings.json: ${key} has no ${locale} text`);
      else {
        const left = termsIn(text);
        if (left.length > 0) found.push(`${WINDOWS}/strings.json: the ${locale} text of ${key} still names ${left.join(", ")}`);
        if (specifiers(text) !== specifiers(mac[locale])) found.push(`${WINDOWS}/strings.json: the ${locale} text of ${key} takes other arguments than the Mac's (${specifiers(mac[locale]) || "none"})`);
      }
    }
  }
  for (const [key, reason] of Object.entries(same)) {
    if (!visible[key]) found.push(`${WINDOWS}/same.json: no desktop page can show ${key} any more; remove it`);
    if (typeof reason !== "string" || reason.trim() === "") found.push(`${WINDOWS}/same.json: ${key} has no reason`);
  }
  return found;
}

function selfTest() {
  const mac = { ko: "Finder에서 보기", en: "Show in Finder" };
  const windows = { ko: "파일 탐색기에서 보기", en: "Show in File Explorer" };
  const count = { ko: "Mac에 %1$lld개", en: "%1$lld on the Mac" };
  const passes = [
    [{ a: mac }, { a: windows }, {}],
    [{ a: mac }, {}, { a: "why" }],
    [{ a: { ko: "도크와 휴지통", en: "Dock options, a Command-line tool, and Return to the list" } }, {}, {}],
    [{ a: count }, { a: { ko: "PC에 %1$lld개", en: "%1$lld on the PC" } }, {}],
  ];
  const fails = [
    [{ a: mac }, {}, {}],
    [{ a: { ko: "이 맥북에서 열기", en: "Open here" } }, {}, {}],
    [{ a: { ko: "보내기", en: "Send (⌘↩)" } }, {}, {}],
    [{}, { a: windows }, {}],
    [{}, {}, { a: "why" }],
    [{ a: mac }, { a: windows }, { a: "why" }],
    [{ a: mac }, { a: { ...windows, en: "Show in the Finder" } }, {}],
    [{ a: mac }, { a: { ko: windows.ko } }, {}],
    [{ a: count }, { a: { ko: "PC에 있어요", en: "%1$lld on the PC" } }, {}],
    [{ a: mac }, {}, { a: " " }],
  ];
  for (const example of passes) if (problems(...example).length > 0) throw new Error(`self-test: refused ${JSON.stringify(example)}: ${problems(...example)}`);
  for (const example of fails) if (problems(...example).length === 0) throw new Error(`self-test: let through ${JSON.stringify(example)}`);
}

const readTable = (file) => Object.fromEntries(Object.entries(JSON.parse(readFileSync(path.join(root, file), "utf8"))).filter(([key]) => !key.startsWith("$")));

/** What the desktop build inlines, and the copy that chunks bring themselves (`addStrings`). */
function visibleStrings() {
  const { ko, en } = desktopStrings();
  const visible = Object.fromEntries(Object.keys(en).map((key) => [key, { ko: ko[key], en: en[key] }]));
  for (const folder of ["hub", "lazy"]) {
    for (const name of readdirSync(path.join(root, COPY, folder)).filter((file) => file.endsWith(".json"))) Object.assign(visible, readTable(`${COPY}/${folder}/${name}`));
  }
  return visible;
}

selfTest();
const visible = visibleStrings();
const named = Object.entries(visible).filter(([, value]) => macTerms(value).length > 0).sort(([a], [b]) => (a < b ? -1 : 1));
if (process.argv.includes("--list")) {
  console.log(JSON.stringify(Object.fromEntries(named.map(([key, value]) => [key, { terms: macTerms(value), ...value }])), null, 2));
} else {
  const overrides = readTable(`${WINDOWS}/strings.json`);
  const same = readTable(`${WINDOWS}/same.json`);
  const found = problems(visible, overrides, same);
  for (const problem of found) console.error(`❌ ${problem}`);
  if (found.length > 0) process.exit(1);
  console.log(`✅ Windows wording: ${named.length} strings name the Mac, ${Object.keys(overrides).length} have a Windows text, ${Object.keys(same).length} are the same on Windows`);
}
