/** The QR code of a setup key in a picture the user gave (`PickyQRReader`). The picture stays in this page. */

/** A whole screenshot holds millions of pixels: a smaller copy is tried first. */
const FIRST_SIDE = 1_200;

/** The text of the first QR code; undefined for none, `unreadable` for what is no picture. */
export async function readQr(picture: Blob): Promise<{ text: string | undefined } | "unreadable"> {
  const image = await createImageBitmap(picture).catch(() => undefined);
  if (!image) return "unreadable";
  try {
    // Loaded for the rare registration only.
    const { default: scan } = await import("jsqr");
    const longest = Math.max(image.width, image.height);
    for (let side = Math.min(longest, FIRST_SIDE); ; side = Math.min(longest, side * 2)) {
      const [width, height] = [image.width, image.height].map((length) => Math.max(1, Math.round(length * side / longest))) as [number, number];
      const canvas = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
      // On white, as the page behind a clear pixel most likely is.
      canvas.fillStyle = "white";
      canvas.fillRect(0, 0, width, height);
      canvas.drawImage(image, 0, 0, width, height);
      const text = scan(canvas.getImageData(0, 0, width, height).data, width, height)?.data;
      if (text || side >= longest) return { text: text || undefined };
    }
  } finally {
    image.close();
  }
}

/** The system's dialog for one picture; undefined when the user closed it. */
export function choosePicture(): Promise<File | undefined> {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*" });
  return new Promise((resolve) => {
    input.addEventListener("change", () => resolve(input.files?.[0]), { once: true });
    input.addEventListener("cancel", () => resolve(undefined), { once: true });
    input.click();
  });
}

const isPicture = (type: string): boolean => type.startsWith("image/");

/** What a paste brought: a picture first, since a capture can be pasted right away, and else its text. */
export const pasted = (data: DataTransfer): Blob | string => [...data.files].find(({ type }) => isPicture(type)) ?? data.getData("text/plain");

/** The same from the clipboard itself, for the button. `readText`: a page may be refused the clipboard that its shell may read. */
export async function clipboard(readText: () => Promise<string>): Promise<Blob | string> {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(isPicture);
      if (type) return await item.getType(type);
    }
  } catch {
    // Not allowed here, or nothing a page can read.
  }
  return await readText();
}
