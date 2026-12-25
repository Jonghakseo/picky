/** What the preload scripts of all windows share. */
import { ipcRenderer } from "electron";
import { READ_STORAGE, VALID, type FromPage, type ToPage } from "./channels";

/** Throws in the page for anything that is not of the channel's shape. */
export function tell<Channel extends keyof FromPage>(channel: Channel, value: FromPage[Channel]): void {
  if (!VALID[channel](value)) throw new TypeError(`${channel}: not valid`);
  ipcRenderer.send(channel, value);
}

export function hear<Channel extends keyof ToPage>(channel: Channel, listener: (value: ToPage[Channel]) => void): () => void {
  const received = (_event: unknown, value: ToPage[Channel]): void => listener(value);
  ipcRenderer.on(channel, received);
  return () => { ipcRenderer.off(channel, received); };
}

/** How long after the user's last act the page has settled what it stores. */
const STORE_AFTER_MS = 1_000;

/**
 * client-core serves its pages from another port at every start, and a browser keeps local storage by port: without this the dock would
 * be back in its first place each time. The shell keeps the storage; it is there before the page's first script runs.
 */
/** Returns how to keep it now. */
export function keepStorage(): () => void {
  const { localStorage } = window;
  const kept = ipcRenderer.sendSync(READ_STORAGE) as Record<string, string>;
  for (const [key, value] of Object.entries(kept)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  const read = (): Record<string, string> => Object.fromEntries(Object.keys(localStorage).sort().map((key) => [key, localStorage.getItem(key) ?? ""]));
  let known = JSON.stringify(read());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = (): void => {
    const now = read();
    if (JSON.stringify(now) === known || !VALID["page:storage"](now)) return;
    known = JSON.stringify(now);
    ipcRenderer.send("page:storage", now);
  };
  for (const act of ["pointerup", "keyup", "wheel"]) {
    window.addEventListener(act, () => {
      clearTimeout(timer);
      timer = setTimeout(save, STORE_AFTER_MS);
    }, { capture: true, passive: true });
  }
  window.addEventListener("pagehide", save);
  return save;
}

/** What the page does before its window is destroyed. A page without an answer of its own does not hold the shell up. */
export function answerFlush(save: () => void): (flush: () => Promise<void>) => void {
  let flush: (() => Promise<void>) | undefined;
  hear("page:flush", () => {
    void Promise.resolve(flush?.()).catch(() => {}).then(() => {
      save();
      tell("page:flushed", null);
    });
  });
  return (next) => { flush = next; };
}
