/**
 * The keys of a question that has the keyboard (`PickyQuestionBubbleView`): 1 to 9 pick an option, the number after the last one is
 * "Type your own", and Return goes on or submits. They press the bubble's own buttons, so its rules stay in one place.
 */
export function questionKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
  const bubble = event.target instanceof Element ? event.target.closest(".q-bubble[data-question-id]") : null;
  if (!bubble) return false;
  if (event.key === "Enter") {
    // From an option it goes on instead of picking it again. A focused button of the footer already does what it says.
    if (event.target instanceof Element && event.target.closest(".q-foot, .q-chips, .q-chip, .q-link")) return false;
    return press(bubble.querySelector<HTMLButtonElement>(".q-btn.is-primary"));
  }
  if (event.target instanceof HTMLInputElement) return false;
  const number = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1];
  return number !== undefined && press(bubble.querySelectorAll<HTMLButtonElement>(".q-opts .q-opt, .q-chip-btn")[Number(number) - 1]);
}

function press(button: HTMLButtonElement | null | undefined): boolean {
  if (!button || button.disabled) return false;
  button.click();
  return true;
}
