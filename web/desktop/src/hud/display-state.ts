/**
 * What belongs to one display and not to the Host: where the dock is, its size, which groups are folded there, the ribbon and
 * the card's size (`hudDockPositions`, `hudDockSizePresetsByDisplayID`, `hudDockGroupCollapseByDisplayID`,
 * `hudDockExpansionPinnedByDisplayID` and `hudCardSizes` in the Mac's settings.json). The minimized state is not kept, as there.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { Rect, Size } from "../dock/layout";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import { DOCK_SIZE_PRESETS, HUD, type DockSide, type DockSizePreset } from "../tokens";
import { clampedScale } from "../page/text-size";
import { DEFAULT_POSITION, type DockPosition } from "./placement";

export interface DisplayState {
  position: DockPosition;
  preset: DockSizePreset;
  collapsed: Record<string, boolean>;
  pinned: boolean;
  cardSize?: Size;
  /** The app's text size where no settings say it (a recorded page): 1 is 100%. */
  fontScale: number;
  /** Where the last report and tool history window was. */
  windows?: { report?: Rect; toolHistory?: Rect };
}

export type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

const DEFAULTS: DisplayState = { position: DEFAULT_POSITION, preset: "medium", collapsed: {}, pinned: false, fontScale: 1 };
const SIDES: readonly DockSide[] = ["left", "right", "top", "bottom"];

const PRESETS: Readonly<Record<AppSettings["hudDockSizePreset"], DockSizePreset>> = { s: "small", m: "medium", l: "large" };

/** What a display without a choice of its own shows: this display's entry in the settings, or the one for every display. */
export function displayDefaults(settings: SettingsState | undefined, display: string): Partial<DisplayState> {
  const app = settings?.app?.values as Partial<AppSettings> | undefined;
  const preset = app?.hudDockSizePresetsByDisplayID?.[display] ?? app?.hudDockSizePreset;
  const stored = app?.hudDockPositions?.[display] ?? app?.hudDockPositions?.default;
  return {
    ...(preset && Object.hasOwn(PRESETS, preset) ? { preset: PRESETS[preset] } : {}),
    ...(stored && SIDES.includes(stored.side) ? { position: { side: stored.side, anchorPercent: storedAnchor(stored.anchorPercent) } } : {}),
  };
}

/** `clampedDockTopAnchorPercent`. */
function storedAnchor(percent: unknown): number {
  const { minimum, maximum } = HUD.anchorRange;
  return typeof percent === "number" && Number.isFinite(percent) ? Math.min(Math.max(percent, minimum), maximum) : DEFAULT_POSITION.anchorPercent;
}

/** Of a card (`PickyHUDCardSize`). Its least size and the screen's room are applied where it is drawn. */
const storedSide = (points: number): number => Math.round(Math.min(points, 10_000));

export class DisplayStore {
  private readonly held;
  private defaults: Partial<DisplayState> = {};
  /** Only what was chosen on this display. */
  private own: Partial<DisplayState>;

  constructor(private readonly display: string, private readonly storage: KeyValueStore | undefined) {
    this.own = this.load();
    this.held = signal<DisplayState>({ ...DEFAULTS, ...this.own });
  }

  get state(): ReadonlySignal<DisplayState> {
    return this.held;
  }

  /** The settings changed. A choice of this display stays. */
  follow(settings: SettingsState | undefined): void {
    const defaults = displayDefaults(settings, this.display);
    if (JSON.stringify(defaults) === JSON.stringify(this.defaults)) return;
    this.defaults = defaults;
    this.held.value = { ...DEFAULTS, ...defaults, ...this.own };
  }

  update(change: Partial<DisplayState>): void {
    this.own = { ...this.own, ...change };
    this.held.value = { ...this.held.value, ...change };
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.own));
    } catch {
      // Storage is full or blocked: the choice lasts as long as the page.
    }
  }

  private get key(): string {
    return `picky.display.${this.display}`;
  }

  /** What cannot be read is no choice. */
  private load(): Partial<DisplayState> {
    try {
      const stored = JSON.parse(this.storage?.getItem(this.key) ?? "null") as Partial<DisplayState> | null;
      if (!stored || typeof stored !== "object") return {};
      const { position, preset, fontScale, collapsed, cardSize, ...rest } = stored;
      return {
        ...rest,
        ...(position && SIDES.includes(position.side) && Number.isFinite(position.anchorPercent) ? { position: { ...position, anchorPercent: storedAnchor(position.anchorPercent) } } : {}),
        ...(preset && DOCK_SIZE_PRESETS.includes(preset) ? { preset } : {}),
        ...(collapsed ? { collapsed } : {}),
        ...(cardSize && Number.isFinite(cardSize.width) && Number.isFinite(cardSize.height) ? { cardSize: { width: storedSide(cardSize.width), height: storedSide(cardSize.height) } } : {}),
        ...(fontScale === undefined ? {} : { fontScale: clampedScale(fontScale) }),
      };
    } catch {
      return {};
    }
  }
}
