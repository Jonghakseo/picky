import { describe, expect, it } from "vitest";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import { lookOf } from "./look";
import { dockChange } from "./sidebar";

const settings = (values: Record<string, unknown>): SettingsState => ({ core: null, app: { revision: 1, file: "saved", values, secrets: {} as never }, values, themeImages: {} });

describe("the sidebar's dock switch", () => {
  // parity: P10-212, P20-075
  it("keeps an entry only for a display that differs from the rest, and names no other display", () => {
    expect(dockChange({ defaultVisible: true, byDisplay: { b: false } }, "a", false)).toEqual({ path: ["hudDockVisibilityByDisplayID", "a"], value: false });
    expect(dockChange({ defaultVisible: true, byDisplay: { a: false, b: false } }, "a", true)).toEqual({ path: ["hudDockVisibilityByDisplayID", "a"], remove: true });
    expect(dockChange({ defaultVisible: true, byDisplay: {} }, "a", true)).toBeUndefined();
  });
});

describe("the look of the window", () => {
  // parity: P20-059, P20-062
  it("is a fresh install's in the system's language until the settings are there", () => {
    expect(lookOf(undefined, "ko-KR")).toEqual({ locale: "ko", appearance: "dark", fontScale: 1, theme: null });
  });
  // parity: P20-059
  it("takes the user's language over the system's", () => {
    expect(lookOf(settings({ appLanguage: "en" }), "ko-KR").locale).toBe("en");
    expect(lookOf(settings({ appLanguage: "system" }), "ko-KR").locale).toBe("ko");
  });
});
