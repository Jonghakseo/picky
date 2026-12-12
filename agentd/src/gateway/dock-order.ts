/**
 * The phone's room order and groups from the Host's dock layout (docs/remote-pwa-implementation.md 2.6).
 *
 * `cycleSessionIds` is a port of `PickyDockProjector.cycleSessionIDs` (`Picky/HUD/Dock/PickyDockGrouping.swift`), the flattening
 * the Mac app used to build `hub.overlay.activeSessionIds`. Both sides run the cases in `contracts/dock-order/`
 * (`dock-order.test.ts`, `PickyDockOrderContractTests.swift`), so the phone keeps the Mac Dock's order whether the app is open
 * or not.
 */
import type { DockGroup, DockLayout } from "../host/dock-layout-policy.js";
import type { RemoteDockGroup } from "../remote/protocol.js";

/**
 * Active Pickles in dock order: top-level sessions and each group's members in their stored order, then active Pickles the
 * layout does not know yet, in the caller's fallback order. A session listed twice keeps its first place.
 */
export function cycleSessionIds(layout: DockLayout, activeSessionIds: readonly string[]): string[] {
  const active = new Set(activeSessionIds);
  const result: string[] = [];
  const seen = new Set<string>();
  const appendIfActive = (id: string): void => {
    if (!active.has(id) || seen.has(id)) return;
    seen.add(id);
    result.push(id);
  };
  for (const entry of layout.entries) {
    if (entry.kind === "session") appendIfActive(entry.id);
    else entry.group.memberSessionIDs.forEach(appendIfActive);
  }
  activeSessionIds.forEach(appendIfActive);
  return result;
}

/** `PickyDockGroupColor` by raw value, as the app named them in `hub.overlay` (`String(describing:)` of the case). */
const GROUP_COLOR_NAMES = ["teal", "amber", "blue", "pink", "purple", "red", "gray"] as const;

/** A colour this build does not know reads as the neutral one, as the Swift decoder's fallback does. */
export function dockGroupColorName(colorRaw: number): string {
  return GROUP_COLOR_NAMES[colorRaw] ?? "gray";
}

/** The overlay's wire name: trimmed, "Untitled" when empty, capped like `PickyRemoteOverlayBuilder`. */
function groupWireName(group: DockGroup): string {
  const trimmed = group.name.trim();
  return (trimmed === "" ? "Untitled" : trimmed).slice(0, 200);
}

/** The groups as the phone's list reads them, in dock order, with each group's members that are known sessions. */
export function remoteDockGroups(layout: DockLayout, known: ReadonlySet<string>): Array<RemoteDockGroup & { memberIds: string[] }> {
  return layout.entries.flatMap((entry) => {
    if (entry.kind !== "group") return [];
    const { group } = entry;
    const memberIds = [...new Set(group.memberSessionIDs)].filter((id) => known.has(id));
    return [{ id: group.id, name: groupWireName(group), color: dockGroupColorName(group.colorRaw), memberIds }];
  });
}
