/** Language, colors and text size of the window, from the settings. */
import { signal } from "@preact/signals";
import { currentLocale, resolveLocale, setWatchedLocale, type Locale, type Translator } from "@ui/i18n";
import { themeVariables, type ThemeDocument } from "@ui/desktop/theme";
import type { AppSettings } from "@ui/hub/settings/model/types";
import type { SettingsState } from "../../../client-core/src/page/protocol";

export interface Look {
  locale: Locale;
  appearance: AppSettings["appearance"];
  fontScale: number;
  theme: ThemeDocument | null;
}

/** Until the Host sent the settings: a fresh install's, in the system's language. */
export function lookOf(settings: SettingsState | undefined, systemLanguage: string): Look {
  const app = settings?.app?.values as AppSettings | undefined;
  const { appLanguage = "system", appearance = "dark", fontScales, uiTheme = null } = app ?? {};
  return { locale: appLanguage === "system" ? resolveLocale(systemLanguage) : appLanguage, appearance, fontScale: fontScales?.app ?? 1, theme: uiTheme as ThemeDocument | null };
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
  root.lang = locale;
}

/** After `speak` with another language: what the window's own drawing did not reach follows, and keeps its place and its typed text. */
export function redrawWords(): void {
  spoken.value += 1;
}

/** On the root element, where the tokens are computed. Returns how to take the theme's colors off again. */
export function paint({ appearance, fontScale, theme }: Omit<Look, "locale">, root: HTMLElement): () => void {
  root.dataset.theme = appearance;
  root.style.setProperty("--hud-font-scale", String(fontScale));
  // No shell serves a theme's image files to a page yet, so its pictures stay Picky's.
  const colors = theme ? themeVariables({ ...theme, images: {} }, appearance, String) : {};
  for (const [name, value] of Object.entries(colors)) root.style.setProperty(name, value);
  return () => { for (const name of Object.keys(colors)) root.style.removeProperty(name); };
}
