/**
 * A component whose code arrives the first time it is drawn, so the first load does not carry it (the budget in
 * web/build.mjs). The service worker precaches the chunk, so later opens are instant and work offline. Until the code is
 * there nothing is drawn; a chunk that could not load (offline before it was ever cached) calls `onLoadFailed` and is
 * asked for again next time.
 *
 * Stylesheets stay with the entry: the build links only the entry's CSS, so a lazy module's styles are imported by
 * something the first load already has.
 */
import { useEffect, useState } from "preact/hooks";
import type { ComponentType, JSX } from "preact";

export function lazyComponent<P extends object>(
  load: () => Promise<ComponentType<P>>,
  /** Drawn until the code is there (a screen's loading row); nothing when omitted. */
  fallback?: () => JSX.Element,
): ComponentType<P & { onLoadFailed?: () => void }> {
  let pending: Promise<ComponentType<P>> | undefined;
  let loaded: ComponentType<P> | undefined;
  return function Lazy({ onLoadFailed, ...props }: P & { onLoadFailed?: () => void }): JSX.Element | null {
    const [component, setComponent] = useState(() => loaded);
    useEffect(() => {
      if (component) return;
      let cancelled = false;
      pending ??= load().then((value) => (loaded = value));
      pending.then(
        (value) => {
          if (!cancelled) setComponent(() => value);
        },
        () => {
          pending = undefined;
          if (!cancelled) onLoadFailed?.();
        },
      );
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [component]);
    const Loaded = component;
    return Loaded ? <Loaded {...(props as P)} /> : fallback ? fallback() : null;
  };
}
