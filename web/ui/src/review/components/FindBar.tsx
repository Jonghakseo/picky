/** The find bar over a viewer (`PickyReviewFindBar` in PickyReviewFind.swift). */
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { t } from "../copy";
import type { FindResult } from "../model/find";
import type { ReviewMode } from "../model/types";
import { IconButton } from "./controls";

export function FindBar({ mode, query, result, focusToken, onQuery, onStep, onClose }: { mode: ReviewMode; query: string; result: FindResult; focusToken: number; onQuery: (query: string) => void; onStep: (delta: 1 | -1) => void; onClose: () => void }): JSX.Element {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current!.focus();
    field.current!.select();
  }, [focusToken]);
  const typed = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (event.key === "Enter") onStep(event.shiftKey ? -1 : 1);
    else if (event.key === "Escape") onClose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const [current, total] = [(result.currentIndex ?? -1) + 1, result.matches.length];
  return (
    <div class="rv-find" role="search">
      <input ref={field} type="text" value={query} placeholder={t(mode === "files" ? "hud.review.find.placeholder.file" : "hud.review.find.placeholder.changes")} aria-label={t("hud.review.find.field.accessibilityLabel")} spellcheck={false} onInput={(event) => onQuery(event.currentTarget.value)} onKeyDown={typed} />
      <span class="rv-find-count" role="status">{t(result.isCapped ? "hud.review.find.matchCount.capped" : "hud.report.search.matchCount", current, total)}</span>
      <IconButton symbol="chevron.up" size={14} label={t("hud.report.search.previous")} disabled={total === 0} onClick={() => onStep(-1)} />
      <IconButton symbol="chevron.down" size={14} label={t("hud.report.search.next")} disabled={total === 0} onClick={() => onStep(1)} />
      <IconButton symbol="xmark" size={14} label={t("hud.report.search.close")} onClick={onClose} />
    </div>
  );
}
