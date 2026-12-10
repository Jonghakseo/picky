/**
 * Terminal escape sequences in a daemon's own stdout (docs/host-background-mode.md, "앱이 없는 동안"). A Pi extension copies text the
 * way a terminal program does: it writes an OSC 52 sequence to stdout and expects the terminal to put the text on the clipboard. Under
 * the app mode, the app reads the daemons' stdout and does that (`PickyTerminalOutputInterceptor.swift`). A background Host gives its
 * daemons the log files as stdout, with nobody reading them, so the daemon does it itself: this filter takes every OSC sequence out of
 * what goes to the log, hands an OSC 52 copy to the clipboard, and leaves a short note in its place. The same rules as the app's.
 */

const ESC = 0x1b;
const OSC = 0x5d;
const BEL = 0x07;
const ST = 0x5c;
const MAX_BUFFERED_OSC_BYTES = 2_000_000;
const MAX_OSC52_PAYLOAD_BYTES = 1_000_000;

export class TerminalClipboardFilter {
  private buffered: Buffer = Buffer.alloc(0);

  /** `copy` puts the text on the clipboard. It must not throw; a failure is its own to report. */
  constructor(private readonly copy: (text: string) => void) {}

  /** The chunk with its complete OSC sequences replaced. An unfinished sequence is kept until the chunk that ends it. */
  process(chunk: Buffer): Buffer {
    if (chunk.length === 0) return chunk;
    const bytes = this.buffered.length > 0 ? Buffer.concat([this.buffered, chunk]) : chunk;
    this.buffered = Buffer.alloc(0);
    const output: Buffer[] = [];
    let cursor = 0;
    while (cursor < bytes.length) {
      const start = findOscStart(bytes, cursor);
      if (start === undefined) {
        // A trailing ESC may be the first half of a sequence the next chunk finishes.
        if (bytes[bytes.length - 1] === ESC) {
          output.push(bytes.subarray(cursor, bytes.length - 1));
          this.buffered = Buffer.from([ESC]);
        } else {
          output.push(bytes.subarray(cursor));
        }
        return Buffer.concat(output);
      }
      output.push(bytes.subarray(cursor, start));
      const terminator = findOscTerminator(bytes, start + 2);
      if (terminator === undefined) {
        if (bytes.length - start > MAX_BUFFERED_OSC_BYTES) {
          output.push(Buffer.from("[Picky dropped unterminated terminal OSC sequence]\n"));
        } else {
          this.buffered = Buffer.from(bytes.subarray(start));
        }
        return Buffer.concat(output);
      }
      output.push(Buffer.from(this.replacement(bytes.subarray(start + 2, terminator.start))));
      cursor = terminator.end;
    }
    return Buffer.concat(output);
  }

  private replacement(body: Buffer): string {
    const text = body.toString("utf8");
    if (Buffer.from(text, "utf8").compare(body) !== 0) return "[Picky stripped terminal OSC sequence]\n";
    if (text.startsWith("52;")) return this.clipboard(text);
    return `[Picky stripped terminal OSC sequence: OSC ${text.split(";", 1)[0] ?? "unknown"}]\n`;
  }

  private clipboard(body: string): string {
    const first = body.indexOf(";");
    const second = body.indexOf(";", first + 1);
    if (second < 0) return "[Picky ignored malformed OSC52 clipboard request]\n";
    const payload = body.slice(second + 1);
    const size = Buffer.byteLength(payload, "utf8");
    if (size > MAX_OSC52_PAYLOAD_BYTES) return `[Picky ignored oversized OSC52 clipboard request: ${size} bytes]\n`;
    const cleaned = payload.replace(/[^A-Za-z0-9+/=]/g, "");
    if (cleaned.length % 4 === 1) return "[Picky ignored invalid OSC52 clipboard request]\n";
    const decoded = Buffer.from(cleaned, "base64");
    const text = decoded.toString("utf8");
    if (Buffer.from(text, "utf8").compare(decoded) !== 0) return "[Picky ignored invalid OSC52 clipboard request]\n";
    this.copy(text);
    return `[Picky intercepted OSC52 clipboard request: ${[...text].length} chars]\n`;
  }
}

function findOscStart(bytes: Buffer, from: number): number | undefined {
  for (let index = from; index + 1 < bytes.length; index += 1) {
    if (bytes[index] === ESC && bytes[index + 1] === OSC) return index;
  }
  return undefined;
}

function findOscTerminator(bytes: Buffer, from: number): { start: number; end: number } | undefined {
  for (let index = from; index < bytes.length; index += 1) {
    if (bytes[index] === BEL) return { start: index, end: index + 1 };
    if (bytes[index] === ESC && bytes[index + 1] === ST) return { start: index, end: index + 2 };
  }
  return undefined;
}

/**
 * Routes a stream's writes through the filter. Only the bytes change: a write's callback still runs once the filtered bytes were
 * written, and an empty result writes nothing but still calls back.
 */
export function filterTerminalOutput(stream: NodeJS.WritableStream & { write: (...args: never[]) => boolean }, filter: TerminalClipboardFilter): void {
  const original = stream.write.bind(stream) as (chunk: Buffer, callback?: (error?: Error | null) => void) => boolean;
  const write = (chunk: unknown, encodingOrCallback?: unknown, callback?: unknown): boolean => {
    const encoding = typeof encodingOrCallback === "string" ? (encodingOrCallback as BufferEncoding) : undefined;
    const done = (typeof encodingOrCallback === "function" ? encodingOrCallback : callback) as ((error?: Error | null) => void) | undefined;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, encoding ?? "utf8") : Buffer.from(chunk as Uint8Array);
    const filtered = filter.process(bytes);
    if (filtered.length === 0) {
      if (done) queueMicrotask(() => done());
      return true;
    }
    return original(filtered, done);
  };
  (stream as { write: unknown }).write = write;
}
