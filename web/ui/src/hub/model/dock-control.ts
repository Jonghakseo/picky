/** The sidebar's Dock row (`PickyHubDockControl`, `PickyHUDDockVisibilitySnapshot`). */
import type { SymbolName } from "../../icon/Icon";

export interface DockVisibility {
  defaultVisible: boolean;
  byDisplay: Readonly<Record<string, boolean>>;
}

export const isDockVisible = ({ defaultVisible, byDisplay }: DockVisibility, display: string | undefined): boolean =>
  (display !== undefined && Object.hasOwn(byDisplay, display) ? byDisplay[display]! : defaultVisible);

/** A display that agrees with the default keeps no entry of its own. */
export function withDockVisible(visibility: DockVisibility, display: string, visible: boolean): DockVisibility {
  if (isDockVisible(visibility, display) === visible) return visibility;
  const { [display]: _, ...others } = visibility.byDisplay;
  return { ...visibility, byDisplay: visible === visibility.defaultVisible ? others : { ...others, [display]: visible } };
}

/** With several displays the row opens a list of them; with one it shows or hides the dock. */
export const showsDisplayPicker = (displays: readonly unknown[]): boolean => displays.length > 1;

export function dockRow(displays: readonly unknown[], visibility: DockVisibility, target: string | undefined): { titleKey: string; icon: SymbolName } {
  if (showsDisplayPicker(displays)) return { titleKey: "hub.dock.control", icon: "display.2" };
  return isDockVisible(visibility, target) ? { titleKey: "footer.dock.hide", icon: "dock.rectangle" } : { titleKey: "footer.dock.show", icon: "dock.arrow.up.rectangle" };
}
