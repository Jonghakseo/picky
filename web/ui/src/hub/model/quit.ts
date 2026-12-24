/** The choices behind the sidebar's last button (`PickyQuitMenuItem`, `PickyHubSidebarFooter`). */

export type QuitChoice = "quit" | "restart" | "quitKeepingBackground" | "quitStoppingBackground";

export interface QuitState {
  /** A changed setting only applies at the next start. */
  requiresRestart: boolean;
  hostRunsInBackground: boolean;
}

export const QUIT_TITLE_KEY: Record<QuitChoice, string> = {
  quit: "common.quit",
  restart: "common.restart",
  quitKeepingBackground: "hub.menu.quitKeepingBackground",
  quitStoppingBackground: "hub.menu.quitStoppingBackground",
};

export function quitChoices({ requiresRestart, hostRunsInBackground }: QuitState): QuitChoice[] {
  if (!hostRunsInBackground) return [requiresRestart ? "restart" : "quit"];
  return requiresRestart ? ["quitKeepingBackground", "restart", "quitStoppingBackground"] : ["quitKeepingBackground", "quitStoppingBackground"];
}

export const isDestructive = (choice: QuitChoice): boolean => choice !== "restart";
export const quitDialogTitleKey = ({ requiresRestart }: QuitState): string => (requiresRestart ? "footer.restart.title" : "footer.quit.title");

/** While the Host runs in the background, the text says what each choice leaves running. */
export function quitDialogBodyKey({ requiresRestart, hostRunsInBackground }: QuitState): string {
  if (requiresRestart) return hostRunsInBackground ? "footer.restart.backgroundBody" : "footer.restart.body";
  return hostRunsInBackground ? "footer.quit.backgroundBody" : "footer.quit.body";
}
