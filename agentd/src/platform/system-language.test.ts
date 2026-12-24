import { afterEach, describe, expect, it, vi } from "vitest";
import { systemPreferredLanguages } from "./system-language.js";

afterEach(() => vi.unstubAllEnvs());

const notSet = (): never => { throw new Error("ERROR: The system was unable to find the specified registry key or value."); };
const registry = (values: Record<string, string>) => (_key: string, value: string) => values[value] ?? notSet();

describe("the user's languages on Windows", () => {
  it("are the display languages the user chose, before the locale of a shell or the regional format", () => {
    vi.stubEnv("LC_ALL", "");
    vi.stubEnv("LANG", "en_US.UTF-8");
    const readRegistry = registry({
      PreferredUILanguages: "\r\nHKEY_CURRENT_USER\\Control Panel\\Desktop\r\n    PreferredUILanguages    REG_MULTI_SZ    ko-KR\\0ja-JP\r\n\r\n",
      MachinePreferredUILanguages: "    MachinePreferredUILanguages    REG_MULTI_SZ    fr-FR\r\n",
    });
    expect(systemPreferredLanguages({ platform: "win32", readRegistry })).toEqual(["ko-KR", "ja-JP", "en-US"]);
  });

  it("are the language Windows was installed with when the user chose none, and the locale when neither can be read", () => {
    vi.stubEnv("LC_ALL", "de_DE.UTF-8");
    const readRegistry = registry({ MachinePreferredUILanguages: "    MachinePreferredUILanguages    REG_MULTI_SZ    ko-KR\r\n" });
    expect(systemPreferredLanguages({ platform: "win32", readRegistry })).toEqual(["ko-KR", "de-DE"]);
    expect(systemPreferredLanguages({ platform: "win32", readRegistry: notSet })).toEqual(["de-DE"]);
  });
});

describe("the user's languages on macOS", () => {
  it("come from AppleLanguages, then the locale", () => {
    vi.stubEnv("LC_ALL", "en_US.UTF-8");
    expect(systemPreferredLanguages({ platform: "darwin", readDefaults: () => '(\n    "ko-KR",\n    "en-KR"\n)\n' })).toEqual(["ko-KR", "en-KR", "en-US"]);
  });
});

describe.runIf(process.platform === "win32")("this Windows", () => {
  it("names at least one display language", () => {
    expect(systemPreferredLanguages()[0]).toMatch(/^[a-z]{2,3}(-|$)/);
  });
});
