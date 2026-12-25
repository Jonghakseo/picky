/** Picky ends when the user says so, not with its last window, and takes its processes along. */
import type { App } from "electron";
import type { Log } from "./log";

export interface Ending {
  /** The pages hand over what was typed last; resolves when they did, or after a short limit (`LastWords`). */
  flush(): Promise<void>;
  /** client-core hears that nobody shows its notices any more. */
  detach(): void;
  /** Destroys the windows. No page can say anything after this. */
  close(): void;
  /** Ends client-core, which has saved what the pages handed over. */
  stop(): Promise<void>;
}

export function endWith(app: Pick<App, "on" | "exit">, { flush, detach, close, stop }: Ending, log: Log): void {
  app.on("window-all-closed", () => {});
  let isQuitting = false;
  app.on("before-quit", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    isQuitting = true;
    log("quit");
    void flush().then(() => {
      detach();
      close();
      return stop();
    }).finally(() => {
      log("stopped");
      app.exit(0);
    });
  });
}
