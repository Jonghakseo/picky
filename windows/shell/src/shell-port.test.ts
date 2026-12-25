import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import { StdioShell, type ToShell } from "../../../web/client-core/src/shell/stdio";
import type { ToCore } from "./core-process";
import { answerCall } from "./shell-port";

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-076, P24-084
it("hears over the pipe that the taskbar button should ask for a look, and that it should stop; a shell without one stays quiet", async () => {
  const output = new PassThrough();
  const core = new StdioShell(new PassThrough(), output, { onMessage: () => {}, onEnd: () => {}, onUnreadable: () => {} });
  core.requestAttention(true);
  core.requestAttention(false);
  const calls = String(output.read()).trim().split("\n").map((line) => JSON.parse(line) as Extract<ToShell, { type: "call" }>);
  const [wanted, answers]: [boolean[], ToCore[]] = [[], []];
  for (const call of calls) await answerCall({ requestAttention: (isWanted) => void wanted.push(isWanted) } as ShellPort, call, (message) => void answers.push(message));
  for (const call of calls) await answerCall({} as ShellPort, call, (message) => void answers.push(message));
  expect([wanted, answers]).toEqual([[true, false], []]);
});
