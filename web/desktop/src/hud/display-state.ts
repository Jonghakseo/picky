/**
 * What belongs to one display and not to the Host: where the dock is, its size, which groups are folded there, the ribbon and
 * the card's size (`hudDockPositions`, `hudDockSizePresetsByDisplayID`, `hudDockGroupCollapseByDisplayID`,
 * `hudDockExpansionPinnedByDisplayID` and `hudCardSizes` in the Mac's settings.json). The minimized state is not kept, as there.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { Size } from "../dock/layout";
import { DOCK_SIZE_PRESETS, type DockSide, type DockSizePreset } from "../pending-tokens";
import { DEFAULT_POSITION, type DockPosition } from "./placement";

export interface DisplayState {
  position: DockPosition;
  preset: DockSizePreset;
  collapsed: Record<string, boolean>;
  pinned: boolean;
  cardSize?: Size;
}

export type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

const DEFAULTS: DisplayState = { position: DEFAULT_POSITION, preset: "medium", collapsed: {}, pinned: false };
const SIDES: readonly DockSide[] = ["left", "right", "top", "bottom"];

export class DisplayStore {
  private readonly held;

  constructor(private readonly display: string, private readonly storage: KeyValueStore | undefined) {
    this.held = signal<DisplayState>(this.load());
  }

  get state(): ReadonlySignal<DisplayState> {
    return this.held;
  }

  update(change: Partial<DisplayState>): void {
    this.held.value = { ...this.held.value, ...change };
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.held.value));
    } catch {
      // Storage is full or blocked: the choice lasts as long as the page.
    }
  }

  private get key(): string {
    return `picky.display.${this.display}`;
  }

  private load(): DisplayState {
    try {
      const stored = JSON.parse(this.storage?.getItem(this.key) ?? "null") as Partial<DisplayState> | null;
      if (!stored || typeof stored !== "object") return DEFAULTS;
      const { position, preset } = stored;
      return {
        ...DEFAULTS,
        ...stored,
        position: position && SIDES.includes(position.side) && Number.isFinite(position.anchorPercent) ? position : DEFAULT_POSITION,
        preset: preset && DOCK_SIZE_PRESETS.includes(preset) ? preset : "medium",
        collapsed: stored.collapsed ?? {},
      };
    } catch {
      return DEFAULTS;
    }
  }
}
