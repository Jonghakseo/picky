/** The icon in the notification area, with what the Mac's menu bar item offers (Picky/App/PickyStatusItemController.swift). */
import { Menu, Tray, type NativeImage } from "electron";
import { trayMenu, type TrayActions, type TrayState } from "./tray-menu";

export function createTray(icon: NativeImage, read: () => TrayState, actions: TrayActions): Tray {
  const tray = new Tray(icon);
  tray.setToolTip("Picky");
  tray.on("click", () => actions.open());
  // Built at each opening, as on the Mac: it says what is so now.
  tray.on("right-click", () => tray.popUpContextMenu(Menu.buildFromTemplate(trayMenu(read(), actions))));
  return tray;
}
