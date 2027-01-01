import type { JSX, TargetedPointerEvent } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ConnectionNotice } from "../app/connection-notice";
import { t } from "../app/i18n";
import { goBack } from "../app/navigation";
import { ConnectionChip } from "../ui/connection-chip";
import { Spinner } from "../ui/icons";
import "../styles/image-viewer.css";

type Point = { x: number; y: number };
type View = Point & { scale: number };
type Pointer = TargetedPointerEvent<HTMLDivElement>;
const center = { x: 0, y: 0 };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (n: number, bound: number) => Math.max(-bound, Math.min(n, bound));

function gesture([a, b]: Point[]) {
  return b ? { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, span: distance(a, b) } : { at: a, span: 0 };
}

/** A null view follows the available space. Offsets are from its center, in CSS pixels. */
export function ImageViewer({ name, url, share, notice, connection }: {
  name: string; url: string; share: JSX.Element | null; notice?: string; connection?: ConnectionNotice;
}): JSX.Element {
  const stage = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const points = useRef(new Map<number, Point>()).current;
  const start = useRef<(Point & { time: number }) | null>(null);
  const lastTap = useRef<typeof start.current>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setArea({ width, height });
      setView(null);
      points.clear();
      start.current = lastTap.current = null;
    });
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, [points]);

  const ready = image.width > 0 && area.width > 0 && area.height > 0;
  const fit = ready ? Math.min(1, area.width / image.width, area.height / image.height) : 1;
  const { x, y, scale } = view ?? { ...center, scale: fit };
  const width = image.width * scale;
  const height = image.height * scale;

  // Keep the image point under the fingers fixed as the midpoint moves and the span changes.
  function move(from: Point, to: Point, ratio: number) {
    setView((previous) => {
      const old = previous ?? { ...center, scale: fit };
      const next = Math.min(8, Math.max(fit, old.scale * ratio));
      if (next <= fit) return null;
      return {
        scale: next,
        x: clamp(to.x + (old.x - from.x) * next / old.scale, Math.max(0, image.width * next - area.width) / 2),
        y: clamp(to.y + (old.y - from.y) * next / old.scale, Math.max(0, image.height * next - area.height) / 2),
      };
    });
  }
  function position(event: Pointer) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
  }
  function down(event: Pointer) {
    if (!ready || event.button !== 0 || points.size >= 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = position(event);
    points.set(event.pointerId, point);
    start.current = points.size === 1 ? { ...point, time: event.timeStamp } : null;
    if (!start.current) lastTap.current = null;
  }
  function drag(event: Pointer) {
    if (!points.has(event.pointerId)) return;
    const before = gesture([...points.values()]);
    const point = position(event);
    points.set(event.pointerId, point);
    if (start.current && distance(start.current, point) > 8) start.current = lastTap.current = null;
    const after = gesture([...points.values()]);
    move(before.at, after.at, before.span ? after.span / before.span : 1);
  }
  function end(event: Pointer) {
    if (!points.delete(event.pointerId)) return;
    const tap = start.current;
    start.current = null;
    if (!tap || event.type !== "pointerup" || event.timeStamp - tap.time > 300) return;
    const previous = lastTap.current;
    if (previous && tap.time - previous.time < 350 && distance(tap, previous) < 32) {
      lastTap.current = null;
      if (view) setView(null);
      else move(tap, tap, 1 / fit);
    } else lastTap.current = tap;
  }

  return (
    <div class="app-shell image-viewer">
      <div class="viewer-bar">
        <button type="button" aria-label={t("common.close")} onClick={() => goBack()}>✕</button>
        <ConnectionChip notice={connection} />
        {share}
        {ready && <a href={url} download={name}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 2V12M5 8L9 12L13 8M2 12V16H16V12" />
          </svg>{t("remote.preview.save")}
        </a>}
      </div>
      {notice && <div role="status">{notice}</div>}
      <div class="viewer-stage" ref={stage} onPointerDown={down} onPointerMove={drag} onPointerUp={end}
        onPointerCancel={end} onLostPointerCapture={end}>
        <img src={url} alt={name} draggable={false} decoding="async"
          style={{ width: `${width}px`, height: `${height}px`, left: `${(area.width - width) / 2 + x}px`, top: `${(area.height - height) / 2 + y}px` }}
          onLoad={({ currentTarget }) => setImage({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
          onError={() => setFailed(true)} />
        {failed ? <span role="alert">{t("remote.preview.cannotOpen.help")}</span> : !ready && <Spinner />}
        {view && <div class="viewer-map" aria-hidden="true">
          <img src={url} alt="" />
          <div style={{
            left: `${Math.max(0, (width - area.width) / 2 - x) / width * 100}%`,
            top: `${Math.max(0, (height - area.height) / 2 - y) / height * 100}%`,
            width: `${Math.min(1, area.width / width) * 100}%`, height: `${Math.min(1, area.height / height) * 100}%`,
          }} />
        </div>}
      </div>
      <div class="viewer-bar">
        <h1>{name}{ready && <small>{image.width.toLocaleString()} × {image.height.toLocaleString()} px</small>}</h1>
        {ready && <div class="viewer-scale">
          <button type="button" aria-pressed={!view} onClick={() => setView(null)}>{t("remote.preview.fit")}</button>
          <button type="button" aria-pressed={!!view && scale === 1} onClick={() => move(center, center, 1 / scale)}>100%</button>
        </div>}
      </div>
    </div>
  );
}
