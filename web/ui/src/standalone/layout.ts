/**
 * `picky:layout`, one of the three questions web/ui asks the page it runs in (the others are beside this file). Each app's
 * build resolves these names to its own modules with the same exports (the phone's are in web/phone/src/app/), so web/ui
 * never imports an app. The modules here stand for a page with no shell; web/ui is typechecked and tested against them.
 */

/** True when the room list is beside the room: sheets are drawers there, and "back" is not theirs. Read when one opens. */
export function currentWide(): boolean {
  return true;
}

/** From this window width the wide room's drawer is a column. The media query in room/styles/room-wide.css has the same number. */
export const SIDE_COLUMN_MIN_WIDTH = 1200;
