/** The mouse hook's own thread: nothing the shell does can hold up a click. */
import { parentPort, workerData } from "node:worker_threads";
import { HitTable } from "../hit-table";
import { ClickThrough } from "./click-through";
import { pointer, runMouseThread, setClickThrough } from "./win32";

const port = parentPort!;
const rules = new ClickThrough(new HitTable(workerData as SharedArrayBuffer), {
  setClickThrough,
  tell: (at) => port.postMessage({ type: "pointer", at }),
});
runMouseThread({
  onMouse: (message, x, y) => rules.mouse(message, x, y),
  onSettle: () => {
    const { x, y } = pointer();
    rules.settle(x, y);
  },
  onReady: (thread) => port.postMessage({ type: "ready", thread }),
});
