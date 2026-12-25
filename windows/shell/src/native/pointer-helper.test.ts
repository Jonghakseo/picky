import { rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { encodeFrame, FrameReader, type HelperToShell } from "./helper-wire";
import { helperPointerHook } from "./pointer-helper";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
async function until(what: string, test: () => boolean): Promise<void> {
  for (const end = Date.now() + 5_000; !test();) {
    if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The helper's end of the shell's pipe. */
function helper(path: string) {
  const heard: Array<Record<string, unknown>> = [];
  let peer: Socket | undefined;
  const server: Server = createServer((socket) => {
    peer = socket;
    const reader = new FrameReader();
    socket.on("data", (piece) => heard.push(...reader.push(piece) as typeof heard));
    socket.on("error", () => {});
  }).listen(path);
  const stop = (): void => {
    peer?.destroy();
    server.close();
  };
  cleanups.push(stop);
  return {
    heard, stop,
    say: (message: HelperToShell) => {
      // In two pieces, as a pipe may deliver it.
      const frame = encodeFrame(message);
      peer!.write(frame.subarray(0, 5));
      peer!.write(frame.subarray(5));
    },
    of: (type: string) => heard.filter((message) => message.type === type),
  };
}

it("tells a helper the shapes, hears the pointer over them only, and starts over with the next helper", async () => {
  const path = process.platform === "win32" ? `\\\\.\\pipe\\picky-shell-test-${process.pid}` : join(tmpdir(), `picky-shell-${process.pid}.sock`);
  cleanups.push(() => rmSync(path, { force: true }));
  const pointers: unknown[] = [];
  const hook = helperPointerHook(path, { onPointer: (at) => pointers.push(at) }, () => {}, 10);
  cleanups.push(() => hook.stop());
  const shape = { x: 1.5, y: 2, width: 30, height: 40, radius: 14 };
  const window = { handle: 65792, scale: 1.5, origin: { x: 100, y: 0 }, shapes: [shape] };
  // Before there is anybody to tell.
  hook.setWindows([window]);

  const first = helper(path);
  await until("it says hello", () => first.of("hello").length === 1);
  expect(first.of("shapes.set")).toHaveLength(0);
  first.say({ type: "ready", protocol: 1, version: "1" });
  await until("it has the shapes", () => first.of("shapes.set").length === 1);
  expect(first.of("shapes.set")[0]).toEqual({ type: "shapes.set", window: "65792", revision: 1, scale: 1.5, shapes: [shape] });
  hook.setWindows([window]);
  hook.setWindows([]);
  await until("the window is taken back", () => first.of("shapes.clear").length === 1);
  expect(first.of("shapes.set")).toHaveLength(1);
  hook.setWindows([window]);

  first.say({ type: "pointer", point: { x: 1, y: 1 } });
  first.say({ type: "over", window: "65792", isOver: true });
  first.say({ type: "pointer", point: { x: 110, y: 9 } });
  first.say({ type: "over", window: "65792", isOver: false });
  await until("the pointer left", () => pointers.at(-1) === undefined && pointers.length === 2);
  expect(pointers).toEqual([{ x: 110, y: 9, handle: 65792 }, undefined]);
  await until("the feed is off again", () => first.of("pointer.feed").length === 2);
  first.say({ type: "drawings.hide", id: 9 });
  await until("a shot need not wait", () => first.of("drawings.hidden").length === 1);

  first.say({ type: "over", window: "65792", isOver: true });
  await until("the pointer is over it", () => first.of("pointer.feed").length === 3);
  first.stop();
  await until("the pointer is lost with the helper", () => pointers.length === 3);
  rmSync(path, { force: true });
  const second = helper(path);
  await until("the shell is back", () => second.of("hello").length === 1);
  second.say({ type: "ready", protocol: 1, version: "2" });
  await until("it has the shapes too", () => second.of("shapes.set").length === 1);
});
