/** The guides in a row that snaps card by card (`PickyHubDashboardPage.guideCarousel`). */
import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubCircleButton } from "../components/buttons";
import { useHub } from "../components/environment";
import { coverOf, localized, type Guide } from "../guides/catalog";
import { openGuide, type MediaUrl } from "../guides/GuideViewer";
import { GuideCover } from "../guides/media";
import { carouselPage, type CarouselPage } from "./carousel";

export function GuideCarousel({ guides, mediaUrl }: { guides: readonly Guide[]; mediaUrl: MediaUrl }): JSX.Element {
  const { modals } = useHub();
  const box = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ back: false, forward: false });
  const cards = (): HTMLElement[] => [...box.current!.children] as HTMLElement[];
  const page = (): CarouselPage => {
    const { left, width } = box.current!.getBoundingClientRect();
    return carouselPage(cards().map((card) => { const place = card.getBoundingClientRect(); return { left: place.left - left, right: place.right - left }; }), width);
  };
  const measure = (): void => {
    const { canGoBack: back, canGoForward: forward } = page();
    setEnds((held) => (held.back === back && held.forward === forward ? held : { back, forward }));
  };
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [guides]);
  const move = (by: 1 | -1): boolean => {
    const index = page().target(by);
    const card = index === undefined ? undefined : cards()[index];
    if (!card) return false;
    // The focus goes with the cards only when it was on one of them.
    if (box.current!.contains(document.activeElement)) card.focus({ preventScroll: true });
    card.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", inline: "start", block: "nearest" });
    return true;
  };
  return (
    <div class="hd-carousel">
      <div ref={box} class="hd-guides" onScroll={measure} onKeyDown={(event) => { if ((event.key === "ArrowLeft" && move(-1)) || (event.key === "ArrowRight" && move(1))) event.preventDefault(); }}>
        {guides.map((guide) => {
          const cover = coverOf(guide);
          return <button key={guide.id} type="button" class="hd-guide hb-focus" onClick={() => openGuide(modals, guide, mediaUrl)}><GuideCover url={cover === undefined ? undefined : mediaUrl(cover)} /><strong>{localized(guide.title)}</strong></button>;
        })}
      </div>
      {ends.back && <span class="hd-carousel-back"><HubCircleButton icon="chevron.left" size={36} label={t("hub.dashboard.guides.previous")} onPress={() => move(-1)} /></span>}
      {ends.forward && <span class="hd-carousel-forward"><HubCircleButton icon="chevron.right" size={36} label={t("hub.dashboard.guides.next")} onPress={() => move(1)} /></span>}
    </div>
  );
}
