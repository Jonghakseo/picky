/**
 * A component whose code arrives the first time it is drawn, so the first load does not carry it (the budget in
 * web/phone/build.mjs). The service worker precaches the chunk, so later opens are instant and work offline. Until the code is
 * there `loading` is drawn (nothing when omitted).
 *
 * A chunk can fail to arrive: offline before it was ever cached, or a page still running an older build after Picky
 * updated (the new service worker dropped the old chunks and the gateway no longer has them). Then:
 * - a screen (`failed` given) draws its failure with "Try again", or "Reload" when a newer build is known;
 * - a sheet calls `onLoadFailed`, where its owner turns the sheet's open state back off, and reports the failure
 *   (`lazyLoadFailure`), which the room or the list shows as their usual one line. The chunk is asked for again next time.
 *
 * Stylesheets stay with the entry: the build links only the entry's CSS, so a lazy module's styles are imported by
 * something the first load already has.
 */
import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import type { ComponentType, JSX } from "preact";

/** Where a sheet's failure is told: above the room's composer, or on the room list. */
export type LazyPlace = "room" | "list";

/**
 * The last sheet whose code did not arrive (`recovered: false`), or, after such a failure, the first sheet of that place
 * whose code then arrived (`recovered: true`), which takes the failure line away. A new object every time, so the same
 * place can show it again. Whoever shows it sets it back to undefined.
 */
export const lazyLoadFailure = signal<{ place: LazyPlace; recovered: boolean } | undefined>(undefined);

/** How long the list's failure line stays (the room's stays until the next tap of that sheet works or another line replaces it). */
export const LAZY_FAILURE_NOTICE_MS = 4_000;

/** Places whose failure line may still be on screen. */
const failedPlaces = new Set<LazyPlace>();

let newBuildKnown: () => boolean = () => false;

/** main.tsx tells whether the gateway serves a newer build than this page runs (the likely reason a chunk is gone). */
export function setNewBuildCheck(check: () => boolean): void {
  newBuildKnown = check;
}

export function lazyFailureIsNewBuild(): boolean {
  return newBuildKnown();
}

export interface LazyOptions {
  loading?: () => JSX.Element;
  /** A screen: what to draw when the code did not arrive. `retry` asks for it again. */
  failed?: (retry: () => void) => JSX.Element;
  /** A sheet: where its failure is told (see `lazyLoadFailure`). */
  place?: LazyPlace;
}

export function lazyComponent<P extends object>(
  load: () => Promise<ComponentType<P>>,
  options: LazyOptions | (() => JSX.Element) = {},
): ComponentType<P & { onLoadFailed?: () => void }> {
  const { loading, failed, place } = typeof options === "function" ? { loading: options } : options;
  let pending: Promise<ComponentType<P>> | undefined;
  let loaded: ComponentType<P> | undefined;
  return function Lazy({ onLoadFailed, ...props }: P & { onLoadFailed?: () => void }): JSX.Element | null {
    const [component, setComponent] = useState(() => loaded);
    const [failedNow, setFailedNow] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (component) return;
      let cancelled = false;
      pending ??= load().then((value) => (loaded = value));
      pending.then(
        (value) => {
          if (cancelled) return;
          setComponent(() => value);
          if (place && failedPlaces.delete(place)) lazyLoadFailure.value = { place, recovered: true };
        },
        () => {
          pending = undefined;
          if (cancelled) return;
          setFailedNow(true);
          onLoadFailed?.();
          if (!failed && place) {
            failedPlaces.add(place);
            lazyLoadFailure.value = { place, recovered: false };
          }
        },
      );
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [component, attempt]);
    const Loaded = component;
    if (Loaded) return <Loaded {...(props as P)} />;
    if (failedNow && failed) {
      return failed(() => {
        setFailedNow(false);
        setAttempt((value) => value + 1);
      });
    }
    return loading && !failedNow ? loading() : null;
  };
}
