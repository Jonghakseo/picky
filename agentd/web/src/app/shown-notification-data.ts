/** What the service worker keeps with each notification (`sw.ts`). */
export interface ShownNotificationData {
  roomId: string;
  open?: "rooms";
  unread?: true;
  /** When it was shown, on this phone's clock. Missing on one an older service worker showed. */
  shownAt?: number;
}
