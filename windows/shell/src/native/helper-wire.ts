/**
 * The shell's pipe to the native helper, as `web/client-core/src/native/helper-protocol.ts` (`ShellToHelperSchema`, `HelperToShellSchema`)
 * and `helper-frames.ts` describe it. Those files belong to the helper's package and are not merged yet; once they are, this file goes
 * and both are imported.
 */
export const HELPER_PROTOCOL = 1;

export type ShellToHelper =
  | { type: "hello"; protocol: number }
  /** `window`: its handle in decimal. Shapes in the page's pixels from the window's corner. An older revision is ignored. */
  | { type: "shapes.set"; window: string; revision: number; scale: number; shapes: ReadonlyArray<{ x: number; y: number; width: number; height: number; radius: number }> }
  | { type: "shapes.clear"; window: string }
  | { type: "pointer.feed"; isOn: boolean }
  | { type: "drawings.shown"; isShown: boolean }
  | { type: "drawings.hidden"; id: number; pixels: ReadonlyArray<{ x: number; y: number; rgb: [number, number, number] }> };

export type HelperToShell =
  | { type: "ready"; protocol: number; version: string }
  | { type: "displays" }
  | { type: "pointer"; point: { x: number; y: number } }
  | { type: "over"; window: string; isOver: boolean }
  | { type: "drawings.hide"; id: number }
  | { type: "drawings.show"; id: number };

const HEAD_BYTES = 8;
const MAX_PART_BYTES = 16 * 1024 * 1024;

/** The length of the JSON and of the bytes after it (none here), then the JSON. */
export function encodeFrame(message: ShellToHelper | HelperToShell): Buffer {
  const json = Buffer.from(JSON.stringify(message), "utf8");
  const head = Buffer.alloc(HEAD_BYTES);
  head.writeUInt32LE(json.length, 0);
  return Buffer.concat([head, json]);
}

export class FrameReader {
  private held: Buffer = Buffer.alloc(0);

  /** Throws for what cannot be a message. */
  push(piece: Buffer): unknown[] {
    this.held = Buffer.concat([this.held, piece]);
    const messages: unknown[] = [];
    while (this.held.length >= HEAD_BYTES) {
      const [json, bytes] = [this.held.readUInt32LE(0), this.held.readUInt32LE(4)];
      if (json > MAX_PART_BYTES || bytes > MAX_PART_BYTES) throw new Error("the native helper sent something that is no message");
      if (this.held.length < HEAD_BYTES + json + bytes) break;
      messages.push(JSON.parse(this.held.toString("utf8", HEAD_BYTES, HEAD_BYTES + json)));
      this.held = this.held.subarray(HEAD_BYTES + json + bytes);
    }
    return messages;
  }
}
