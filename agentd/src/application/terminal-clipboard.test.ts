/**
 * A background Host's daemon copies for itself what an extension asks the terminal to copy, and keeps escape sequences out of the log
 * (the same rules as the app's `PickyTerminalOutputInterceptor`).
 */
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { filterTerminalOutput, TerminalClipboardFilter } from "./terminal-clipboard.js";

const osc52 = (text: string, terminator = "\x07") => `\x1b]52;c;${Buffer.from(text).toString("base64")}${terminator}`;

function setup() {
  const copied: string[] = [];
  const filter = new TerminalClipboardFilter((text) => copied.push(text));
  const run = (...chunks: string[]) => chunks.map((chunk) => filter.process(Buffer.from(chunk)).toString()).join("");
  return { copied, run };
}

describe("a daemon's stdout with terminal sequences", () => {
  // parity: P21-059
  it("copies an OSC 52 request, ended by BEL or ST, and leaves a note instead of the sequence", () => {
    const { copied, run } = setup();

    const logged = run(`before ${osc52("안녕 clipboard")} middle ${osc52("second", "\x1b\\")} after\n`);

    expect(copied).toEqual(["안녕 clipboard", "second"]);
    expect(logged).toBe("before [Picky intercepted OSC52 clipboard request: 12 chars]\n middle [Picky intercepted OSC52 clipboard request: 6 chars]\n after\n");
  });

  it("finds a sequence split across writes, including one split right after its ESC", () => {
    const { copied, run } = setup();
    const sequence = osc52("split across writes");

    const logged = run("line\x1b", sequence.slice(1, 9), sequence.slice(9), "\n");

    expect(copied).toEqual(["split across writes"]);
    expect(logged).toBe("line[Picky intercepted OSC52 clipboard request: 19 chars]\n\n");
  });

  it("copies nothing for other OSC sequences or a malformed request, and still keeps them out of the log", () => {
    const { copied, run } = setup();

    expect(run("\x1b]0;window title\x07")).toBe("[Picky stripped terminal OSC sequence: OSC 0]\n");
    expect(run("\x1b]52;c\x07")).toBe("[Picky ignored malformed OSC52 clipboard request]\n");
    expect(copied).toEqual([]);
  });

  it("passes plain output through unchanged", () => {
    const { run } = setup();
    expect(run("plain log line\n", "another\n")).toBe("plain log line\nanother\n");
  });
});

describe("routing a stream through the filter", () => {
  it("writes the filtered bytes and still calls each write back", async () => {
    const stream = new PassThrough();
    const received: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => received.push(chunk));
    const copied: string[] = [];
    filterTerminalOutput(stream, new TerminalClipboardFilter((text) => copied.push(text)));

    const calledBack = await new Promise<number>((resolve) => {
      let count = 0;
      const done = () => { count += 1; if (count === 2) resolve(count); };
      stream.write(`log ${osc52("copied")}\n`, done);
      // A write that is only the start of a sequence produces no bytes yet.
      stream.write("\x1b]52;c;", "utf8", done);
    });

    expect(calledBack).toBe(2);
    expect(Buffer.concat(received).toString()).toBe("log [Picky intercepted OSC52 clipboard request: 6 chars]\n\n");
    expect(copied).toEqual(["copied"]);
  });
});
