import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { fakeHost, listed, run, startCore } from "../testing/core-page";
import { FOLDER_EXIST_ROWS } from "./folder-exist";

const made: string[] = [];
afterEach(() => { for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true }); });

it("answers for remembered folders only", async () => {
  const folder = mkdtempSync(join(tmpdir(), "picky-folders-"));
  made.push(folder);
  const file = join(folder, "a.txt");
  writeFileSync(file, "");
  const gone = join(folder, "gone");
  const context = { dock: { state: () => ({ folders: { pinned: [folder], recent: [file, gone], frequent: [] } }) } } as unknown as Parameters<(typeof FOLDER_EXIST_ROWS)["folders.exist"]["run"]>[1];
  expect(await FOLDER_EXIST_ROWS["folders.exist"].run({ cwds: [folder, file, gone, tmpdir()] }, context)).toEqual({ exist: { [folder]: true, [file]: false, [gone]: false, [tmpdir()]: false } });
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
  const sent = host.commandsOf("followUp") as unknown as Array<{ text: string; context?: { replyTo?: object } }>;
  expect(sent.map(({ text, context }) => [text, context?.replyTo])).toEqual([["Why?", replyTo], ["/skill:release now", undefined]]);
  const [{ text }] = host.commandsOf("scheduleMessage") as unknown as [{ text: string }];
  expect(text.indexOf("Quoted words")).toBeGreaterThanOrEqual(0);
  expect(text.indexOf("Quoted words")).toBeLessThan(text.indexOf("Later"));
});
