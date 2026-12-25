/**
 * The images of a theme as Picky keeps them: small PNGs it made itself (`PickyThemeImageLibrary.swift`).
 *
 * A source file is decoded once, before the theme is saved, and kept under the hash of its content. So the saved theme does not depend on
 * the source file, and nothing that draws a theme decodes a file Picky did not write.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { startLocalWorker } from "../../local-worker.js";
import { writeFileAtomic } from "../../platform/atomic-file.js";
import { folderKey } from "../../platform/paths.js";
import type { ThemeDocument } from "../app-settings/shapes.js";
import { ThemeRefusal, type ThemeIssue } from "./document.js";
import type { ImageJob, ImageJobAnswer } from "./image-worker.js";
import { isStoredImage, themeImagesFolder } from "./stored-image.js";
import { THEME_SYMBOL_NAMES } from "./symbol-names.generated.js";

const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const RASTER_TYPES: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".tiff", ".gif"]);
const VECTOR_TYPE = ".svg";
/** A file that takes longer is no icon. */
const DRAW_TIMEOUT_MS = 20_000;

class ImportProblem extends Error {}

export class ThemeImageLibrary {
  private readonly root: string;

  constructor(appSupportDir: string) {
    this.root = themeImagesFolder(appSupportDir);
  }

  /** Stores the files of `document` and returns it pointing at the copies. Throws `ThemeRefusal` naming every image that cannot be used; nothing is stored then. */
  async importing(document: ThemeDocument): Promise<ThemeDocument> {
    const issues: ThemeIssue[] = [];
    const copies = new Map<string, Uint8Array>();
    const images: ThemeDocument["images"] = {};
    for (const key of Object.keys(document.images).sort()) {
      const source = document.images[key]!;
      const refuse = (message: string): void => void issues.push({ path: `images.${key}`, message });
      images[key] = source;
      if (source.file === undefined) {
        if (!THEME_SYMBOL_NAMES.has(source.symbol ?? "")) refuse(`Unknown SF Symbol: ${source.symbol ?? ""}`);
        continue;
      }
      // One of Picky's own copies, as `picky ui-theme-show` prints it: applying it again keeps it.
      if (this.isOwnCopy(source.file)) continue;
      try {
        const png = await storedPng(source.file);
        const file = path.join(this.root, `${createHash("sha256").update(png).digest("hex")}.png`);
        images[key] = { ...source, file };
        copies.set(file, png);
      } catch (error) {
        refuse(`${source.file}: ${error instanceof ImportProblem ? error.message : "Cannot be used."}`);
      }
    }
    if (issues.length > 0) throw new ThemeRefusal(issues);
    if (copies.size > 0) await mkdir(this.root, { recursive: true, mode: 0o700 });
    for (const [file, png] of copies) {
      if (!isStoredImage(file)) await writeFileAtomic(file, png, { temporaryPath: `${file}.${randomUUID()}.tmp`, mode: 0o600 });
    }
    return { ...document, images };
  }

  /** Deletes the copies `document` does not use. One that stays costs disk space, not correctness, so a failure is no error. */
  async removeUnreferenced(document: ThemeDocument | null): Promise<void> {
    const used = new Set(Object.values(document?.images ?? {}).flatMap(({ file }) => (file === undefined ? [] : [folderKey(file)])));
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const file = path.join(this.root, entry.name);
      if (entry.isFile() && !used.has(folderKey(file))) await rm(file, { force: true }).catch(() => undefined);
    }
  }

  /** By name in this folder, and one of its PNGs. A link from elsewhere is an ordinary source, and refused as one. */
  private isOwnCopy(file: string): boolean {
    return folderKey(path.dirname(path.resolve(file))) === folderKey(this.root) && isStoredImage(file);
  }
}

async function storedPng(file: string): Promise<Uint8Array> {
  // Of the path itself: a symbolic link is not a regular file.
  const info: Stats | undefined = await lstat(file).catch(() => undefined);
  if (!info) throw new ImportProblem("No such file.");
  if (!info.isFile()) throw new ImportProblem("Not a regular file.");
  if (info.size > MAX_SOURCE_BYTES) throw new ImportProblem("Larger than 4 MB.");
  const type = path.extname(file).toLowerCase();
  if (type === ".heic") throw new ImportProblem("Picky cannot read HEIC on this computer. Save it as PNG or JPEG.");
  if (!RASTER_TYPES.has(type) && type !== VECTOR_TYPE) throw new ImportProblem("Unsupported type. Use PNG, JPEG, TIFF, GIF, or SVG.");
  const bytes = await readFile(file).catch(() => { throw new ImportProblem("Cannot be read."); });
  if (bytes.length > MAX_SOURCE_BYTES) throw new ImportProblem("Larger than 4 MB.");
  const answer = await draw({ bytes, isVector: type === VECTOR_TYPE });
  if ("problem" in answer) throw new ImportProblem(answer.problem);
  return answer.png;
}

/** A thread for each file: a decoder that breaks takes nothing along, and the Host goes on relaying meanwhile. */
function draw(job: ImageJob): Promise<ImageJobAnswer> {
  const worker = startLocalWorker(import.meta.url, "image-worker", { ...job });
  return new Promise<ImageJobAnswer>((resolve) => {
    const broken = (): void => resolve({ problem: "Not an image Picky can read." });
    const timer = setTimeout(broken, DRAW_TIMEOUT_MS);
    worker.once("message", resolve);
    worker.once("error", broken);
    worker.once("exit", () => {
      clearTimeout(timer);
      broken();
    });
  }).finally(() => void worker.terminate());
}
