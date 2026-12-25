// parity: P11-103
import { expect, it } from "vitest";
import { BrowserHubShell } from "./shell";

/** As much of a window as the shell looks at. */
const windowWith = (part: object): Window => Object.assign(new EventTarget(), { document: Object.assign(new EventTarget(), { hidden: false }) }, part) as unknown as Window;

it("hands a web address to Picky's shell where there is one, and to the browser's own tab without it", () => {
  const [told, opened]: [string[], unknown[][]] = [[], []];
  const open = (...values: unknown[]): null => { opened.push(values); return null; };
  const state = { isVisible: true, displays: [] };
  new BrowserHubShell(windowWith({ open, pickyHub: { state, onState: () => undefined, openExternal: (url: string) => { told.push(url); } } })).openExternal("https://a.example");
  expect([told, opened]).toEqual([["https://a.example"], []]);
  new BrowserHubShell(windowWith({ open })).openExternal("https://b.example");
  expect(opened).toEqual([["https://b.example", "_blank", "noopener,noreferrer"]]);
});
