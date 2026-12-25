/** What a page tells about where the user is looking, for the notices that depend on it. */
export interface AttentionCommands {
  /** The pointer came over the dock's row for new mail on this display, or left it. The row stays meanwhile. */
  "arrival.hover": { args: { display: string; isOver: boolean }; result: null };
  /** The Hub is the window the user works in, or is not any more: what its page shows needs no notice. */
  "hub.noteFront": { args: { isFront: boolean }; result: null };
}
