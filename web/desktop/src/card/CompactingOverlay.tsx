/** Covers the conversation while it is compacted, clicks included (`PickyCompactingOverlayView`). The header and the composer stay free. */
import type { JSX } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { t } from "@ui/i18n";

export function CompactingOverlay({ card }: { card: { current: HTMLElement | null } }): JSX.Element | null {
  const [box, setBox] = useState<{ top: number; height: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const scroll = card.current?.querySelector<HTMLElement>(".room-scroll");
    if (!scroll) return;
    const measure = (): void => setBox({ top: scroll.offsetTop, height: scroll.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, []);
  if (!box) return null;
  return (
    <div class="hud-card-compacting" role="status" style={{ top: `${box.top}px`, height: `${box.height}px` }}>
      <span class="hud-card-compacting-label"><span class="recovery-spinner" aria-hidden="true" />{t("hud.compact.running")}</span>
    </div>
  );
}
