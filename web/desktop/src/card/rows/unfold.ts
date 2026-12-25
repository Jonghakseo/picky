/**
 * A message that opens or folds grows to its new height instead of jumping: 0.16 s for a request and a notice (PickyUserBubbleView,
 * PickyNotifyBubbleView), 0.15 s for an extension's message (PickyExtensionCustomMessageBubbleView).
 */
const KINDS = [
  { button: ".bubble-expand", box: ".bubble", duration: "--picky-hud-motion-bubble-expand-duration", easing: "ease-in-out" },
  { button: ".notify-expand", box: ".notify", duration: "--picky-hud-motion-bubble-expand-duration", easing: "ease-in-out" },
  { button: "button.xmsg-head", box: ".xmsg", duration: "--ds-duration-fast", easing: "ease-out" },
] as const;

/** Call with the target of a click, before the message has changed. */
export function animateUnfolding(target: Element): void {
  const kind = KINDS.find(({ button }) => target.closest(button));
  const box = kind && target.closest<HTMLElement>(kind.box);
  if (!box || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const from = box.offsetHeight;
  // The new text is there by the next frame, which has not been painted yet.
  requestAnimationFrame(() => {
    for (const running of box.getAnimations()) running.cancel();
    const to = box.offsetHeight;
    if (to === from || !box.isConnected) return;
    const duration = Number.parseFloat(getComputedStyle(box).getPropertyValue(kind.duration));
    box.animate([{ height: `${from}px`, overflow: "clip" }, { height: `${to}px`, overflow: "clip" }], { duration, easing: kind.easing });
  });
}
