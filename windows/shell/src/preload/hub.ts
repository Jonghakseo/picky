/** Gives the Hub's page, and the windows of one document, `window.pickyHub` (web/desktop/src/page/shell.ts) and nothing else. */
import { contextBridge, webUtils } from "electron";
import type { HubBridge, HubWindowState } from "../../../../web/desktop/src/page/shell";
import { argument } from "./channels";
import { answerFlush, hear, keepStorage, tell } from "./page";

const onFlush = answerFlush(keepStorage());
let state = JSON.parse(argument(process.argv, "state") ?? '{"isVisible":true,"displays":[]}') as HubWindowState;
const listeners: Array<(state: HubWindowState) => void> = [];
hear("hub:state", (next) => {
  state = next;
  for (const listener of listeners) listener(next);
});
const bridge: HubBridge = {
  version: argument(process.argv, "version") ?? "",
  state,
  // What changed between the window's start and now is told at once.
  onState: (listener) => {
    listeners.push(listener);
    listener(state);
  },
  onOpen: (listener) => {
    const stop = hear("hub:open", listener);
    tell("hub:listening", null);
    return stop;
  },
  close: () => tell("hub:close", null),
  openExternal: (url) => tell("page:external", url),
  onFlush,
  pathOf: (file) => webUtils.getPathForFile(file) || undefined,
  quit: (choice) => tell("hub:quit", choice),
};
contextBridge.exposeInMainWorld("pickyHub", bridge);
