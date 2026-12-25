import { describe, expect, it } from "vitest";
import { chromeProfileAccessHint, chromeSetupHelp, chromeSetupRule, openChromeHint } from "./chrome-browser.js";

describe("what Picky says about connecting to Chrome", () => {
  const texts = (platform: NodeJS.Platform): string[] => [openChromeHint(platform), chromeProfileAccessHint(platform), chromeSetupHelp(platform), chromeSetupRule(platform)];

  it("names no macOS setting, app id, or page that Picky opens on Windows", () => {
    for (const text of texts("win32")) expect(text).not.toMatch(/macOS|System Settings|Full Disk Access|com\.google\.Chrome|Picky opens|Picky opened|reopen Picky/);
  });

  it("names Full Disk Access on macOS", () => {
    for (const text of [chromeProfileAccessHint("darwin"), chromeSetupHelp("darwin"), chromeSetupRule("darwin")]) expect(text).toContain("Full Disk Access");
  });
});
