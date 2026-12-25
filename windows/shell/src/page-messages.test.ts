/** What a page says reaches the shell only from a page of ours, and an address goes to the user's browser. */
import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { PageMessages, type MessageWindow } from "./page-messages";

function started() {
  const ipc = new EventEmitter();
  const opened: string[] = [];
  const dropped: unknown[] = [];
  const state = { storage: () => ({}), setStorage: () => undefined };
  const messages = new PageMessages(state, (_text, details) => { dropped.push(details); }, { ipc, openExternal: async (url) => { opened.push(url); } });
  const page = { sender: "hub" };
  const window: MessageWindow = { isFrom: (event) => Object.is(event, page), window: Object.assign(new EventEmitter(), { isDestroyed: () => false }), contents: { isCrashed: () => false }, send: () => undefined };
  messages.add(window, "hub", {});
  return { opened, dropped, say: (value: unknown) => ipc.emit("page:external", page, value), stranger: (value: unknown) => ipc.emit("page:external", { sender: "other" }, value) };
}

// parity: P11-103
it("opens a page's web address in the default browser, and nothing else", () => {
  const { opened, dropped, say, stranger } = started();
  say("https://www.notion.so/team/pricing");
  expect(opened).toEqual(["https://www.notion.so/team/pricing"]);
  for (const other of ["file:///C:/Windows/System32/calc.exe", "ms-msdt:/id", "picky://hub"]) say(other);
  say(7);
  stranger("https://example.com");
  expect(opened).toHaveLength(1);
  expect(dropped).toEqual([{ channel: "page:external", isKnown: true }, { channel: "page:external", isKnown: false }]);
});
