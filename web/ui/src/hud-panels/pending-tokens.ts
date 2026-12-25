/** `PickyHUDExpansion.duration`. */
export const FADE_MS = 220;

/**
 * Sizes these panels draw with that no design token carries, each with its Swift source. hud-panels.css reads them as the
 * variables below; the root element of every panel sets them (`panelStyle`).
 */
const PENDING = {
  /** Toasts and the report window's notice fade in and out. */
  "--pn-fade": `${FADE_MS}ms`,
  /** PickyReportWindowComponents.swift, `PickyReportToolButtonBody`: glyph, side, and opacity while disabled. */
  "--pn-tool-glyph": "12.5px",
  "--pn-tool-side": "28px",
  "--pn-tool-disabled": "0.45",
  /** PickyMeetingCardView.swift, `PickyMeetingCardButton`, `PickyMeetingCardComposer`. */
  "--pn-meeting-button": "26px",
  "--pn-meeting-field": "34px",
  "--pn-meeting-scroll": "480px",
  /** PickyMeetingHandoffSheet.swift: the panel's width. */
  "--pn-handoff-width": "360px",
  /** PickyMeetingActionRowView.swift, `PickyMeetingActionRowStyle.hud`: tags and buttons. */
  "--pn-chip": "22px",
  /** PickyHUDArchivedSessionsListView.swift: `listMaxHeight`. PickyArtifactTrayView.swift: the tray's width and height. */
  "--pn-archive-height": "280px",
  "--pn-tray-width": "320px",
  "--pn-tray-height": "320px",
} as const;

export const panelStyle: Readonly<Record<string, string>> = PENDING;

/** How long a copy button shows its check (PickyToolCallPanelView.swift, PickyReportViewer.swift). */
export const COPIED_MS = 1_500;
/** Text stops following the newest item when the reader is further than this from the end (`DS.Spacing.space6`). */
export const FOLLOW_DISTANCE = 24;
/** Lines of the history window's text block before it scrolls (`PickyToolHistoryTextBlock.viewportHeight`). */
export const TEXT_BLOCK_LINES = 16;
