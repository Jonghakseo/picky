/** The language of the window, and its look (../page/look.ts), from the settings. */
import { signal } from "@preact/signals";
import { currentLocale, resolveLocale, setWatchedLocale, type Locale, type Translator } from "@ui/i18n";
import type { AppSettings } from "@ui/hub/settings/model/types";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import { pageLook, type PageLook } from "../page/look";

export interface Look extends PageLook {
  locale: Locale;
}

/** Until the Host sent the settings: a fresh install's, in the system's language. */
export function lookOf(settings: SettingsState | undefined, systemLanguage: string): Look {
  const { appLanguage = "system" } = (settings?.app?.values ?? {}) as Partial<AppSettings>;
  return { locale: appLanguage === "system" ? resolveLocale(systemLanguage) : appLanguage, ...pageLook(settings) };
}

/** Read with every word, so whatever drew one is drawn again when this changes, also a part that draws only when its own data does. */
const spoken = signal(0);

function watched(translator: Translator): Translator {
  const say = (...args: Parameters<Translator>): string => {
    void spoken.value;
    return translator(...args);
  };
  return Object.defineProperty(say, "locale", { get: () => (void spoken.value, translator.locale) }) as Translator;
}

let isWatched = false;

/** Before anything is drawn in it: `t` reads one language at a time. */
export function speak(locale: Locale, root: HTMLElement): void {
  if (!isWatched || currentLocale() !== locale) setWatchedLocale(locale, watched);
  isWatched = true;
  // Only when it changes: who watches the root for another look hears nothing of a language that stayed.
  if (root.lang !== locale) root.lang = locale;
}

/** After `speak` with another language: what the window's own drawing did not reach follows, and keeps its place and its typed text. */
export function redrawWords(): void {
  spoken.value += 1;
}
