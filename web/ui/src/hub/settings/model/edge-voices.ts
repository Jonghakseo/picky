/** Edge TTS languages and voices (`EdgeTTSVoiceCatalogProjection`, `PickyEdgeTTSSettingsView`). */
import { t } from "../../../i18n";
import type { MenuOption } from "../../components/menus";

export interface EdgeVoice {
  /** `ko-KR-SunHiNeural`, what the setting holds. */
  id: string;
  name: string;
  locale: string;
  gender: string;
}
export type EdgeVoices = { kind: "idle" | "loading" } | { kind: "failed"; message: string } | { kind: "loaded"; voices: readonly EdgeVoice[] };

/** Stands for the language of a saved voice whose name tells none. */
export const UNKNOWN_LOCALE = "unavailable";

const inLocale = (voices: readonly EdgeVoice[], locale: string): EdgeVoice[] => voices.filter((voice) => voice.locale === locale);

/** `uz-Latn-UZ-MadinaNeural` names `uz-Latn-UZ`, `ko-KR-SunHiNeural` names `ko-KR`. */
function localeInName(id: string): string | undefined {
  const [, language, script, region, plainRegion] = /^([A-Za-z]{2,3})-(?:([A-Za-z]{4})(?:-([A-Za-z0-9]{2,3})(?=-))?|([A-Za-z0-9]{2,3}))-./.exec(id) ?? [];
  return language && [language, script, region, plainRegion].filter(Boolean).join("-");
}

/** The language of the chosen voice: the list's, or what its own name says once the voice is gone. */
export const voiceLocale = (voices: readonly EdgeVoice[], selected: string): string => voices.find(({ id }) => id === selected)?.locale ?? localeInName(selected) ?? UNKNOWN_LOCALE;

export function localeOptions(voices: readonly EdgeVoice[], selected: string): MenuOption<string>[] {
  const known = new Set(voices.map(({ locale }) => locale));
  const current = voiceLocale(voices, selected);
  return [...new Set([...known, current])].sort().map((locale) => ({
    value: locale, title: locale === UNKNOWN_LOCALE ? t("settings.voice.edge.localeUnavailable") : known.has(locale) ? locale : t("settings.voice.edge.localeUnavailableWithName", locale),
  }));
}

export function voiceOptions(voices: readonly EdgeVoice[], selected: string): MenuOption<string>[] {
  const isGone = !voices.some(({ id }) => id === selected);
  const gender: Record<string, string> = { female: t("settings.voice.edge.gender.female"), male: t("settings.voice.edge.gender.male") };
  return [
    ...(isGone ? [{ value: selected, title: t("settings.voice.edge.savedVoiceUnavailable", selected) }] : []),
    ...inLocale(voices, voiceLocale(voices, selected)).map((voice) => {
      const word = gender[voice.gender.toLowerCase()];
      return { value: voice.id, title: word ? `${voice.name} (${word})` : voice.name };
    }),
  ];
}

/** Choosing a language chooses its first voice. */
export const firstVoice = (voices: readonly EdgeVoice[], locale: string): string | undefined => inLocale(voices, locale)[0]?.id;
