import { expect, it } from "vitest";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import { displayDefaults, DisplayStore } from "../hud/display-state";
import { pageLook } from "./look";
import { RecordedSource } from "./source";
import { textSize } from "./text-size";

const settings = (values: Record<string, unknown>, themeImages: Record<string, string> = {}): SettingsState =>
  ({ core: null, app: { revision: 1, file: "saved", values, secrets: {} as never }, values, themeImages });
const sized = (app: unknown): SettingsState => settings({ fontScales: { app, markdownReport: 1, terminal: 1 } });

function sizes(start = 1) {
  const source = new RecordedSource({});
  const failures: string[] = [];
  const size = textSize(source, ({ code }) => failures.push(code));
  size.follow(sized(start));
  const saved = (): unknown[] => source.sent.map(({ args }) => (args as { changes: unknown[] }).changes[0]);
  return { source, size, failures, saved };
}
const saving = (value: number) => ({ path: ["fontScales", "app"], value });

// parity: P19-051, P20-064
it("grows and shrinks in steps of ten between 90 and 130%, and does nothing at a limit", async () => {
  const { source, size, saved } = sizes();
  source.answer = () => ({ ok: true, value: null });
  for (const wanted of [1.1, 1.2, 1.3, 1.3]) {
    size.change("textLarger");
    expect(size.value.value).toBe(wanted);
  }
  expect(saved()).toEqual([1.1, 1.2, 1.3].map(saving));
  size.change("textReset");
  for (const wanted of [0.9, 0.9]) {
    size.change("textSmaller");
    expect(size.value.value).toBe(wanted);
  }
  expect(saved().slice(3)).toEqual([1, 0.9].map(saving));
});

// parity: P19-054
it("follows a size that was set elsewhere without saving it again, and goes back when the Host refuses one", async () => {
  const { size, saved, failures } = sizes();
  size.follow(sized(1.2));
  expect(size.value.value).toBe(1.2);
  expect(saved()).toEqual([]);
  size.change("textLarger");
  expect(size.value.value).toBe(1.3);
  await expect.poll(() => size.value.value).toBe(1.2);
  expect(failures).toEqual(["notConnected"]);
});

// parity: P19-055
it("reads a missing or damaged size as 100% or the nearest limit", () => {
  expect([undefined, 0.2, 7, 1.23].map((app) => pageLook(sized(app)).fontScale)).toEqual([1, 0.9, 1.3, 1.2]);
  expect(pageLook(settings({})).fontScale).toBe(1);
});

// parity: P19-058
it("is dark for a new install and for a file without the key", () => {
  expect([undefined, settings({}), settings({ appearance: "light" })].map((state) => pageLook(state).appearance)).toEqual(["dark", "dark", "light"]);
});

// parity: P26-043
it("draws only the images that can be drawn; the rest of the theme stays", () => {
  const theme = {
    schemaVersion: 1, colors: { accent: "#B45309" },
    images: { pickle: { file: "/s/a.png", rendering: "original" }, "pickle.failed": { file: "/s/gone.png", rendering: "original" }, "logo.hub": { symbol: "trash", rendering: "original" }, "logo.hubSymbol": { symbol: "no.such.symbol", rendering: "template" } },
  };
  const drawn = pageLook(settings({ uiTheme: theme }, { pickle: "/theme-images/a.png" })).theme!;
  expect(drawn.colors).toEqual(theme.colors);
  expect(drawn.images).toEqual({ pickle: { file: "/theme-images/a.png", rendering: "original" }, "logo.hub": { file: expect.stringMatching(/^data:image\/svg\+xml,/), rendering: "template" } });
});

// parity: P20-071, P20-072
it("puts a display without a choice of its own where the settings say, inside 1 to 98%", () => {
  const at = (side: string, anchorPercent: unknown) => ({ side, anchorPercent, xOffset: 0, yOffset: 0 });
  const stored = settings({ hudDockPositions: { default: at("left", 140), here: at("top", 0), odd: at("right", null) } });
  expect(["here", "elsewhere", "odd"].map((display) => displayDefaults(stored, display).position)).toEqual([{ side: "top", anchorPercent: 1 }, { side: "left", anchorPercent: 98 }, { side: "right", anchorPercent: 22 }]);
  const store = new DisplayStore("new", undefined);
  store.follow(settings({ hudDockPositions: {} }));
  expect(store.state.value.position).toEqual({ side: "right", anchorPercent: 22 });
});

// parity: P20-074
it("gives a display the size for all of them until it has one of its own, medium at first", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const [left, right] = [new DisplayStore("left", storage), new DisplayStore("right", storage)];
  expect(left.state.value.preset).toBe("medium");
  left.update({ preset: "small" });
  for (const store of [left, right]) store.follow(settings({ hudDockSizePreset: "l", hudDockSizePresetsByDisplayID: {} }));
  expect([left.state.value.preset, right.state.value.preset]).toEqual(["small", "large"]);
  // Another choice of a display does not make the common size its own.
  right.update({ pinned: true });
  const again = new DisplayStore("right", storage);
  again.follow(settings({ hudDockSizePreset: "s" }));
  expect(again.state.value).toMatchObject({ preset: "small", pinned: true });
});
