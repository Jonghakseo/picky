// What the check on real Windows needs of Win32, through the packaged app's own koffi: input, windows, screenshots. Coordinates are physical pixels.
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const koffi = createRequire(import.meta.url)(process.env.PICKY_CHECK_KOFFI);
const [user32, gdi32, dwmapi, shcore] = ["user32.dll", "gdi32.dll", "dwmapi.dll", "shcore.dll"].map((name) => koffi.load(name));
const u = (signature) => user32.func(signature);
const g = (signature) => gdi32.func(signature);
export const fn = {
  SetProcessDpiAwarenessContext: u("int __stdcall SetProcessDpiAwarenessContext(intptr_t c)"),
  SendInput: u("uint32_t __stdcall SendInput(uint32_t n, void *inputs, int cb)"),
  GetSystemMetrics: u("int __stdcall GetSystemMetrics(int i)"),
  GetForegroundWindow: u("intptr_t __stdcall GetForegroundWindow()"),
  SetForegroundWindow: u("int __stdcall SetForegroundWindow(intptr_t h)"),
  GetTopWindow: u("intptr_t __stdcall GetTopWindow(intptr_t h)"),
  GetWindow: u("intptr_t __stdcall GetWindow(intptr_t h, uint32_t cmd)"),
  GetAncestor: u("intptr_t __stdcall GetAncestor(intptr_t h, uint32_t flags)"),
  WindowFromPoint: u("intptr_t __stdcall WindowFromPoint(int64_t pt)"),
  IsWindowVisible: u("int __stdcall IsWindowVisible(intptr_t h)"),
  GetWindowTextW: u("int __stdcall GetWindowTextW(intptr_t h, void *buf, int n)"),
  GetClassNameW: u("int __stdcall GetClassNameW(intptr_t h, void *buf, int n)"),
  GetWindowRect: u("int __stdcall GetWindowRect(intptr_t h, void *rc)"),
  GetWindowLongPtrW: u("intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int i)"),
  GetWindowThreadProcessId: u("uint32_t __stdcall GetWindowThreadProcessId(intptr_t h, void *pid)"),
  SendMessageTimeoutW: u("intptr_t __stdcall SendMessageTimeoutW(intptr_t h, uint32_t m, uintptr_t w, intptr_t l, uint32_t flags, uint32_t ms, void *result)"),
  EnumDisplaySettingsW: u("int __stdcall EnumDisplaySettingsW(const char16_t *device, uint32_t mode, void *dm)"),
  ChangeDisplaySettingsW: u("int32_t __stdcall ChangeDisplaySettingsW(void *dm, uint32_t flags)"),
  GetDC: u("intptr_t __stdcall GetDC(intptr_t h)"),
  ReleaseDC: u("int __stdcall ReleaseDC(intptr_t h, intptr_t dc)"),
  CreateCompatibleDC: g("intptr_t __stdcall CreateCompatibleDC(intptr_t dc)"),
  CreateCompatibleBitmap: g("intptr_t __stdcall CreateCompatibleBitmap(intptr_t dc, int w, int h)"),
  SelectObject: g("intptr_t __stdcall SelectObject(intptr_t dc, intptr_t o)"),
  BitBlt: g("int __stdcall BitBlt(intptr_t d, int x, int y, int w, int h, intptr_t s, int sx, int sy, uint32_t rop)"),
  GetDIBits: g("int __stdcall GetDIBits(intptr_t dc, intptr_t bmp, uint32_t start, uint32_t lines, void *bits, void *bi, uint32_t usage)"),
  DeleteObject: g("int __stdcall DeleteObject(intptr_t o)"),
  DeleteDC: g("int __stdcall DeleteDC(intptr_t dc)"),
  DwmFlush: dwmapi.func("int32_t __stdcall DwmFlush()"),
};
fn.SetProcessDpiAwarenessContext(-4);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (call, handle) => {
  const buffer = Buffer.alloc(512);
  return buffer.toString("utf16le", 0, call(handle, buffer, 255) * 2);
};
const EX = { TOPMOST: 0x8, TRANSPARENT: 0x20, TOOLWINDOW: 0x80, APPWINDOW: 0x40000, LAYERED: 0x80000, NOACTIVATE: 0x8000000 };
export function describe(handle) {
  if (!handle) return null;
  const [rect, pid] = [Buffer.alloc(16), Buffer.alloc(4)];
  fn.GetWindowRect(handle, rect);
  fn.GetWindowThreadProcessId(handle, pid);
  const ex = Number(BigInt.asUintN(32, BigInt(fn.GetWindowLongPtrW(handle, -20))));
  const [x, y, right, bottom] = [0, 4, 8, 12].map((at) => rect.readInt32LE(at));
  return { handle, pid: pid.readUInt32LE(0), title: text(fn.GetWindowTextW, handle), class: text(fn.GetClassNameW, handle), rect: { x, y, width: right - x, height: bottom - y }, visible: Boolean(fn.IsWindowVisible(handle)), ex: Object.keys(EX).filter((name) => ex & EX[name]) };
}
/** Top-level windows, front to back. */
export function windows() {
  const found = [];
  for (let handle = fn.GetTopWindow(0); handle && found.length < 2000; handle = fn.GetWindow(handle, 2)) found.push(describe(handle));
  return found;
}
export const foreground = () => describe(fn.GetForegroundWindow());
export function windowAt(x, y) {
  const point = Buffer.alloc(8);
  point.writeInt32LE(x, 0);
  point.writeInt32LE(y, 4);
  return describe(fn.GetAncestor(fn.WindowFromPoint(point.readBigInt64LE(0)), 2));
}

function mouse(flags, dx = 0, dy = 0, data = 0) {
  const input = Buffer.alloc(40);
  input.writeInt32LE(dx, 8);
  input.writeInt32LE(dy, 12);
  input.writeInt32LE(data, 16);
  input.writeUInt32LE(flags, 20);
  if (fn.SendInput(1, input, 40) !== 1) throw new Error("SendInput was refused");
}
export function moveTo(x, y) {
  const [left, top, width, height] = [76, 77, 78, 79].map((metric) => fn.GetSystemMetrics(metric));
  mouse(0xc001, Math.floor(((x - left) * 65536 + 32768) / width), Math.floor(((y - top) * 65536 + 32768) / height));
}
export const buttonDown = () => mouse(0x2);
export const buttonUp = () => mouse(0x4);
/** By scan code, as a keyboard sends it. */
export function key(scan, isUp = false, isExtended = false) {
  const input = Buffer.alloc(40);
  input.writeUInt32LE(1, 0);
  input.writeUInt16LE(scan, 10);
  input.writeUInt32LE(8 | (isExtended ? 1 : 0) | (isUp ? 2 : 0), 12);
  if (fn.SendInput(1, input, 40) !== 1) throw new Error("SendInput was refused");
}
export async function press(scan, { extended = false, wait = 40 } = {}) {
  key(scan, false, extended);
  await sleep(15);
  key(scan, true, extended);
  await sleep(wait);
}

export function screenshot(file) {
  const [width, height] = [fn.GetSystemMetrics(0), fn.GetSystemMetrics(1)];
  const screen = fn.GetDC(0), memory = fn.CreateCompatibleDC(screen), bitmap = fn.CreateCompatibleBitmap(screen, width, height);
  const old = fn.SelectObject(memory, bitmap);
  fn.DwmFlush();
  fn.BitBlt(memory, 0, 0, width, height, screen, 0, 0, 0x40cc0020);
  fn.SelectObject(memory, old);
  const header = Buffer.alloc(64);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(width, 4);
  header.writeInt32LE(-height, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const bits = Buffer.alloc(width * height * 4);
  fn.GetDIBits(screen, bitmap, 0, height, bits, header, 0);
  fn.DeleteObject(bitmap);
  fn.DeleteDC(memory);
  fn.ReleaseDC(0, screen);
  writeFileSync(file, png(width, height, bits));
}
function png(width, height, bgra) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0, to = 0; y < height; y += 1) {
    to += 1;
    for (let x = 0, from = y * width * 4; x < width; x += 1, from += 4, to += 3) {
      rows[to] = bgra[from + 2];
      rows[to + 1] = bgra[from + 1];
      rows[to + 2] = bgra[from];
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** DEVMODEW: the current mode, changed to another size until `restoreMode`. */
export function setResolution(width, height) {
  const mode = Buffer.alloc(220);
  mode.writeUInt16LE(220, 68);
  if (!fn.EnumDisplaySettingsW(null, 0xffffffff, mode)) throw new Error("no display mode");
  mode.writeUInt32LE(0x80000 | 0x100000, 72);
  mode.writeUInt32LE(width, 172);
  mode.writeUInt32LE(height, 176);
  return fn.ChangeDisplaySettingsW(mode, 0);
}
export const restoreMode = () => fn.ChangeDisplaySettingsW(null, 0);
void shcore;
