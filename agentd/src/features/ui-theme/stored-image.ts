/** Which files a theme's images may be drawn from. client-core asks this too, before it hands one to a page. */
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { isWholePng } from "./image-header.js";

/** The longer side of a PNG the image library writes. The largest slot is the Hub wordmark, 128 points wide. */
export const MAX_STORED_SIDE = 512;
/** 512 by 512 pixels of noise, and room for a color profile. */
const MAX_STORED_BYTES = 4 * 1024 * 1024;

export const themeImagesFolder = (appSupportDir: string): string => path.join(appSupportDir, "ThemeImages");

/** Sync: it is one small file. The bytes of a stored image, or undefined for anything else: a copy that is gone, a path somebody wrote into the settings by hand. */
export function readStoredImage(file: string): Buffer | undefined {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_STORED_BYTES) return undefined;
    const data = readFileSync(file);
    return isWholePng(data, MAX_STORED_SIDE) ? data : undefined;
  } catch {
    return undefined;
  }
}

export const isStoredImage = (file: string): boolean => readStoredImage(file) !== undefined;
