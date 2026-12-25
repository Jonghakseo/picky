/**
 * Pictures in the conversation: one a tool read (Picky/HUD/Conversation/Bubbles/PickyToolImageBubbleView.swift), and the screenshots that
 * went with a request, with what else was sent of the screen behind them (PickyScreenContextThumbnailsView.swift). A row appears once the
 * size of its picture is known, so nothing below it ever moves; the picture itself follows.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import type { PickyScreenContextAttachment, PickySessionMessage, PickyToolImage } from "@src/protocol";
import { MiddleText } from "@ui/hud-panels/components/parts";
import { fileName } from "@ui/hud-panels/model/paths";
import { Icon } from "@ui/icon/Icon";
import { currentLocale, t } from "@ui/i18n";
import { screenContextRows, screenName } from "@ui/room/policy/screen-context";
import { Layer } from "../../hud/Popups";
import { capturedText } from "./captured";
import type { RowContext } from "./context";
import { screenshotSize, toolImageSize } from "./picture-size";

/** How far from the end a reader still counts as being there (`NEAR_BOTTOM` of the room). */
const END_SLACK = 80;

/** A row that appears after its neighbors: whoever stood at the end of the conversation still does. */
function useStayAtEnd(isShown: boolean): { current: HTMLDivElement | null } {
  const row = useRef<HTMLDivElement>(null);
  const isLate = useRef(false);
  useLayoutEffect(() => {
    if (!isShown) { isLate.current = true; return; }
    const [scroll, list] = [row.current?.closest(".room-scroll"), row.current?.closest(".msgs")];
    if (!isLate.current || !scroll || !list) return;
    isLate.current = false;
    const grown = row.current!.offsetHeight + (Number.parseFloat(getComputedStyle(list).rowGap) || 0);
    if (scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= grown + END_SLACK) scroll.scrollTop = scroll.scrollHeight;
  }, [isShown]);
  return row;
}

export function toolImageOf(context: RowContext): (props: { toolImage: PickyToolImage }) => JSX.Element | null {
  return function ToolImage({ toolImage: { path } }) {
    const picture = context.picture(path).value;
    const row = useStayAtEnd(picture.state !== "looking");
    useEffect(() => context.lookAgain(path), [path]);
    if (picture.state === "looking") return null;
    const name = fileName(path, context.place.value);
    return (
      <div ref={row} class="row row--agent">
        <div class="tool-image">
          <div class="tool-image-caption" title={path}><Icon name="photo" size={11} /><MiddleText class="tool-image-name" text={name} /></div>
          {picture.state === "gone" ? <div class="tool-image-missing" title={path}><Icon name="photo.badge.exclamationmark" size={12} /><span>{t("hud.toolImage.missing")}</span></div> : (
            <button type="button" class="tool-image-thumb" title={t("hud.toolImage.open.help")} aria-label={t("hud.toolImage.accessibilityLabel", name)} style={inPixels(toolImageSize(picture))} onClick={() => context.openFile(path)}>
              {picture.address ? <img src={picture.address} alt="" /> : picture.isBroken ? <Icon name="photo.badge.exclamationmark" size={12} /> : null}
            </button>
          )}
        </div>
      </div>
    );
  };
}

const inPixels = ({ width, height }: { width: number; height: number }): { width: string; height: string } => ({ width: `${width}px`, height: `${height}px` });

export function screenContextOf(context: RowContext): (props: { message: PickySessionMessage; screenContext: PickyScreenContextAttachment }) => JSX.Element | null {
  return function ScreenContext({ message, screenContext }) {
    const thumbs = useRef<HTMLDivElement>(null);
    const paths = screenContext.screenshots.map(({ path }) => path).join("\n");
    useEffect(() => { for (const { path } of screenContext.screenshots) context.lookAgain(path); }, [paths]);
    // They lie in a temporary folder: one that is gone is not drawn, and without any there is no row.
    const shots = screenContext.screenshots.flatMap((shot) => { const picture = context.picture(shot.path).value; return picture.state === "there" ? [{ shot, picture }] : []; });
    const row = useStayAtEnd(shots.length > 0);
    const isOpen = context.detailsOf.value === message.id;
    const show = (on: boolean): void => { context.detailsOf.value = on ? message.id : undefined; };
    if (shots.length === 0) return null;
    return (
      <div ref={row} class="row row--user screen-context">
        <div ref={thumbs} class="screen-context-thumbs">
          {shots.map(({ shot, picture }) => (
            <div class="screen-context-cell" key={shot.path} data-path={shot.path} style={inPixels(screenshotSize(picture, shots.length))}>
              <button type="button" class="screen-context-thumb" title={t("hud.toolImage.open.help")} aria-label={t("hud.screenContext.thumbnail.accessibilityLabel", screenName(shot))} onClick={() => context.openFile(shot.path)}>
                {picture.address ? <img src={picture.address} alt="" /> : null}
              </button>
              <button type="button" class={`screen-context-info${isOpen ? " is-open" : ""}`} title={t("hud.screenContext.showDetails")} aria-label={t("hud.screenContext.showDetails")} aria-haspopup="dialog" aria-expanded={isOpen} onClick={() => show(!isOpen)}><Icon name="info.circle.fill" size={13} /></button>
            </div>
          ))}
        </div>
        {isOpen && thumbs.current ? <Details screenContext={screenContext} at={thumbs.current.getBoundingClientRect()} onReveal={context.revealFile} onClose={() => show(false)} /> : null}
      </div>
    );
  };
}

/** What a popover under the row needs at most; with less it opens above, where there is more. */
const ROOM_BELOW = 280;

function Details({ screenContext, at, onReveal, onClose }: { screenContext: PickyScreenContextAttachment; at: DOMRect; onReveal: (path: string) => void; onClose: () => void }): JSX.Element {
  const { capturedAt, screenshots } = screenContext;
  const locale = currentLocale();
  const captured = capturedAt === undefined ? undefined : capturedText(capturedAt, Date.now(), locale);
  const rows = [...screenContextRows({ ...screenContext, capturedAt: undefined }, locale), ...(captured === undefined ? [] : [{ label: t("hud.screenContext.details.captured"), value: captured, clamp: 3 }])];
  const path = screenshots[0]?.path;
  const below = innerHeight - at.bottom;
  return (
    <Layer at={at} side={below < ROOM_BELOW && below < at.top ? "bottom" : "top"} role="dialog" label={t("hud.screenContext.details.title")} class="sc-details" onClose={onClose}>
      <strong>{t("hud.screenContext.details.title")}</strong>
      <dl>{rows.map(({ label, value, clamp }) => <div key={label}><dt>{label}</dt><dd title={value} style={{ "-webkit-line-clamp": String(clamp) }}>{value}</dd></div>)}</dl>
      {path === undefined ? null : <div class="sc-path"><span title={path}><MiddleText text={path} /></span><button type="button" onClick={() => onReveal(path)}>{t("hud.artifacts.action.reveal")}</button></div>}
    </Layer>
  );
}
