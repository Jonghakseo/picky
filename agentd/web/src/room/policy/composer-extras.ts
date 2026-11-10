/**
 * Small composer decisions that carry no state of their own: the model search, the Fast mode cost
 * acknowledgement, and which clipboard items become attachments.
 *
 * Sources: PickyConversationRuntimeControlsView.swift (`filtered` model search),
 * PickyComposerFastModeNotice.swift (the acknowledgement), PickyComposerPastedImage.swift (images
 * taken from the clipboard).
 */

export interface SearchableModel {
  modelId: string;
  provider?: string;
  displayName: string;
}

/**
 * Models whose name or `provider/modelId` contains the query, case-insensitively. The HUD matches
 * `displayName` and the model pattern; a blank query keeps the whole list.
 */
export function filterModels<Model extends SearchableModel>(models: readonly Model[], query: string): Model[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...models];
  return models.filter((model) => {
    const pattern = model.provider ? `${model.provider}/${model.modelId}` : model.modelId;
    return model.displayName.toLowerCase().includes(needle) || pattern.toLowerCase().includes(needle);
  });
}

/**
 * The phone remembers on its own that the Fast mode cost notice was accepted: the Mac keeps its
 * acknowledgement in the Mac's defaults, which the phone cannot read. Turning Fast mode off never asks.
 */
export const FAST_MODE_ACK_KEY = "picky.remote.fastMode.costAcknowledged";

export type FastModeToggle = "apply" | "confirm";

export function fastModeToggleDecision(input: { currentlyOn: boolean; acknowledged: boolean }): FastModeToggle {
  return input.currentlyOn || input.acknowledged ? "apply" : "confirm";
}

type AckStorage = Pick<Storage, "getItem" | "setItem">;

export function readFastModeAcknowledged(storage: AckStorage | undefined): boolean {
  try {
    return storage?.getItem(FAST_MODE_ACK_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberFastModeAcknowledged(storage: AckStorage | undefined): void {
  try {
    storage?.setItem(FAST_MODE_ACK_KEY, "1");
  } catch {
    // Private browsing can refuse storage; the notice then shows again next time, which is safe.
  }
}

/** The image types the gateway accepts as attachments; the HUD stores PNG, JPEG and TIFF the same way. */
export interface ClipboardEntry {
  kind: string;
  type: string;
  getAsFile(): File | null;
}

/**
 * The images on the clipboard, in order. A paste with no image (plain text, a copied file that is
 * not a picture) returns an empty list so the browser pastes as usual; one with images is taken over.
 */
export function pastedImageFiles(items: ArrayLike<ClipboardEntry> | undefined): File[] {
  const files: File[] = [];
  for (const item of Array.from(items ?? [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

/** A pasted screenshot usually arrives as "image.png" with no unique name; chips and uploads read better with a stamp. */
export function pastedImageName(file: File, now: Date, index: number): string {
  const extension = file.type === "image/jpeg" ? "jpg" : (file.type.split("/")[1] ?? "png").replace(/[^a-z0-9]/gi, "") || "png";
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `pasted-${stamp}${index > 0 ? `-${index + 1}` : ""}.${extension}`;
}
