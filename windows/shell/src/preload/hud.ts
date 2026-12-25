/** Gives the HUD page `window.pickyHud` (web/desktop/src/page/shell.ts) and nothing else. */
import { contextBridge } from "electron";
import type { HudBridge } from "../../../../web/desktop/src/page/shell";
import { argument } from "./channels";
import { answerFlush, hear, keepStorage, tell } from "./page";

const onFlush = answerFlush(keepStorage());
const bridge: HudBridge = {
  display: argument(process.argv, "display") ?? "",
  home: argument(process.argv, "home") ?? "",
  onPointer: (listener) => hear("hud:pointer", (point) => listener(point ?? undefined)),
  setHitShapes: (shapes) => tell("hud:shapes", shapes),
  setShown: (shown) => tell("hud:shown", shown),
  setKeyboard: (wanted) => tell("hud:keyboard", wanted),
  openExternal: (url) => tell("page:external", url),
  onFlush,
};
contextBridge.exposeInMainWorld("pickyHud", bridge);
