import { once } from "node:events";
import { accessSync, constants, mkdtempSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const CHROME = process.env.PICKY_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
try {
  accessSync(CHROME, constants.X_OK);
} catch {
  throw new Error(`Cannot run Chrome at ${CHROME}. Install Google Chrome or set PICKY_CHROME_PATH to its executable.`);
}

// A fixed delay can delete a live profile and leave Node waiting on Chrome for minutes under load.
async function stopChrome(chrome, profile) {
  if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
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
  for (const stream of chrome?.stdio ?? []) stream?.destroy();
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Could not remove temporary Chrome profile ${profile}: ${error.message}`);
  }
}

function devToolsPort(chrome) {
  return new Promise((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => finish(new Error(`Chrome did not report a DevTools port:\n${log}`)), 20_000);
    const onExit = () => finish(new Error(`Chrome exited before reporting a DevTools port:\n${log}`));
    const onData = (chunk) => {
      log += chunk;
      const match = log.match(/ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) finish(null, Number(match[1]));
    };
    function finish(error, port) {
      clearTimeout(timer);
      chrome.off("exit", onExit);
      chrome.off("error", finish);
      chrome.stderr.off("data", onData);
      if (error) reject(error);
      else resolve(port);
    }
    chrome.once("error", finish);
    chrome.once("exit", onExit);
    chrome.stderr.on("data", onData);
  });
}

// Chrome takes `hover: hover` and `pointer: fine` from the attached devices, so a machine without a mouse (a CI runner)
// would get the phone's styles in the computer-browser checks. Values are Blink's HoverType and PointerType enums.
const MOUSE_ATTACHED = "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";

// Own the child from spawn, not from the first successful DevTools handshake.
export async function openCheckTab() {
  const profile = mkdtempSync(join(tmpdir(), "picky-web-check-profile-"));
  let chrome, socket;
  const close = async () => {
    socket?.terminate();
    await stopChrome(chrome, profile);
  };
  try {
    chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", MOUSE_ATTACHED, "about:blank"]);
    const port = await devToolsPort(chrome);
    const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
      method: "PUT", signal: AbortSignal.timeout(20_000), redirect: "error",
    });
    if (!response.ok) throw new Error(`Chrome could not create a tab: HTTP ${response.status}`);
    const target = await response.json();
    socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, handshakeTimeout: 20_000 });
    await once(socket, "open");
    const send = devToolsSender(socket);
    await emulateKoreanMac(send);
    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "page threw");
      return result.result.value;
    };
    return { send, evaluate, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * The checks press ⌘K and look for Korean labels. Both follow the browser's platform and language, so a Linux runner or
 * an English Mac would show another screen. Every check tab therefore reports a Korean Mac, wherever it runs.
 */
async function emulateKoreanMac(send) {
  const { userAgent } = await send("Browser.getVersion");
  await send("Emulation.setUserAgentOverride", {
    userAgent: userAgent.replace(/\([^)]*\)/, "(Macintosh; Intel Mac OS X 10_15_7)"),
    acceptLanguage: "ko-KR,ko",
    platform: "MacIntel",
  });
  await send("Emulation.setLocaleOverride", { locale: "ko-KR" });
  await send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Seoul" });
}

// The demo server keeps Node alive even when Chrome disappears mid-command.
function devToolsSender(socket) {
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
