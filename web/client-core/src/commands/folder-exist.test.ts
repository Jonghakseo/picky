import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { fakeHost, listed, run, startCore } from "../testing/core-page";
import type { SentCommand } from "../testing/fake-host";
import { FOLDER_EXIST_ROWS, folderExistRows } from "./folder-exist";

const made: string[] = [];
afterEach(() => { for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true }); });

it("answers for remembered folders only", async () => {
  const folder = mkdtempSync(join(tmpdir(), "picky-folders-"));
  made.push(folder);
  const file = join(folder, "a.txt");
  writeFileSync(file, "");
  const gone = join(folder, "gone");
  const context = { dock: { state: () => ({ folders: { pinned: [folder], recent: [file, gone], frequent: [] } }) } };
  expect(await FOLDER_EXIST_ROWS["folders.exist"].run({ cwds: [folder, file, gone, tmpdir()] }, context)).toEqual({ exist: { [folder]: true, [file]: false, [gone]: false, [tmpdir()]: false } });
});

// parity: P11-075, P11-076
it("lets no drive that does not answer make the folders of another one gone, or take more than one thread", async () => {
  vi.useFakeTimers();
  try {
    const off = ["Z:\\a", "Z:\\b", "Z:\\c", "Z:\\d", "Z:\\e"];
    const here = ["C:\\one", "C:\\two", "D:\\three"];
    const asked: string[] = [];
    let answering = 0;
    let most = 0;
    let wake: Array<(isThere: boolean) => void> = [];
    // As the system has it: four threads, and one that waits for the drive is taken.
    const rows = folderExistRows(async (path) => {
      asked.push(path);
      answering += 1;
      most = Math.max(most, answering);
      const isThere = answering > 4 ? new Promise<boolean>(() => undefined) : path.startsWith("Z:") ? new Promise<boolean>((resolve) => { wake.push(resolve); }) : Promise.resolve(path !== "C:\\two");
      return await isThere.finally(() => { answering -= 1; });
    });
    const context = { dock: { state: () => ({ folders: { pinned: off, recent: here, frequent: [] } }) } };
    const ask = async (): Promise<unknown> => {
      const answer = rows["folders.exist"].run({ cwds: [...off, ...here] }, context);
      await vi.advanceTimersByTimeAsync(1_000);
      return (await answer).exist;
    };
    // The one that was asked is gone; those behind it are unknown, which a page offers.
    const first = { "Z:\\a": false, "C:\\one": true, "C:\\two": false, "D:\\three": true };
    expect(await ask()).toEqual(first);
    expect([most, asked.filter((path) => path.startsWith("Z:"))]).toEqual([2, ["Z:\\a"]]);
    // Asked again while it still does not answer: no second thread for it, and the others are read anew.
    expect(await ask()).toEqual(first);
    expect(asked).toEqual(["Z:\\a", ...here.filter((path) => path !== "D:\\three"), "D:\\three", "C:\\one", "C:\\two", "D:\\three"]);
    // The drive is back.
    for (const answer of wake) answer(true);
    wake = [];
    const all = rows["folders.exist"].run({ cwds: off }, context);
    for (let turn = 0; turn < off.length; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
      for (const answer of wake.splice(0)) answer(true);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(await all).toEqual({ exist: Object.fromEntries(off.map((path) => [path, true])) });
  } finally {
    vi.useRealTimers();
  }
});

it("answers a page after a second, also when nothing answers", async () => {
  vi.useFakeTimers();
  try {
    const rows = folderExistRows(() => new Promise(() => undefined));
    const cwds = ["Y:\\a", "Z:\\a", "\\\\server\\share\\a", "Z:\\b"];
    let answer: unknown;
    void rows["folders.exist"].run({ cwds }, { dock: { state: () => ({ folders: { pinned: cwds, recent: [], frequent: [] } }) } }).then((came) => { answer = came; });
    await vi.advanceTimersByTimeAsync(999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toEqual({ exist: { "Y:\\a": false, "Z:\\a": false } });
  } finally {
    vi.useRealTimers();
  }
});

// parity: P02-152
it("a reply to a message is left out of a slash command, and stands above the words of a timed message", async () => {
  const host = await fakeHost();
  host.add({ id: "a", status: "completed" });
  const page = startCore(host);
  await listed(page);
  const replyTo = { role: "assistant" as const, excerpt: "Quoted words" };
  await run(page, "session.send", { sessionId: "a", kind: "followUp", text: "Why?", replyTo });
  await run(page, "session.send", { sessionId: "a", kind: "followUp", text: "/skill:release now", replyTo });
  await run(page, "session.schedule", { sessionId: "a", text: "Later", delayMs: 60_000, replyTo });
  const sent = host.commandsOf("followUp") as Array<SentCommand & { text: string; context?: { replyTo?: object } }>;
  expect(sent.map(({ text, context }) => [text, context?.replyTo])).toEqual([["Why?", replyTo], ["/skill:release now", undefined]]);
  const [{ text }] = host.commandsOf("scheduleMessage") as [SentCommand & { text: string }];
  expect(text.indexOf("Quoted words")).toBeGreaterThanOrEqual(0);
  expect(text.indexOf("Quoted words")).toBeLessThan(text.indexOf("Later"));
});
