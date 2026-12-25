/**
 * "Latest" at the bottom right of the conversation (`PickyConversationListView.jumpToLatestButton`). The room's own button says only that
 * something is new; the Mac's also says that a Pickle works on below, and goes to the first line of what was not read.
 */
import type { JSX, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { hudTokens } from "../tokens";

const { bottomPinThreshold } = hudTokens.conversationScroll;
/** `readingAnchorLeadInset`: the end of the message before stays in view. */
const LEAD = 60;

export type LatestAction = "hidden" | "latest" | "runningBelow";

/** `PickyConversationScrollPolicy.latestAction`. `isHolding`: the reader is at the first line of the newest reply. */
export function latestAction({ isAtEnd, isHolding, hasUnread, isRunning }: { isAtEnd: boolean; isHolding: boolean; hasUnread: boolean; isRunning: boolean }): LatestAction {
  if (isAtEnd) return "hidden";
  if (isRunning && (hasUnread || !isHolding)) return "runningBelow";
  return hasUnread ? "latest" : "hidden";
}

/** Rows somebody reads: not what the user wrote, nor the line that says what is going on. */
const READABLE = ":is(.bubble-unit:has(> .row--agent), .row--agent, .notify, .q-bubble, .compact-done)";

/** The newest of them. A message's box has no size of its own, so its first part stands for it. */
export const newestReply = (scroll: Element): HTMLElement | undefined => [...scroll.querySelectorAll<HTMLElement>(`.msgs > .msg > ${READABLE}:first-child`)].at(-1);

/** Its message, unless the user wrote after it. */
export const newestReplyId = (scroll: Element): string | undefined => {
  const box = newestReply(scroll)?.parentElement;
  let next = box?.nextElementSibling;
  while (next && !next.matches(".msg:has(> .bubble-unit > .row--user)")) next = next.nextElementSibling;
  return next ? undefined : box?.dataset.messageId;
};

/**
 * How far a reader at the end is taken as something arrives: to the end, but not past the first line of a reply that came since (`known`
 * was there) and is longer than the card. One who went on reading below that line is at its end again, and follows it.
 */
export function followTo(scroll: HTMLElement, known: string | undefined): number {
  const end = scroll.scrollHeight - scroll.clientHeight;
  const id = newestReplyId(scroll);
  if (id === undefined || id === known) return end;
  const start = scroll.scrollTop + newestReply(scroll)!.getBoundingClientRect().top - scroll.getBoundingClientRect().top - LEAD;
  return scroll.scrollTop > start + 1 ? end : Math.min(end, start);
}

export function JumpButton({ card, isRunning, newestText }: { card: RefObject<HTMLElement | null>; isRunning: boolean; /** Changes when the newest message comes or grows. */ newestText: string }): JSX.Element | null {
  const [isAtEnd, setAtEnd] = useState(true);
  const [isHolding, setHolding] = useState(false);
  const [hasUnread, setUnread] = useState(false);
  const known = useRef(newestText);
  const scroller = (): HTMLElement | null => card.current?.querySelector<HTMLElement>(".room-scroll") ?? null;

  useEffect(() => {
    const scroll = scroller();
    if (!scroll) return;
    const look = (): void => {
      const rest = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
      const atEnd = rest <= bottomPinThreshold;
      setAtEnd(atEnd);
      if (atEnd) setUnread(false);
      const row = newestReply(scroll);
      const top = row ? row.getBoundingClientRect().top - scroll.getBoundingClientRect().top : Number.NaN;
      setHolding(Math.abs(top - LEAD) <= bottomPinThreshold);
    };
    look();
    scroll.addEventListener("scroll", look, { passive: true });
    const observer = new ResizeObserver(look);
    observer.observe(scroll);
    const messages = scroll.querySelector(".msgs");
    if (messages) observer.observe(messages);
    return () => { scroll.removeEventListener("scroll", look); observer.disconnect(); };
  }, []);
  useEffect(() => {
    const scroll = scroller();
    if (newestText !== known.current && scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > bottomPinThreshold) setUnread(true);
    known.current = newestText;
  }, [newestText]);

  const action = latestAction({ isAtEnd, isHolding, hasUnread, isRunning });
  if (action === "hidden") return null;
  const jump = (): void => {
    const scroll = scroller();
    if (!scroll) return;
    const row = hasUnread ? newestReply(scroll) : undefined;
    const top = row ? row.getBoundingClientRect().top - scroll.getBoundingClientRect().top : 0;
    // One whose start is above was read from its start already: only the end is left.
    const isAhead = row !== undefined && top > 0;
    scroll.scrollTo({ top: isAhead ? scroll.scrollTop + top - LEAD : scroll.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setUnread(false);
  };
  const isBelow = action === "runningBelow";
  return (
    <button type="button" class="hud-card-latest" title={isBelow ? t("hud.liveStep.runningBelowLatest.help") : t("hud.conversation.jumpToLatest.help")} aria-label={isBelow ? t("hud.liveStep.runningBelowLatest.accessibilityLabel") : t("hud.conversation.jumpToLatest.accessibilityLabel")} onClick={jump}>
      <Icon name="arrow.down" size={11} />{isBelow ? t("hud.liveStep.runningBelowLatest") : t("hud.conversation.jumpToLatest")}
    </button>
  );
}
