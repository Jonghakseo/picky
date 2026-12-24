/** Which guide cards are cut off, and where the arrows go (`PickyHubGuideCarouselPage`). */
import { hubTokens } from "../../desktop/tokens/hub";

const { tolerance } = hubTokens.guideCarouselPage;

export interface CardPlace {
  left: number;
  right: number;
}
export interface CarouselPage {
  canGoBack: boolean;
  canGoForward: boolean;
  /** The card to put at the start; undefined at an end. */
  target(by: 1 | -1): number | undefined;
}

/** `places`: every card's edges inside the visible part, which is `width` wide. Without them nothing is known to be cut off. */
export function carouselPage(places: readonly CardPlace[], width: number): CarouselPage {
  const isWhole = ({ left, right }: CardPlace): boolean => left >= -tolerance && right <= width + tolerance;
  const isMeasured = places.length > 0 && width > 0;
  const canGoBack = isMeasured && !isWhole(places[0]!);
  const canGoForward = isMeasured && !isWhole(places.at(-1)!);
  const whole = places.findIndex(isWhole);
  const first = whole >= 0 ? whole : places.findIndex(({ right }) => right > 0);
  return {
    canGoBack, canGoForward,
    target: (by) => (by < 0 ? (canGoBack ? Math.max(first - 1, 0) : undefined) : canGoForward ? Math.min(first + 1, places.length - 1) : undefined),
  };
}
