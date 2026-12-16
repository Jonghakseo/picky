export const reduced = matchMedia('(prefers-reduced-motion: reduce)');
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export function pressed(buttons, current) {
  buttons.forEach((button, i) => button.setAttribute('aria-pressed', i === current));
}
