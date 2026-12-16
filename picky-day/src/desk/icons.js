const paths = {
  play: '<path fill="currentColor" stroke="none" d="M6 4.5Q6 2 8.5 3.5L21 11Q22.5 12 21 13L8.5 20.5Q6 22 6 19.5Z"/>',
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  up: '<path d="M6 18 18 6M6 6h12v12"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  menu: '<path d="M3 8h18M3 16h18"/>',
  plus: '<path d="M4 12h16M12 4v16"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  again: '<path d="M4 4v6h6M4 10a8.5 8.5 0 1 1 .5 6"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6"/>',
  pin: '<path d="M20 10q0 5-8 12-8-7-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  file: '<path d="M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4"/>',
  bars: '<path d="M5 20v-5m7 5V4m7 16V9" stroke-width="3.5"/>',
  wave: '<path d="M3 10v4m4-9v14m5-17v20m5-16v12m4-8v4" stroke-width="2.4"/>',
  branch:
    '<circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><path d="M6 8v8m12-8q0 6-6 6t-6 3"/>',
  plane:
    '<path fill="currentColor" stroke="none" d="m2 15 8-6 1-7q1-2 2 0l1 7 8 6v2l-8-3-.6 5 3 2v1.5L12 21 7.6 22.5V21l3-2-.6-5-8 3Z"/>',
  apple:
    '<path fill="currentColor" stroke="none" d="M16.94.6c.12 1.47-.43 2.86-1.35 3.93-.96 1.09-2.4 1.91-3.81 1.8-.18-1.37.51-2.88 1.39-3.86.98-1.14 2.57-1.8 3.77-1.87Zm3.91 7.66c-3.58 2.1-3.69 7.21.53 9.01-.71 1.91-2.65 6.09-5.12 6.09-1.47 0-2.11-.9-4.02-.9-1.86 0-2.88.91-4.12.91C5.5 23.37 2 17.4 2 12.95 2 6.52 7.12 5.18 9.14 6c1.2.37 2.1.93 3.02.93.85 0 2.52-1.08 4.28-1.08 1.43 0 3.17.65 4.41 2.41Z"/>',
};
export const ic = (name) =>
  `<svg class="ic i-${name}" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
export const smile =
  '<svg class="smile" aria-hidden="true" viewBox="1470 80 425 350" fill="currentColor"><path d="M1873.96 187.45c-12.19-18.42-37.01-23.48-55.43-11.29l-200.27 132.5-68.13-91.38c-13.2-17.71-38.26-21.36-55.98-8.16s-21.37 38.27-8.16 55.98l113.33 152.02 263.34-174.23c18.42-12.19 23.48-37.01 11.29-55.43Z"/><ellipse cx="1603.03" cy="154.08" rx="40" ry="50"/><ellipse cx="1711.47" cy="154.08" rx="40" ry="50"/></svg>';
export const wave = (n = 13) =>
  `<span class="eq" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i style="--delay:-${(i * 0.23) % 1}s;--h:${15 + 76 * Math.abs(Math.cos(i * 0.65) * Math.sin(i * 3.8 + 1))}%"></i>`).join('')}</span>`;
