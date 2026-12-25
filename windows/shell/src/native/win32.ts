/**
 * The Win32 calls the shell needs until the native helper has them: a low-level mouse hook and the foreground window. The only file that
 * loads koffi (MIT, https://koffi.dev); it goes away with the helper. Handles are plain numbers: Windows keeps them within 32 bits.
 */
import koffi from "koffi";

const user32 = koffi.load("user32.dll");
const kernel32 = koffi.load("kernel32.dll");
const dwmapi = koffi.load("dwmapi.dll");

const SetWindowsHookExW = user32.func("intptr_t __stdcall SetWindowsHookExW(int id, void *callback, intptr_t module, uint32_t thread)");
const UnhookWindowsHookEx = user32.func("int __stdcall UnhookWindowsHookEx(intptr_t hook)");
const CallNextHookEx = user32.func("intptr_t __stdcall CallNextHookEx(intptr_t hook, int code, uintptr_t w, void *l)");
const GetMessageW = user32.func("int __stdcall GetMessageW(void *message, intptr_t window, uint32_t first, uint32_t last)");
const PostThreadMessageW = user32.func("int __stdcall PostThreadMessageW(uint32_t thread, uint32_t message, uintptr_t w, intptr_t l)");
const GetWindowLongPtrW = user32.func("intptr_t __stdcall GetWindowLongPtrW(intptr_t window, int index)");
const SetWindowLongPtrW = user32.func("intptr_t __stdcall SetWindowLongPtrW(intptr_t window, int index, intptr_t value)");
const GetCursorPos = user32.func("int __stdcall GetCursorPos(void *point)");
const GetForegroundWindow = user32.func("intptr_t __stdcall GetForegroundWindow()");
const SetForegroundWindow = user32.func("int __stdcall SetForegroundWindow(intptr_t window)");
const IsWindow = user32.func("int __stdcall IsWindow(intptr_t window)");
const SendInput = user32.func("uint32_t __stdcall SendInput(uint32_t count, void *inputs, int size)");
const GetCurrentThread = kernel32.func("intptr_t __stdcall GetCurrentThread()");
const GetCurrentThreadId = kernel32.func("uint32_t __stdcall GetCurrentThreadId()");
const SetThreadPriority = kernel32.func("int __stdcall SetThreadPriority(intptr_t thread, int priority)");
const GetModuleHandleW = kernel32.func("intptr_t __stdcall GetModuleHandleW(const char16_t *name)");
const DwmSetWindowAttribute = dwmapi.func("int32_t __stdcall DwmSetWindowAttribute(intptr_t window, uint32_t attribute, void *value, uint32_t size)");
const HookProc = koffi.proto("intptr_t __stdcall HookProc(int code, uintptr_t w, void *l)");

const WH_MOUSE_LL = 14;
const GWL_EXSTYLE = -20;
const WS_EX_TRANSPARENT = 0x20;
const THREAD_PRIORITY_TIME_CRITICAL = 15;
const WM_QUIT = 0x12;
const DWMWA_CAPTION_COLOR = 35;
const WM_SETTLE = 0x8001;
/** MSG: window, message (at 8), w, l, time, point. */
const MESSAGE_BYTES = 48;

export interface MouseThread {
  /** Every mouse message, before Windows routes it. It must return at once. */
  onMouse(message: number, x: number, y: number): void;
  /** `settle` was called for this thread. */
  onSettle(): void;
  onReady(thread: number): void;
}

/** Runs the hook on this thread, which does nothing else, until `quit`. */
export function runMouseThread(events: MouseThread): void {
  const callback = koffi.register((code: number, w: number | bigint, l: unknown) => {
    if (code === 0) events.onMouse(Number(w), koffi.decode(l, 0, "int32") as number, koffi.decode(l, 4, "int32") as number);
    return CallNextHookEx(0, code, w, l) as number;
  }, koffi.pointer(HookProc));
  SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
  const hook = SetWindowsHookExW(WH_MOUSE_LL, callback, GetModuleHandleW(null), 0) as number;
  if (hook === 0) throw new Error("Windows did not take the mouse hook.");
  events.onReady(GetCurrentThreadId() as number);
  const message = Buffer.alloc(MESSAGE_BYTES);
  // The callbacks run inside GetMessageW.
  while ((GetMessageW(message, 0, 0, 0) as number) > 0) if (message.readUInt32LE(8) === WM_SETTLE) events.onSettle();
  UnhookWindowsHookEx(hook);
}

export const settle = (thread: number): void => void PostThreadMessageW(thread, WM_SETTLE, 0, 0);
export const quit = (thread: number): void => void PostThreadMessageW(thread, WM_QUIT, 0, 0);

/** Whether clicks go to what is under the window. */
export function setClickThrough(window: number, isOn: boolean): void {
  const style = Number(GetWindowLongPtrW(window, GWL_EXSTYLE));
  const next = isOn ? style | WS_EX_TRANSPARENT : style & ~WS_EX_TRANSPARENT;
  if (next !== style) SetWindowLongPtrW(window, GWL_EXSTYLE, next);
}

export function pointer(): { x: number; y: number } {
  const point = Buffer.alloc(8);
  GetCursorPos(point);
  return { x: point.readInt32LE(0), y: point.readInt32LE(4) };
}

export const foregroundWindow = (): number => Number(GetForegroundWindow());

/** `color` as `COLORREF`. Windows 10 answers that it cannot, and keeps its own light or dark title bar. */
export function setTitleBarColor(window: number, color: number): void {
  const value = Buffer.alloc(4);
  value.writeUInt32LE(color);
  DwmSetWindowAttribute(window, DWMWA_CAPTION_COLOR, value, 4);
}

/** A key that no keyboard has and no program hears of. */
const UNUSED_KEY = 0xe8;
const INPUT_BYTES = 40;
const ATTEMPTS = 10;

/**
 * Windows lets only the program with the last input take the foreground, so a refused request sends an unused key first. The key is
 * handled in its own time: one attempt in a hundred comes too early and is repeated.
 */
export function giveForeground(window: number): boolean {
  if (window === 0 || !IsWindow(window)) return false;
  if (foregroundWindow() === window) return true;
  SetForegroundWindow(window);
  const inputs = Buffer.alloc(2 * INPUT_BYTES);
  for (const [at, isUp] of [[0, false], [INPUT_BYTES, true]] as const) {
    inputs.writeUInt32LE(1, at);
    inputs.writeUInt16LE(UNUSED_KEY, at + 8);
    inputs.writeUInt32LE(isUp ? 2 : 0, at + 12);
  }
  for (let attempt = 0; attempt < ATTEMPTS && foregroundWindow() !== window; attempt += 1) {
    if (attempt > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4);
    SendInput(2, inputs, INPUT_BYTES);
    SetForegroundWindow(window);
  }
  return foregroundWindow() === window;
}
