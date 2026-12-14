import { once } from "node:events";
import { accessSync, constants, rmSync } from "node:fs";

export const CHROME = process.env.PICKY_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
try {
  accessSync(CHROME, constants.X_OK);
} catch {
  throw new Error(`Cannot run Chrome at ${CHROME}. Install Google Chrome or set PICKY_CHROME_PATH to its executable.`);
}

// A fixed delay can delete a live profile and leave Node waiting on Chrome for minutes under load.
export async function stopChrome(chrome, profile) {
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, "exit");
    const deadline = setTimeout(() => chrome.kill("SIGKILL"), 5_000);
    try {
      chrome.kill("SIGTERM");
      await exited;
    } finally {
      clearTimeout(deadline);
    }
  }
  // Helpers can inherit the pipes even after the browser process has exited.
  for (const stream of chrome.stdio) stream?.destroy();
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Could not remove temporary Chrome profile ${profile}: ${error.message}`);
  }
}

// The demo server keeps Node alive even when Chrome disappears mid-command.
export function devToolsSender(socket) {
  let next = 1;
  const pending = new Map();
  const rejectAll = (error) => {
    for (const finish of pending.values()) finish(error);
  };
  socket.on("close", () => rejectAll(new Error("DevTools socket closed")));
  socket.on("error", rejectAll);
  socket.on("message", (data) => {
    const { id, error, result } = JSON.parse(data.toString());
    pending.get(id)?.(error ? new Error(error.message) : null, result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    if (socket.readyState !== socket.OPEN) return reject(new Error(`DevTools socket closed before ${method}`));
    const id = next++;
    const timer = setTimeout(() => finish(new Error(`DevTools timeout: ${method}`)), 30_000);
    const finish = (error, result) => {
      clearTimeout(timer);
      pending.delete(id);
      if (error) reject(error);
      else resolve(result);
    };
    pending.set(id, finish);
    socket.send(JSON.stringify({ id, method, params }), (error) => { if (error) finish(error); });
  });
}
