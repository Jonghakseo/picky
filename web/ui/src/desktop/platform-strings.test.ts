import { afterEach, describe, expect, it, vi } from "vitest";
import windows from "../../i18n/windows/strings.json";
import { setLocale, t } from "../i18n";
import { usePlatformStrings } from "./platform-strings";

// Built from parts: the phone's build takes every key literal under web/ui/src for one it shows.
const key = ["footer", "quit", "body"].join(".");
const onWindows = (windows as Record<string, unknown>)[key] as { ko: string; en: string };
const mac = { ko: "메뉴 막대", en: "menu bar" };
const agents = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
};

describe("the wording of the system a desktop page runs on", () => {
  afterEach(() => vi.unstubAllGlobals());

  const shown = (userAgent: string, locale: "ko" | "en"): string => {
    vi.stubGlobal("__STRINGS__", { ko: { [key]: mac.ko }, en: { [key]: mac.en } });
    vi.stubGlobal("navigator", { userAgent });
    // Reads the tables stubbed above.
    setLocale(locale);
    usePlatformStrings();
    return t(key);
  };

  it("is the Mac's on a Mac and the Windows table's on Windows, in both languages", () => {
    expect([shown(agents.mac, "ko"), shown(agents.mac, "en")]).toEqual([mac.ko, mac.en]);
    expect([shown(agents.windows, "ko"), shown(agents.windows, "en")]).toEqual([onWindows.ko, onWindows.en]);
  });
});
