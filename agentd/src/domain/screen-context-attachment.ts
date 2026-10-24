import type { PickyContextPacket, PickyScreenContextAttachment } from "../protocol.js";

/** Long selections stay readable in the details popover without bloating the journal. */
export const SCREEN_CONTEXT_SELECTED_TEXT_LIMIT = 2_000;

/**
 * The screen context a user message actually carried, or `undefined` when no screenshot went with
 * it. `imagePaths` is what the prompt handed to the model; only those screenshots are kept, so a
 * screen the user left out (or that the prompt dropped) never shows up as "sent". The cursor
 * screen comes first, matching how the prompt describes the primary screen.
 */
export function screenContextAttachment(
  context: PickyContextPacket | undefined,
  imagePaths: readonly string[],
): PickyScreenContextAttachment | undefined {
  if (!context || imagePaths.length === 0) return undefined;
  const sent = new Set(imagePaths);
  const screenshots = context.screenshots
    .filter((screenshot) => sent.has(screenshot.path))
    .map((screenshot, index) => ({ screenshot, index }))
    .sort((left, right) => Number(right.screenshot.isCursorScreen === true) - Number(left.screenshot.isCursorScreen === true) || left.index - right.index)
    .map(({ screenshot }) => ({
      path: screenshot.path,
      ...(screenshot.label ? { label: screenshot.label } : {}),
      ...(screenshot.screenshotWidthInPixels ? { widthInPixels: screenshot.screenshotWidthInPixels } : {}),
      ...(screenshot.screenshotHeightInPixels ? { heightInPixels: screenshot.screenshotHeightInPixels } : {}),
      ...(screenshot.isCursorScreen ? { isCursorScreen: true } : {}),
    }));
  if (screenshots.length === 0) return undefined;
  const appName = nonEmpty(context.activeApp?.name);
  const windowTitle = nonEmpty(context.activeWindow?.title) ?? nonEmpty(context.browser?.title);
  const url = nonEmpty(context.browser?.url);
  const selectedText = truncate(nonEmpty(context.selectedText) ?? nonEmpty(context.browser?.selectedText));
  return {
    screenshots,
    ...(appName ? { appName } : {}),
    ...(windowTitle ? { windowTitle } : {}),
    ...(url ? { url } : {}),
    ...(selectedText ? { selectedText } : {}),
    capturedAt: context.capturedAt,
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function truncate(value: string | undefined): string | undefined {
  if (!value || value.length <= SCREEN_CONTEXT_SELECTED_TEXT_LIMIT) return value;
  return `${value.slice(0, SCREEN_CONTEXT_SELECTED_TEXT_LIMIT)}…`;
}
