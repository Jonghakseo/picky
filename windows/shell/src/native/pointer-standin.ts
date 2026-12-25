/** The mouse hook in a thread of the shell, until the native helper has one. */
import { Worker } from "node:worker_threads";
import { physicalShape } from "../geometry";
import { HitTable } from "../hit-table";
import type { Log } from "../log";
import type { Foreground, PointerEvents, PointerHook } from "../pointer";
import { foregroundWindow, giveForeground, quit, settle } from "./win32";

type FromWorker = { type: "ready"; thread: number } | { type: "pointer"; at: Parameters<PointerEvents["onPointer"]>[0] };

const RESTART_MS = 1_000;

export function startPointerHook(workerFile: string, events: PointerEvents, log: Log): PointerHook {
  const table = new HitTable();
  let thread: number | undefined;
  let isStopped = false;
  const start = (): void => {
    if (isStopped) return;
    const worker = new Worker(workerFile, { workerData: table.memory });
    worker.on("message", (message: FromWorker) => {
      if (message.type === "pointer") return events.onPointer(message.at);
      thread = message.thread;
      if (isStopped) quit(thread);
      else settle(thread);
    });
    worker.on("error", (error) => log("mouse hook failed", { error: String(error) }));
    worker.on("exit", () => {
      thread = undefined;
      if (!isStopped) setTimeout(start, RESTART_MS);
    });
  };
  start();
  return {
    setWindows: (windows) => {
      table.write(windows.map(({ handle, origin, scale, shapes }) => ({ handle, shapes: shapes.map((shape) => physicalShape(shape, origin, scale)) })));
      if (thread !== undefined) settle(thread);
    },
    stop: () => {
      isStopped = true;
      if (thread !== undefined) quit(thread);
    },
  };
}

export const foreground: Foreground = { current: foregroundWindow, give: giveForeground };
