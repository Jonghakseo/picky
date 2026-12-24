/**
 * Which answer about Google events counts (`PickyHubCalendarPage.loadEvents`, tools/meeting-spike/tla/CalendarListing.tla). For the
 * page that asks the Host. Every read has a number: one older than an answer already taken is dropped, so a slow read never
 * replaces a newer one, not even with a failure. Events shown for a period stay when a later read of it fails.
 */
import type { Span } from "./days";
import type { CalendarEvent, GoogleStatus } from "./types";

export interface Listing {
  period: Span;
  events: readonly CalendarEvent[];
  /** The period `events` were read for. */
  listedPeriod?: Span;
  google: GoogleStatus;
  asked: number;
  taken: number;
}
export type ListingAnswer = { isConnected: true; events: readonly CalendarEvent[] } | { isConnected: false } | "failed";

const isSame = (one: Span | undefined, other: Span): boolean => one?.start === other.start && one.end === other.end;

export const emptyListing = (period: Span): Listing => ({ period, events: [], google: "loading", asked: 0, taken: 0 });

/** A read starts; its number is `asked`. `isForced`: the user pressed "try again". */
export function askListing(listing: Listing, period: Span, isForced = false): Listing {
  return { ...listing, period, asked: listing.asked + 1, ...(isForced && listing.google === "failed" ? { google: listing.listedPeriod ? "listed" as const : "loading" as const } : {}) };
}

export function takeListing(listing: Listing, request: { number: number; period: Span }, answer: ListingAnswer): Listing {
  if (!isSame(listing.period, request.period) || request.number <= listing.taken) return listing;
  const taken = { ...listing, taken: request.number };
  if (answer === "failed") return { ...taken, google: "failed", events: isSame(listing.listedPeriod, request.period) ? listing.events : [] };
  return { ...taken, listedPeriod: request.period, google: answer.isConnected ? "listed" : "notConnected", events: answer.isConnected ? answer.events : [] };
}
