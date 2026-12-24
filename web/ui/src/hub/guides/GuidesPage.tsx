/** Guides and update notes as cards (`PickyHubGuidesPage`, `PickyHubGuideCardView`). */
import type { JSX } from "preact";
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { useHub } from "../components/environment";
import { HubColumn, HubEmptyState, HubPageHeader } from "../components/states";
import { columnCount } from "../model/layout";
import type { HubPageProps } from "../shell/registry";
import { coverOf, guideSections, localized, type Guide } from "./catalog";
import { openGuide, type MediaUrl } from "./GuideViewer";
import { GuideCover } from "./media";

export interface GuidesPageProps extends HubPageProps {
  /** From `readGuides`. */
  guides: readonly Guide[];
  mediaUrl: MediaUrl;
}

export function GuideCard({ guide, mediaUrl, onOpen }: { guide: Guide; mediaUrl: MediaUrl; onOpen: () => void }): JSX.Element {
  const cover = coverOf(guide);
  return (
    <button type="button" class="hb-card hg-card hb-focus" aria-label={`${localized(guide.title)}, ${t("hub.guides.card.openHint")}`} onClick={onOpen}>
      <GuideCover url={cover === undefined ? undefined : mediaUrl(cover)} />
      <span><strong>{localized(guide.title)}</strong><span>{localized(guide.summary)}</span></span>
    </button>
  );
}

export function GuidesPage({ guides, mediaUrl }: GuidesPageProps): JSX.Element {
  const { modals, contentWidth, fontScale } = useHub();
  const columns = columnCount(contentWidth, { maximum: 2, minimumCardWidth: hubTokens.layout.cardMinWidth * fontScale, spacing: hubTokens.space.field });
  return (
    <HubColumn>
      <HubPageHeader title={t("hub.nav.guides")} subtitle={t("hub.page.guides.subtitle")} />
      {guides.length === 0 ? <HubEmptyState icon="book.closed" title={t("hub.guides.empty.title")} message={t("hub.guides.empty.message")} /> : (
        <div class="hg-sections" role="group" aria-label={t("hub.guides.feed.accessibilityLabel")}>
          {guideSections(guides).map((section) => (
            <section key={section.id}>
              {section.titleKey !== undefined && <h2>{t(section.titleKey)}</h2>}
              <div class="hg-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                {section.guides.map((guide) => <GuideCard key={guide.id} guide={guide} mediaUrl={mediaUrl} onOpen={() => openGuide(modals, guide, mediaUrl)} />)}
              </div>
            </section>
          ))}
        </div>
      )}
    </HubColumn>
  );
}
