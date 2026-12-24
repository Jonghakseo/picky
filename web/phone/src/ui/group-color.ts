/** Mac dock group colors are `PickyDockGroupColor` names; room-list.css has one class each. One list for every screen that draws a group. */
const GROUP_COLORS: ReadonlySet<string> = new Set(["teal", "amber", "blue", "purple", "red", "pink", "gray"]);

export function groupClass(color: string): string {
  return GROUP_COLORS.has(color) ? `group-${color}` : "";
}
