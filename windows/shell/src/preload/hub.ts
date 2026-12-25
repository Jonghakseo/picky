/** Gives the Hub's page, and the windows of one document, `window.pickyHub` (web/desktop/src/page/shell.ts) and nothing else. */
import { contextBridge, webUtils } from "electron";
import type { HubBridge, HubWindowState } from "../../../../web/desktop/src/page/shell";
import { argument } from "./channels";
import { hear, keepStorage, tell } from "./page";

keepStorage();
let state = JSON.parse(argument(process.argv, "state") ?? '{"isVisible":true,"displays":[]}') as HubWindowState;
const listeners: Array<(state: HubWindowState) => void> = [];
hear("hub:state", (next) => {
  state = next;
  for (const listener of listeners) listener(next);
});
let leave: (() => Promise<void>) | undefined;
// A page without anything to store, or that has not started yet, holds nothing up.
hear("page:leave", () => void Promise.resolve(leave?.()).catch(() => undefined).finally(() => tell("page:left", null)));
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
  pathOf: (file) => webUtils.getPathForFile(file) || undefined,
  quit: (choice) => tell("hub:quit", choice),
  onLeave: (listener) => { leave = listener; },
};
contextBridge.exposeInMainWorld("pickyHub", bridge);
