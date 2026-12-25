/** The HUD in the language of the settings, from its first picture on, and in another one as soon as the user picks it. */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useState } from "preact/hooks";
import type { Locale } from "@ui/i18n";
import { lookOf, redrawWords, speak } from "../hub/look";
import { topicSignal } from "../page/source";
import { systemLanguage } from "../page/system-language";
import { HudPage, type HudPageProps } from "./HudPage";

/** Without the settings by then it opens in the system's language: a dock that waits for a Host that is gone would not be there at all. */
const SETTINGS_WAIT_MS = 1_500;

export interface HudInLanguageProps extends Omit<HudPageProps, "locale"> {
  /** Drawings and checks: this one, whatever the settings say. */
  fixed?: Locale;
  isWaiting?: boolean;
}

export function HudInLanguage({ fixed, isWaiting = true, ...page }: HudInLanguageProps): JSX.Element | null {
  const topic = useMemo(() => topicSignal(page.source, "settings"), []);
  useEffect(() => () => topic.dispose(), []);
  const [isLate, setLate] = useState(!isWaiting);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SETTINGS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const settings = topic.value.value;
  const locale = fixed ?? lookOf(settings, systemLanguage()).locale;
  speak(locale, document.documentElement);
  useLayoutEffect(redrawWords, [locale]);
  return fixed !== undefined || isLate || settings?.app ? <HudPage {...page} locale={locale} /> : null;
}
