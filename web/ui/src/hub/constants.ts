/**
 * Hub values that the token files do not carry, because Swift writes them inside a view. Each names its source. Everything
 * else comes from `styles/desktop-tokens.css` and `desktop/tokens/hub.ts`.
 */

/** The most a row's control takes, by row (`controlMaxWidth` in CompanionPanelSettingsView, PickyMainAgentSettingsContent, ...). */
export const CONTROL_WIDTH = {
  /** PickyHubTheme.Control.maximumFieldWidth */
  standard: 320,
  /** PickyHubSettingsLayout.nativeMenuWidth, the slot of the device control card */
  menu: 180,
  /** PickyHubSettingsLayout.pairedControlWidth */
  paired: 360,
  /** pairedControlWidth + Spacing.field * 3 (PickyMainAgentSettingsContent.agentCard) */
  nameEditor: 408,
  /** The update, theme, account and shortcut rows */
  wide: 420,
  /** pairedControlWidth + Spacing.field * 4 (CompanionPanelSettingsView.providerRow) */
  provider: 424,
} as const;
/** Menu widths, bezel included (PickyHubSettingsLayout). */
export const MENU_WIDTH = { standard: 180, model: 220, reasoning: 136, transcriber: 260, paired: 360, field: 328 } as const;
/** `present(width:)` of each dialog (PickyHubRootView, PickyHubSettingsPage, PickyHubRemote*). */
export const DIALOG_WIDTH = { confirm: 430, telegram: 460, feedback: 480, standard: 540 } as const;
/** `scheduleSaveStatusReset` in CompanionPanelSettingsView. */
export const SAVED_NOTE_MS = 1_600;
/** `copyCode` in PickySettingsOAuthProviderRow. */
export const COPIED_NOTE_MS = 1_200;
/** `pendingDeleteWindow` in PickyHUDArchivedSessionsListView. */
export const DELETE_ARMED_MS = 4_000;
/** `task(id: shouldRefreshStatistics)` in PickyHubRootView. */
export const STATISTICS_REFRESH_MS = 30_000;
/** Font scale from which the two choice cards always stack (PickyDispatchModeChoiceView, PickyGroqModelChoiceView). */
export const STACKED_CHOICES_SCALE = 1.3;
/** Two choice cards of at least 160 points and the gap between them (`horizontalChoiceMinimumWidth`). */
export const SIDE_BY_SIDE_CHOICES_WIDTH = 328;
