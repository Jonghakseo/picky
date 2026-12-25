/**
 * The image files of the theme in use, for the pages: checked and read once when the theme changes, then served from memory under a name
 * made of their content. A file that is not one of Picky's own copies any more (it is gone, or somebody wrote a path into the settings by
 * hand) is left out, and its place shows Picky's own image.
 */
import { createHash } from "node:crypto";
import { readStoredImage } from "@src/features/ui-theme/stored-image";
import type { SettingsState } from "./page/protocol";

/** Where the pages' own server has them (`bridge/page-server.ts`). */
export const THEME_IMAGES_PATH = "/theme-images/";

type Document = { images?: Readonly<Record<string, { file?: string }>> } | null | undefined;

export class ThemeImages {
  private read = "";
  private addresses: SettingsState["themeImages"] = {};
  private readonly files = new Map<string, Buffer>();

  /** Sync, so a page gets a theme's colors and its images in one state. At most twelve files of a few kilobytes, and only when they changed. */
  follow(theme: unknown): void {
    const sources = Object.entries((theme as Document)?.images ?? {}).flatMap(([slot, { file }]) => (file === undefined ? [] : [[slot, file] as const]));
    const wanted = JSON.stringify(sources);
    if (wanted === this.read) return;
    this.read = wanted;
    this.files.clear();
    this.addresses = {};
    for (const [slot, file] of sources) {
      const data = readStoredImage(file);
      if (!data) continue;
      const name = `${createHash("sha256").update(data).digest("hex")}.png`;
      this.files.set(name, data);
      this.addresses[slot] = `${THEME_IMAGES_PATH}${name}`;
    }
  }

  /** By slot. */
  state(): SettingsState["themeImages"] {
    return this.addresses;
  }

  file(name: string): Buffer | undefined {
    return this.files.get(name);
  }
}
