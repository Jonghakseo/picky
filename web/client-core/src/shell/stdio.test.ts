import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { until } from "../testing/fake-host";
import { StdioShell } from "./stdio";

it("asks a shell to verify the user for as long as they take, and takes nothing but a plain yes", async () => {
  const [input, output] = [new PassThrough(), new PassThrough()];
  const shell = new StdioShell(input, output, { onMessage: () => {}, onEnd: () => {}, onUnreadable: () => {} }, 20);
  shell.listen();
  let written = "";
  output.setEncoding("utf8").on("data", (chunk: string) => { written += chunk; });
  const calls = () => written.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id: number; method: string; args: unknown });
  const request = { purpose: "show", itemName: "Deploy" } as const;
  const answer = async (part: object): Promise<boolean | string> => {
    const count = calls().length;
    const asked = shell.verifyUser(request).catch((error: Error) => error.message);
    await until("the shell is asked", () => calls().length > count);
    // Longer than any other call may take.
    await new Promise((resolve) => setTimeout(resolve, 50));
    input.write(`${JSON.stringify({ type: "answer", id: calls().at(-1)!.id, ...part })}\n`);
    return await asked;
  };
  expect([await answer({ value: true }), await answer({ value: false }), await answer({}), await answer({ value: "true" })]).toEqual([true, false, false, false]);
  expect(await answer({ error: "This shell cannot do verifyUser." })).toBe("This shell cannot do verifyUser.");
  expect(calls()[0]).toMatchObject({ type: "call", method: "verifyUser", args: request });
  void shell.copySecret("s").catch(() => {});
  await until("the copy is asked", () => calls().at(-1)?.method === "copySecret");
  expect(calls().at(-1)).toMatchObject({ args: { text: "s" } });
  input.end();
});
