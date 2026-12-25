import { existsSync } from "node:fs";
import path from "node:path";

/** Fonts of the system for text that is drawn without it: the interface's own and one with Korean. Files that are not there are left out. */
export function systemTextFonts(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { family: string; files: string[] } {
  const [family, files] = platform === "win32"
    ? ["Segoe UI", ["segoeui.ttf", "malgun.ttf"].map((name) => path.win32.join(env.SystemRoot ?? "C:\\Windows", "Fonts", name))]
    : ["Arial", ["/System/Library/Fonts/Supplemental/Arial.ttf"]];
  return { family, files: files.filter((file) => existsSync(file)) };
}
