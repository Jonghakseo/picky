import { expect, it } from "vitest";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import { appearanceOf, colorRef, trayImage, trayTemplate, windowBackground } from "./window-colors";

const settings = (values: Record<string, unknown>, themeImages = {}): SettingsState => ({ core: null, app: { revision: 1, file: "saved", values, secrets: {} as never }, values, themeImages });
const uiTheme = (more: object) => ({ schemaVersion: 1, colors: {}, images: {}, ...more });

// parity: P19-060, P19-058
it("gives report, review and tool history windows the Mac's two backgrounds, dark until the settings are known", () => {
  for (const kind of ["report", "review", "toolHistory"]) {
    expect([undefined, settings({ appearance: "dark" }), settings({ appearance: "light" })].map((state) => windowBackground(kind, state))).toEqual(["#1A1D21", "#1A1D21", "#F7F7F7"]);
    expect(windowBackground(kind, settings({ appearance: "dark", uiTheme: uiTheme({ colors: { "hub.canvas": "#112233" } }) }))).toBe("#1A1D21");
  }
  expect(appearanceOf(undefined)).toBe("dark");
});

// parity: P26-001, P26-013
it("opens the Hub's window in the theme's own color, so it does not flash in another", () => {
  expect(windowBackground("hub", settings({ appearance: "light" }))).toBe("#FFFFFF");
  expect(windowBackground("hub", settings({ appearance: "dark", uiTheme: uiTheme({ colors: { "hub.canvas": { dark: "#14110DE0" } } }) }))).toBe("#14110D");
  expect(colorRef("#14110D")).toBe(0x0d1114);
});

// parity: P26-013
it("draws the theme's icon in the notification area as a shape in the taskbar's color", () => {
  const theme = uiTheme({ images: { "logo.menuBar": { file: "C:\\s\\a.png", rendering: "template" } } });
  expect(trayImage(settings({ uiTheme: theme }, { "logo.menuBar": "/theme-images/a.png" }))).toBe("C:\\s\\a.png");
  expect(trayImage(settings({ uiTheme: theme }))).toBeUndefined();
  expect(trayImage(settings({ uiTheme: null }))).toBeUndefined();
  const half = Uint8Array.from([10, 20, 30, 128, 0, 0, 0, 0]);
  // Two pixels wide and one high, in a square of two.
  expect([...trayTemplate(half, { width: 2, height: 1 }, 2, true)]).toEqual([128, 128, 128, 128, ...Array(12).fill(0)]);
  expect([...trayTemplate(half, { width: 2, height: 1 }, 2, false)]).toEqual([0, 0, 0, 128, ...Array(12).fill(0)]);
});
