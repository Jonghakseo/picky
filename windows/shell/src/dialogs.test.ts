/** What the system's dialogs are asked for, and what comes back of them. */
import type { OpenDialogOptions } from "electron";
import { expect, it, vi } from "vitest";
import { Dialogs } from "./dialogs";

const asked: OpenDialogOptions[] = [];
const answer = { filePaths: [] as string[], opened: Promise.resolve() };
const owner = { focus: vi.fn() };
const dialogs = new Dialogs<typeof owner>({
  language: () => "en",
  withOwner: (ask) => ask(owner),
  show: async (_owner, options) => {
    asked.push(options);
    await answer.opened;
    return { filePaths: answer.filePaths };
  },
});

it("a file to import is one of several, files only, in a dialog that says what they are for", async () => {
  answer.filePaths = ["C:\\a.m4a", "C:\\b.txt"];
  expect(await dialogs.chooseFiles({ extensions: ["m4a", "txt"], use: "meetingImport" })).toEqual(["C:\\a.m4a", "C:\\b.txt"]);
  expect(asked.at(-1)).toEqual({ title: "Import File", buttonLabel: "Import", properties: ["openFile", "multiSelections"], filters: [{ name: "*.m4a, *.txt", extensions: ["m4a", "txt"] }] });
  answer.filePaths = [];
  expect(await dialogs.chooseFiles({ extensions: ["m4a"], use: "meetingImport" })).toEqual([]);
});

it("one file and one folder come back alone, and nothing for a dialog that was closed", async () => {
  answer.filePaths = ["C:\\logins.csv"];
  expect([await dialogs.chooseFile({ extensions: ["csv"] }), asked.at(-1)!.properties]).toEqual(["C:\\logins.csv", ["openFile"]]);
  expect([await dialogs.chooseFolder({ use: "newPickle" }), asked.at(-1)!.properties]).toEqual(["C:\\logins.csv", ["openDirectory", "createDirectory"]]);
  answer.filePaths = [];
  expect([await dialogs.chooseFile({ extensions: ["csv"] }), await dialogs.chooseFolder({})]).toEqual([null, null]);
});

it("a second request brings the open dialog to the front and gets nothing", async () => {
  let close = (): void => undefined;
  answer.opened = new Promise((resolve) => { close = resolve; });
  answer.filePaths = ["C:\\a.m4a"];
  const first = dialogs.chooseFiles({ extensions: ["m4a"], use: "meetingImport" });
  const count = asked.length;
  expect([await dialogs.chooseFile({ extensions: ["csv"] }), await dialogs.chooseFiles({ extensions: ["m4a"], use: "meetingImport" }), asked.length]).toEqual([null, [], count]);
  expect(owner.focus).toHaveBeenCalledTimes(2);
  close();
  expect(await first).toEqual(["C:\\a.m4a"]);
});
