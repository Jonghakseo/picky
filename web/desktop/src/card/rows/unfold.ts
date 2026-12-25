/**
 * A message that opens or folds grows to its new height instead of jumping: 0.16 s for a request and a notice (PickyUserBubbleView,
 * PickyNotifyBubbleView), 0.15 s for an extension's message (PickyExtensionCustomMessageBubbleView).
 */
const KINDS = [
  { button: ".bubble-expand", box: ".bubble", duration: "--picky-hud-motion-bubble-expand-duration", easing: "ease-in-out" },
  { button: ".notify-expand", box: ".notify", duration: "--picky-hud-motion-bubble-expand-duration", easing: "ease-in-out" },
  { button: "button.xmsg-head", box: ".xmsg", duration: "--ds-duration-fast", easing: "ease-out" },
] as const;

/** A question folds in the same way, 0.18 s (`PickyQuestionBubbleView`); it also folds by itself once it is answered. */
const QUESTION = { duration: 180, easing: "ease-in-out" } as const;

/** Call with the target of a click, before the message has changed. */
export function animateUnfolding(target: Element): void {
  const question = target.closest(".q-collapse") && target.closest<HTMLElement>(".q-bubble");
  // The new text is there by the next frame, which has not been painted yet.
  if (question) { const from = question.offsetHeight; requestAnimationFrame(() => resize(question, from, QUESTION)); }
  const kind = KINDS.find(({ button }) => target.closest(button));
  const box = kind && target.closest<HTMLElement>(kind.box);
  if (!box) return;
  const from = box.offsetHeight;
  requestAnimationFrame(() => resize(box, from, { duration: Number.parseFloat(getComputedStyle(box).getPropertyValue(kind.duration)), easing: kind.easing }));
}

/** Call while the page is drawn anew without the question that waited: it is still there as it was, and closes from that height. */
export function animateClosing(card: Element, requestId: string): void {
  const open = card.querySelector<HTMLElement>(`.q-bubble[data-question-id="${CSS.escape(requestId)}"]`);
  const message = open?.closest("[data-message-id]");
  if (!open || !message) return;
  const from = open.offsetHeight;
  requestAnimationFrame(() => {
    const closed = message.querySelector<HTMLElement>(".q-bubble.is-closed");
    if (closed) resize(closed, from, QUESTION);
  });
}

function resize(box: HTMLElement, from: number, timing: { duration: number; easing: string }): void {
  for (const running of box.getAnimations()) running.cancel();
  const to = box.offsetHeight;
  if (to === from || !box.isConnected || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  box.animate([{ height: `${from}px`, overflow: "clip" }, { height: `${to}px`, overflow: "clip" }], timing);
}
