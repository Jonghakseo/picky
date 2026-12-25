/**
 * What belongs to one display and not to the Host: where the dock is, its size, which groups are folded there, the ribbon and
 * the card's size (`hudDockPositions`, `hudDockSizePresetsByDisplayID`, `hudDockGroupCollapseByDisplayID`,
 * `hudDockExpansionPinnedByDisplayID` and `hudCardSizes` in the Mac's settings.json). The minimized state is not kept, as there.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { ReportPreferences } from "@ui/hud-panels/components/ReportViewer";
import type { Rect, Size } from "../dock/layout";
import { appTokens } from "@ui/desktop/tokens/shared";
import { DOCK_SIZE_PRESETS, type DockSide, type DockSizePreset } from "../tokens";
import { DEFAULT_POSITION, type DockPosition } from "./placement";

export interface DisplayState {
  position: DockPosition;
  preset: DockSizePreset;
  collapsed: Record<string, boolean>;
  pinned: boolean;
  cardSize?: Size;
  /** The app's text size, 1 is 100%. It belongs to the app, not the display; the page keeps it until a settings topic does. */
  fontScale: number;
  /** Where the last report and tool history window was. */
  windows?: { report?: Rect; toolHistory?: Rect };
  /** The reader's zoom and outline, for every report. */
  report?: ReportPreferences;
}

export type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

const DEFAULTS: DisplayState = { position: DEFAULT_POSITION, preset: "medium", collapsed: {}, pinned: false, fontScale: 1 };
const SIDES: readonly DockSide[] = ["left", "right", "top", "bottom"];

const { appMinimum, appMaximum, appStep, defaults } = appTokens.fontScales;

function clampedScale(scale: number): number {
  // Steps of a tenth, without what adding tenths leaves behind.
  return Number.isFinite(scale) ? Math.min(appMaximum, Math.max(appMinimum, Math.round(scale / appStep) / Math.round(1 / appStep))) : defaults.app;
}

export function nextFontScale(scale: number, change: "textLarger" | "textSmaller" | "textReset"): number {
  return change === "textReset" ? defaults.app : clampedScale(scale + (change === "textLarger" ? appStep : -appStep));
}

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
        fontScale: clampedScale(stored.fontScale ?? 1),
      };
    } catch {
      return DEFAULTS;
    }
  }
}
