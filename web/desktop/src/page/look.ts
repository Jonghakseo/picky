/**
 * Appearance, text size and the user's theme on a window's root element, where the design tokens are computed. Every window of Picky uses
 * this: the HUD, the Hub, the overlay and the document windows. A change repaints the page as it is: nothing is loaded again, so the
 * scroll and what is being typed stay.
 *
 *     const look = useLook(settings);                       // the `settings` topic's state, undefined until it came
 *     return <ThemeImages.Provider value={look.images}>…</ThemeImages.Provider>;
 */
import type { ReadonlySignal } from "@preact/signals";
import { useLayoutEffect, useMemo } from "preact/hooks";
import { symbolAddress } from "@ui/desktop/ThemePicture";
import { themeImages, themeVariables, type ThemeDocument, type ThemeImage } from "@ui/desktop/theme";
import type { ThemeImageSlot } from "@ui/desktop/theme-tokens";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import { clampedScale } from "./text-size";

export interface PageLook {
  appearance: "light" | "dark";
  /** 1 is 100%. */
  fontScale: number;
  /** Its images are only those that can be drawn, each with an address the page may load. */
  theme: ThemeDocument | null;
}

/** Until the Host sent the settings: a fresh install's. */
export function pageLook(settings: SettingsState | undefined): PageLook {
  const app = settings?.app?.values as AppSettings | undefined;
  const { appearance = "dark", fontScales, uiTheme = null } = app ?? {};
  return { appearance, fontScale: clampedScale(fontScales?.app ?? 1), theme: uiTheme && drawable(uiTheme, settings!.themeImages) };
}

/** An image that cannot be drawn leaves its slot to the one it borrows from, and then to Picky's own. */
function drawable(theme: NonNullable<AppSettings["uiTheme"]>, addresses: Readonly<Record<string, string>> = {}): ThemeDocument {
  const images = Object.entries(theme.images).flatMap(([slot, { file, symbol, rendering }]) => {
    const address = file === undefined ? symbolAddress(symbol ?? "") : addresses[slot];
    // A symbol has no colors of its own.
    return address === undefined ? [] : [[slot, { file: address, rendering: file === undefined ? "template" as const : rendering }] as const];
  });
  return { ...theme, images: Object.fromEntries(images) };
}

/** Returns how to take the theme off again. */
export function paint({ appearance, fontScale, theme }: PageLook, root: HTMLElement): () => void {
  root.dataset.theme = appearance;
  root.style.setProperty("--hud-font-scale", String(fontScale));
  const variables = themeVariables(theme, appearance, String);
  for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
  // For the glyphs the shared room draws, which know nothing of themes (theme-parts.css).
  const { pickle, "cursor.normal": mascot } = themeImages(theme);
  const marks = Object.entries({ pickleImage: pickle?.rendering, mascotImage: mascot?.rendering }).filter((mark): mark is [string, "template" | "original"] => mark[1] !== undefined);
  for (const [name, rendering] of marks) root.dataset[name] = rendering;
  return () => {
    for (const name of Object.keys(variables)) root.style.removeProperty(name);
    for (const [name] of marks) delete root.dataset[name];
  };
}

/** How long a window waits for the settings, so that it does not open in one look and turn to another. */
const SETTINGS_WAIT_MS = 1_500;

/** Resolves once the Host's settings are there, or after a moment without them. */
export function settingsOrTimeout(settings: ReadonlySignal<SettingsState | undefined>): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, SETTINGS_WAIT_MS);
    settings.subscribe((state) => { if (state?.app) resolve(); });
  });
}

/** Paints the page and follows the settings. The same look again touches nothing, whatever else in the settings changed. Until they are there the page keeps the appearance it started with. */
export function useLook(settings: SettingsState | undefined, fontScale?: number): PageLook & { images: Partial<Record<ThemeImageSlot, ThemeImage>> } {
  const next = pageLook(settings);
  if (fontScale !== undefined) next.fontScale = fontScale;
  const key = JSON.stringify(next);
  const look = useMemo(() => ({ ...next, images: themeImages(next.theme) }), [key]);
  const isKnown = settings?.app != null;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (isKnown) return paint(look, root);
    root.style.setProperty("--hud-font-scale", String(look.fontScale));
  }, [look, isKnown]);
  return look;
}
