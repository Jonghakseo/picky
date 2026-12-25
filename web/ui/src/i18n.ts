/**
 * Copy for the web pages. Keys come from `Picky/Resources/Localizable.xcstrings`
 * (the Mac catalog, so HUD wording stays identical) plus the `remote.*` keys that catalog
 * does not have: `web/ui/i18n/*.json` for what is here, the app's own `i18n/*.json` for its
 * screens. The app's build (`web/phone/build.mjs`) inlines the subset the source references
 * as `__STRINGS__`.
 *
 * Format specifiers follow the catalog: `%@` and `%lld` consume the next
 * argument, `%1$@` picks one by position, `%%` is a literal percent.
 */
export type Locale = "ko" | "en";

declare const __STRINGS__: Record<Locale, Record<string, string>>;

export type StringTables = Record<Locale, Record<string, string>>;

let shipped: StringTables | undefined;

/** One table object for the page, so copy a chunk adds (`addStrings`) reaches the translator already made. */
function bundledTables(): StringTables {
  return (shipped ??= typeof __STRINGS__ === "undefined" ? { ko: {}, en: {} } : __STRINGS__);
}

/**
 * Copy that travels with a chunk loaded on first use (`i18n/lazy/*.json`, `capture.*` keys), added when that chunk runs
 * so the first load does not carry it (web/phone/build.mjs).
 */
export function addStrings(table: Record<string, { ko: string; en: string } | string>): void {
  const tables = bundledTables();
  for (const [key, value] of Object.entries(table)) {
    if (typeof value === "string") continue;
    tables.ko[key] = value.ko;
    tables.en[key] = value.en;
  }
}

/**
 * Puts a system's own wording in place of single keys (`usePlatformStrings` in desktop/platform-strings.ts). It holds: a chunk that
 * adds its copy later (`addStrings`) does not bring the replaced words back.
 */
export function overrideStrings(table: Record<string, { ko: string; en: string } | string>): void {
  const tables = bundledTables();
  for (const [key, value] of Object.entries(table)) {
    if (typeof value === "string") continue;
    for (const locale of ["ko", "en"] as const) Object.defineProperty(tables[locale], key, { get: () => value[locale], set: () => {}, enumerable: true, configurable: true });
  }
}

/** ko for Korean browsers, en for everything else (the catalog has no other locale). */
export function resolveLocale(language: string | undefined | null): Locale {
  return (language ?? "").toLowerCase().startsWith("ko") ? "ko" : "en";
}

export type FormatArg = string | number;

const SPECIFIER = /%%|%(\d+)\$(?:@|lld|ld|d|s)|%(?:@|lld|ld|d|s)/g;

export function formatString(template: string, args: readonly FormatArg[]): string {
  let next = 0;
  return template.replace(SPECIFIER, (match, position?: string) => {
    if (match === "%%") return "%";
    const index = position ? Number(position) - 1 : next++;
    const value = args[index];
    // A specifier with no argument stays as written: a visible gap beats a silent "undefined".
    return value === undefined ? match : String(value);
  });
}

export interface Translator {
  (key: string, ...args: FormatArg[]): string;
  locale: Locale;
}

let wording: ((text: string) => string) | undefined;
/** Rewrites the page's own sentences, before anything is put into them (the phone app's `computer-words.ts`). */
export function setWording(words: ((text: string) => string) | undefined): void {
  wording = words;
}

/** Falls back to English, then to the key itself, so a missing string is visible but never blank. */
export function createTranslator(tables: StringTables, locale: Locale): Translator {
  const translate = ((key: string, ...args: FormatArg[]) => {
    const found = tables[locale]?.[key] ?? tables.en?.[key] ?? key;
    const template = wording ? wording(found) : found;
    return args.length > 0 ? formatString(template, args) : template;
  }) as Translator;
  translate.locale = locale;
  return translate;
}

let active: Translator | undefined;

export function setLocale(locale: Locale): void {
  // Read the tables again: startup calls this once, before any chunk added copy; tests swap the tables between cases.
  shipped = undefined;
  active = createTranslator(bundledTables(), locale);
}

/**
 * `setLocale` for a page whose language changes while it is open: `wrap` can note who reads the words and the locale, and draw those
 * again (web/desktop/src/hub/look.ts).
 */
export function setWatchedLocale(locale: Locale, wrap: (translator: Translator) => Translator): void {
  setLocale(locale);
  active = wrap(active!);
}

export function currentLocale(): Locale {
  return (active ??= createTranslator(bundledTables(), resolveLocale(globalThis.navigator?.language))).locale;
}

/** The app-wide translator. `setLocale` is called once at startup. */
export function t(key: string, ...args: FormatArg[]): string {
  return (active ??= createTranslator(bundledTables(), resolveLocale(globalThis.navigator?.language)))(key, ...args);
}
