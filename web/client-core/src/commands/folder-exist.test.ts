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
it("takes a folder whose drive does not answer within a second for gone, and does not ask it again meanwhile", async () => {
  vi.useFakeTimers();
  try {
    const asked: string[] = [];
    let wake = (): void => undefined;
    const rows = folderExistRows((path) => { asked.push(path); return path === "Z:\\off" ? new Promise((resolve) => { wake = () => resolve(true); }) : Promise.resolve(true); });
    const context = { dock: { state: () => ({ folders: { pinned: ["Z:\\off"], recent: ["C:\\here"], frequent: [] } }) } };
    const ask = () => rows["folders.exist"].run({ cwds: ["Z:\\off", "C:\\here"] }, context);
    let answer: unknown;
    const first = ask().then((came) => { answer = came; });
    await vi.advanceTimersByTimeAsync(999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await first;
    expect(answer).toEqual({ exist: { "Z:\\off": false, "C:\\here": true } });
    const second = ask();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await second).toEqual(answer);
    expect(asked).toEqual(["Z:\\off", "C:\\here", "C:\\here"]);
    wake();
    await vi.advanceTimersByTimeAsync(0);
    const third = ask();
    wake();
    expect(await third).toEqual({ exist: { "Z:\\off": true, "C:\\here": true } });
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
