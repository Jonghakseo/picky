/** What the tray icon offers (`PickyStatusItemController`). */
import type { MenuItemConstructorOptions } from "electron";
import { words, type Language } from "./words";

export interface TrayState {
  language: Language;
  /** Of the display with the pointer. Undefined until the settings are known. */
  isDockVisible: boolean | undefined;
  appearance: "light" | "dark" | undefined;
  /** A setting waits for the next start: the last item restarts, as the Hub's sidebar does. */
  requiresRestart: boolean;
}

export interface TrayActions {
  open(): void;
  setDockVisible(isVisible: boolean): void;
  setAppearance(appearance: "light" | "dark"): void;
  quit(choice: "quit" | "restart"): void;
}

export function trayMenu({ language, isDockVisible, appearance, requiresRestart }: TrayState, actions: TrayActions): MenuItemConstructorOptions[] {
  const say = words(language);
  const ending = requiresRestart ? "restart" : "quit";
  return [
    { label: say("open"), click: () => actions.open() },
    { type: "separator" },
    { label: say(isDockVisible === false ? "showDock" : "hideDock"), enabled: isDockVisible !== undefined, click: () => actions.setDockVisible(isDockVisible === false) },
    {
      label: say("appearance"),
      enabled: appearance !== undefined,
      submenu: (["light", "dark"] as const).map((mode) => ({ label: say(mode), type: "radio", checked: appearance === mode, click: () => actions.setAppearance(mode) })),
    },
    { type: "separator" },
    { label: say(ending), click: () => actions.quit(ending) },
  ];
}
