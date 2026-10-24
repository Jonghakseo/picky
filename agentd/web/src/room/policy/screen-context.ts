/**
 * Rows of the screen-context details, in the HUD's reading order
 * (PickyScreenContextDetailsPresentation in
 * Picky/HUD/Conversation/Bubbles/PickyScreenContextThumbnailsView.swift).
 * Empty fields are left out.
 */
import type { PickyScreenContextAttachment } from "../../../../src/protocol";
import { t } from "../i18n";

export interface ScreenContextRow {
  label: string;
  value: string;
  /** The selected text shows two lines; the rest wrap up to three. */
  clamp: 2 | 3;
}

type Screenshot = PickyScreenContextAttachment["screenshots"][number];

export function screenName(screenshot: Screenshot): string {
  const name = screenshot.isCursorScreen
    ? t("hud.screenContext.details.screen.cursor")
    : t("hud.screenContext.details.screen.other");
  return screenshot.widthInPixels && screenshot.heightInPixels
    ? `${name} ${screenshot.widthInPixels}×${screenshot.heightInPixels}`
    : name;
}

export function screenContextRows(attachment: PickyScreenContextAttachment, locale: "ko" | "en"): ScreenContextRow[] {
  const rows: ScreenContextRow[] = [];
  const add = (label: string, value: string | undefined, clamp: 2 | 3 = 3) => {
    const trimmed = value?.trim();
    if (trimmed) rows.push({ label, value: trimmed, clamp });
  };
  add(t("hud.screenContext.details.app"), attachment.appName);
  add(t("hud.screenContext.details.window"), attachment.windowTitle);
  add(t("hud.screenContext.details.url"), attachment.url);
  add(t("hud.screenContext.details.selection"), attachment.selectedText ? `“${attachment.selectedText}”` : undefined, 2);
  add(t("hud.screenContext.details.screens"), attachment.screenshots.map(screenName).join(" · "));
  add(t("hud.screenContext.details.captured"), capturedText(attachment.capturedAt, locale));
  return rows;
}

function capturedText(value: string | undefined, locale: "ko" | "en"): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
}
