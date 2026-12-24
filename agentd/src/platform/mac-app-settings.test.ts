import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { macAppOwnsSettings } from "./mac-app-settings.js";

describe("macAppOwnsSettings", () => {
  it("is false on Windows and Linux, where no Mac app writes the file", () => {
    expect(macAppOwnsSettings("C:\\Users\\ada\\AppData\\Local\\Picky", { platform: "win32" })).toBe(false);
    expect(macAppOwnsSettings("/home/ada/.local/share/Picky", { platform: "linux" })).toBe(false);
  });

  it.runIf(process.platform !== "win32")("names the Mac app's own folder however it is spelled, and no other folder", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "picky-mac-owner-"));
    try {
      const own = path.join(home, "Library", "Application Support", "Picky");
      const mac = { platform: "darwin", homeDir: home } as const;
      expect(macAppOwnsSettings(own, mac)).toBe(true);
      await mkdir(own, { recursive: true });
      await symlink(own, path.join(home, "link"));
      expect(macAppOwnsSettings(path.join(home, "link"), mac)).toBe(true);
      expect(macAppOwnsSettings(own.replace("Picky", "picky"), mac)).toBe(true);
      expect(macAppOwnsSettings(path.join(home, "Picky"), mac)).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
