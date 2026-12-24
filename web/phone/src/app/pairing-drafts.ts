import { newCommandId } from "./commands";
import { CAPTURE_DRAFT_KEY, CAPTURE_REQUEST_KEY } from "./quick-capture";

const GENERATION = "picky.draftGeneration";
const OWNER = "picky.draftDevice";
export const ROOM_DRAFT_PREFIX = "picky.draft.";

/** Each tab and each pending callback keeps the storage view it opened with. Before the
 * first disconnect, use the existing keys so upgrading or starting offline loses nothing. */
export class PairingDrafts {
  private readonly generation: string | null;
  private readonly prefix: string;
  private ended = false;

  private readonly storage?: Storage;

  constructor() {
    try {
      const storage = globalThis.localStorage;
      this.generation = storage?.getItem(GENERATION) ?? null;
      this.storage = storage;
    } catch {
      // Never fall back to reading legacy keys when the namespace could not be read.
      this.generation = null;
    }
    this.prefix = this.generation ? `picky.pair.${this.generation}:` : "";
  }

  get deviceId(): string | undefined {
    try {
      return this.getItem(OWNER) ?? undefined;
    } catch {
      return undefined;
    }
  }

  rememberDevice(id: string): void {
    try {
      this.setItem(OWNER, id);
    } catch {
      // The offline copy can still identify an earlier device.
    }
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
      const storage = this.storage;
      if (!this.current || !storage) return;
      const prefix = this.prefix + ROOM_DRAFT_PREFIX;
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
      for (const key of keys) if (key?.startsWith(prefix)) storage.removeItem(key);
      this.removeItem(CAPTURE_DRAFT_KEY);
      this.removeItem(CAPTURE_REQUEST_KEY);
      this.removeItem(OWNER);
      // Rotate after making space, even if this tab had no drafts: another may still be composing.
      if (this.current) storage.setItem(GENERATION, newCommandId());
    } catch {
      // A blocked storage area must not prevent disconnection.
    } finally {
      this.ended = true;
    }
  }
}
