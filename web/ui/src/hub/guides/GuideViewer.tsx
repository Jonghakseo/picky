/** A guide one screen at a time (`PickyHubGuideViewerDialog`). The dashboard opens it too. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { HubModalHeader } from "../components/modal";
import type { ModalHost } from "../model/modal-host";
import { localized, type Guide } from "./catalog";
import { GuidePicture } from "./media";

/** `present(width:)` in PickyHubGuidesPage and PickyHubDashboardPage. */
const VIEWER_WIDTH = 720;
export type MediaUrl = (name: string) => string;

function GuideViewer({ guide, mediaUrl, onClose }: { guide: Guide; mediaUrl: MediaUrl; onClose: () => void }): JSX.Element {
  const [index, setIndex] = useState(0);
  /** Undefined follows the system's wish for less motion, until the reader chooses. It holds for the whole guide. */
  const [choice, setChoice] = useState<boolean>();
  const isPlaying = choice ?? !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const { steps } = guide;
  const step = steps[index]!;
  const isLast = index === steps.length - 1;
  const move = (by: number): boolean => {
    const next = Math.max(0, Math.min(index + by, steps.length - 1));
    setIndex(next);
    return next !== index;
  };
  return (
    <div class="hg-viewer" onKeyDown={(event) => { if ((event.key === "ArrowLeft" && move(-1)) || (event.key === "ArrowRight" && move(1))) event.preventDefault(); }}>
      <HubModalHeader title={localized(guide.title)} {...(steps.length > 1 ? { meta: t("hub.guides.viewer.progress", index + 1, steps.length) } : {})} onClose={onClose} />
      <GuidePicture url={mediaUrl(localized(step.media))} isPlaying={isPlaying} onToggle={() => setChoice(!isPlaying)} />
      <p class="hb-selectable" aria-live="polite">{localized(step.caption)}</p>
      <footer>
        {steps.length > 1 && <HubButton title={t("hub.guides.viewer.previous")} role="secondary" icon="chevron.left" isEnabled={index > 0} onPress={() => move(-1)} />}
        {isLast ? <HubButton title={t("common.close")} onPress={onClose} /> : <HubButton title={t("hub.guides.viewer.next")} icon="chevron.right" onPress={() => move(1)} />}
      </footer>
    </div>
  );
}

/** The window gives the focus back to the card that called this. */
export const openGuide = (modals: ModalHost, guide: Guide, mediaUrl: MediaUrl): number => modals.present({ width: VIEWER_WIDTH, label: localized(guide.title), content: () => <GuideViewer guide={guide} mediaUrl={mediaUrl} onClose={() => modals.dismiss()} /> });
