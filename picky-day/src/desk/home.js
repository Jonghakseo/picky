// The home page's own behavior on top of HomeDesk.astro's markup: the top bar,
// sections rising into view, the desk demo dialog, the mail examples, and the
// cursor playground (play.js). Films (`data-film`) are played by landing-film.ts.
import { deskCopy, doodles } from './content.ts';
import { $, $$, pressed, reduced } from './dom.js';
import { ic, smile, wave } from './icons.js';
import { startPlayground } from './play.js';

const t = deskCopy(document.documentElement.lang === 'ko' ? 'ko' : 'en');
const { items } = t;

function topBar() {
  const head = $('.topbar'),
    menu = $('.menu');
  const toggle = (open) => {
    head.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', open);
    menu.innerHTML = ic(open ? 'close' : 'menu');
  };
  const elevate = () => head.classList.toggle('lift', scrollY > 12);
  elevate();
  addEventListener('scroll', elevate, { passive: true });
  addEventListener('click', (e) => {
    if (e.target.closest('.menu')) toggle(!head.classList.contains('open'));
    else if (head.classList.contains('open')) toggle(false);
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && head.classList.contains('open')) {
      toggle(false);
      menu.focus();
    }
  });
}

function rise() {
  if (reduced.matches) return;
  const view = new IntersectionObserver(
    (entries) =>
      entries.forEach(({ target, isIntersecting }) => {
        if (!isIntersecting) return;
        target.classList.add('arrived');
        view.unobserve(target);
      }),
    { rootMargin: '0px 0px 25px 0px' },
  );
  $$('[data-rise]').forEach((el) => view.observe(el));
}

function modal(label, content, style) {
  const dialog = document.createElement('dialog');
  dialog.className = `viewer ${style}`;
  dialog.setAttribute('aria-label', label);
  dialog.innerHTML = `<div class="inside">${content}<button type="button" class="x" aria-label="${t.demo.close}" autofocus>${ic('close')}</button></div>`;
  document.body.append(dialog);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog || e.target.closest('.x')) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
  return dialog;
}

// The desk demo without the cursor playground (touch, or the cursor turned off).
function demo(start) {
  const { circle, tag } = doodles;
  const viewer = modal(t.demo.label, '<div class="live"></div>', 'desk-modal');
  const live = $('.live', viewer);
  let timer;
  function render(index) {
    clearTimeout(timer);
    const item = items[index];
    live.innerHTML = `<div class="art-side"><div class="object ${item.name}"><div class="piece">${item.art}</div>${circle}${tag}</div></div>
    <div class="ask-side"><div class="example">${smile} ${t.demo.example} <b>0${index + 1} / 04</b></div>
      <div class="spoken">${wave(6)} ${item.ask}</div>
      <div class="reply" aria-live="polite">${wave(15)}</div>
      <div class="pager">${items.map((v, i) => `<button type="button" data-select="${i}">${v.label}</button>`).join('')}<button type="button" aria-label="${t.demo.again}" data-select="${index}">${ic('again')}</button></div></div>`;
    const choices = $$('.pager button', live);
    pressed(choices.slice(0, items.length), index);
    choices.forEach(
      (b) =>
        (b.onclick = () => {
          render(+b.dataset.select);
          $$('.pager button', live)[+b.dataset.select].focus();
        }),
    );
    timer = setTimeout(
      () => {
        $('.reply', live).innerHTML =
          `<div class="result"><strong>${item.result}</strong>${item.note ? `<p>${item.note}</p>` : ''}${item.detail}</div>`;
      },
      reduced.matches ? 0 : 830,
    );
  }
  viewer.addEventListener('close', () => clearTimeout(timer));
  render(start);
}

const prompts = $$('.prompts button');
function showMailExample(index) {
  const { key, label, answer } = t.mail.examples[index];
  pressed(prompts, index);
  $('.thread').dataset.focus = key;
  $('#mail-result').innerHTML = `<div class="mail-answer"><b>${smile}${label}</b>${answer}</div>`;
}

// The desk leans a little toward the pointer.
function parallax() {
  const board = $('.board');
  if (!matchMedia('(hover:hover)').matches || reduced.matches) return;
  board.addEventListener('pointermove', (e) => {
    if (e.buttons || !board.closest('.cursor-on')) return;
    const rect = board.getBoundingClientRect();
    board.style.setProperty('--dx', (e.clientX - rect.x) / rect.width - 0.5);
    board.style.setProperty('--dy', (e.clientY - rect.y) / rect.height - 0.5);
  });
  board.addEventListener('pointerleave', () => {
    board.style.setProperty('--dx', 0);
    board.style.setProperty('--dy', 0);
  });
}

topBar();
rise();
showMailExample(0);
startPlayground({ items, demo, prompts, showMailExample });
parallax();
