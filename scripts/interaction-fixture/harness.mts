// Talks to the compiled Swift machines: one JSON object per line each way.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface Harness {
  ask(input: unknown): Promise<any>;
  end(): void;
}

export function startHarness(executable: string): Harness {
  const child = spawn(executable, { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async ask(input) {
      child.stdin.write(`${JSON.stringify(input)}\n`);
      const { value, done } = await lines.next();
      if (done) throw new Error("the Swift harness ended");
      return JSON.parse(value);
    },
    end: () => void child.stdin.end(),
  };
}
