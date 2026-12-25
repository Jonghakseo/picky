/** The icon in the notification area, with what the Mac's menu bar item offers (Picky/App/PickyStatusItemController.swift). */
import { Menu, Tray, type MenuItemConstructorOptions, type NativeImage } from "electron";
import { words, type Language } from "./words";

export interface TrayState {
  language: Language;
  /** Of the display with the pointer. Undefined until the settings are known. */
  isDockVisible: boolean | undefined;
  appearance: "light" | "dark" | undefined;
}

export interface TrayActions {
  open(): void;
  setDockVisible(isVisible: boolean): void;
  setAppearance(appearance: "light" | "dark"): void;
  quit(): void;
}

export function trayMenu({ language, isDockVisible, appearance }: TrayState, actions: TrayActions): MenuItemConstructorOptions[] {
  const say = words(language);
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
    { label: say("quit"), click: () => actions.quit() },
  ];
}

export function createTray(icon: NativeImage, read: () => TrayState, actions: TrayActions): Tray {
  const tray = new Tray(icon);
  tray.setToolTip("Picky");
  tray.on("click", () => actions.open());
  // Built at each opening, as on the Mac: it says what is so now.
  tray.on("right-click", () => tray.popUpContextMenu(Menu.buildFromTemplate(trayMenu(read(), actions))));
  return tray;
}
