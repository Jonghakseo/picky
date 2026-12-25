/** What the next start of the shell finds (`PickyDetachedPanelFramePersister`). */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { StateFile } from "./state-file";

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "picky-shell-state-")); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

// parity: P10-182
it("a window's place and size are there at the next start, each kind's own, and a damaged one costs no other", () => {
  const file = join(folder, "Shell", "state.json");
  const logged: string[] = [];
  const open = (): StateFile => new StateFile(file, (event) => void logged.push(event));
  const first = open();
  expect([first.frame("hub"), logged]).toEqual([undefined, []]);
  const hub = { x: 40, y: 50, width: 900, height: 700, isMaximized: false };
  first.setFrame("hub", { ...hub, x: 1 });
  first.setFrame("hub", hub);
  first.setFrame("report", { x: 5, y: 6, width: 500, height: 600 });
  const next = open();
  expect([next.frame("hub"), next.frame("report")]).toEqual([hub, { x: 5, y: 6, width: 500, height: 600 }]);
  writeFileSync(file, JSON.stringify({ frames: { hub: { x: "left" }, report: hub } }));
  expect([open().frame("hub"), open().frame("report")]).toEqual([undefined, hub]);
  writeFileSync(file, "{");
  expect([open().frame("report"), logged.at(-1)]).toEqual([undefined, "shell state not read"]);
});
