import { newCommandId } from "./commands";
import { CAPTURE_DRAFT_KEY, CAPTURE_REQUEST_KEY } from "./quick-capture";

const GENERATION = "picky.draftGeneration";
export const ROOM_DRAFT_PREFIX = "picky.draft.";

/** Each tab and each pending callback keeps the storage view it opened with. Before the
 * first disconnect, use the existing keys so upgrading or starting offline loses nothing. */
export class PairingDrafts {
  private readonly generation: string | null;
  private readonly prefix: string;
  private ended = false;

  constructor(private readonly storage = globalThis.localStorage) {
    this.generation = storage?.getItem(GENERATION) ?? null;
    this.prefix = this.generation ? `picky.pair.${this.generation}:` : "";
  }

  get current(): boolean {
    try {
      return !this.ended && (this.storage?.getItem(GENERATION) ?? null) === this.generation;
    } catch {
      return false;
    }
  }

  getItem(key: string): string | null {
    return this.current ? this.storage?.getItem(this.prefix + key) ?? null : null;
  }

  setItem(key: string, value: string): void {
    if (this.current) this.storage?.setItem(this.prefix + key, value);
  }

  removeItem(key: string): void {
    if (this.current) this.storage?.removeItem(this.prefix + key);
  }

  forget(): void {
    try {
      if (!this.current || !this.storage) return;
      const prefix = this.prefix + ROOM_DRAFT_PREFIX;
      const keys = Array.from({ length: this.storage.length }, (_, i) => this.storage.key(i));
      for (const key of keys) if (key?.startsWith(prefix)) this.storage.removeItem(key);
      this.removeItem(CAPTURE_DRAFT_KEY);
      this.removeItem(CAPTURE_REQUEST_KEY);
      // Rotate after making space, even if this tab had no drafts: another may still be composing.
      if (this.current) this.storage.setItem(GENERATION, newCommandId());
    } catch {
      // A blocked storage area must not prevent disconnection.
    } finally {
      this.ended = true;
    }
  }
}
