import { describe, expect, it } from "vitest";
import { vccKoCompactsWithoutModel } from "./vcc-ko-free-compaction.js";

describe("vcc-ko free compaction", () => {
  it("holds only while vcc-ko is loaded and its config lets it handle the provider's /compact", () => {
    const loaded = ["pi-vcc-ko", "pi-vcc-ko-recall", "delay"];
    const cases: Array<[readonly string[], unknown, boolean]> = [
      [loaded, undefined, true], // no config file: vcc-ko defaults to handling every compaction
      [loaded, { overrideDefaultCompaction: true, skipForProviders: [] }, true],
      [["delay"], undefined, false],
      [loaded, { overrideDefaultCompaction: false }, false],
      [loaded, { skipForProviders: ["Anthropic"] }, false],
      [loaded, { skipForProviders: "anthropic" }, true], // a malformed list skips nothing, as in vcc-ko
    ];
    for (const [commands, config, expected] of cases) {
      expect(vccKoCompactsWithoutModel(commands, "anthropic", () => config), JSON.stringify({ commands, config })).toBe(expected);
    }
  });
});
