import { ic, smile, wave } from './icons.js';
import { $, $$, reduced } from './dom.js';
import { CursorSpring } from './cursor-spring.ts';

const en = document.documentElement.lang.startsWith('en');
/** Picks the copy for the page language: t('한국어', 'English'). */
export const t = (ko, english) => (en ? english : ko);
/** Escapes text that is shown through innerHTML, such as copy read back from the page. */
export const esc = (text) =>
  String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const withScreen = t('화면 포함', 'Include screen');
const withoutScreen = t('화면 포함 안 함', 'Without screen');

// All answers are authored examples. No browser capture, microphone or network.
// What a visitor types is only matched against those examples; it never reaches innerHTML.
export function createCompanion(examples, context) {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <div id="buddy" aria-hidden="true" hidden><i></i></div>
    <div id="buddy-card" role="status" aria-live="polite" aria-atomic="true" hidden></div>
    <div class="trial-bar" role="group" aria-label="${t('Picky 체험', 'Try Picky')}">
      <button class="voice-demo" aria-label="${t('음성 예시 체험', 'Try a voice example')}" aria-keyshortcuts="V" title="${t('V를 누르고 있다가 떼어 보세요. 마이크는 쓰지 않아요.', 'Hold V, then let go. The microphone stays off.')}">${ic('mic')} ${t('음성 예시', 'Voice')} <kbd>V</kbd></button>
      <button class="quick-open" aria-label="${t('빠른 입력 체험', 'Try quick input')}" aria-keyshortcuts="Q" aria-expanded="false" aria-controls="quick-card">${smile} <span>${t('빠른 입력', 'Quick input')}</span> <kbd>Q</kbd></button>
      <button class="buddy-toggle" aria-pressed="true" aria-label="${t('커서 옆 Picky', 'Picky by the cursor')}" title="${t('커서 체험 끄기', 'Turn off the cursor demo')}"><i></i></button>
    </div>
    <div class="screen-edge" aria-hidden="true"></div>
    <form id="quick-card" aria-label="${t('빠른 입력 체험', 'Try quick input')}" hidden>
      <div class="prompt-line"><input aria-label="${t('Picky에게 물어보기', 'Ask Picky')}" maxlength="140" autocomplete="off" spellcheck="false" placeholder="${t('Picky에게 물어보기', 'Ask Picky')}"></div>
      <div class="quick-actions">
        <button type="button" class="include" aria-pressed="true">${withScreen}</button>
        <button type="button" aria-label="${t('빠른 입력 닫기', 'Close quick input')}" class="quick-close">esc</button>
        <button type="submit" class="submit" aria-label="${t('예시 요청 보내기', 'Try this request')}">${ic('arrow')}</button>
      </div>
      <div class="presets"></div>
      <small>${t('체험용 예시예요. 입력한 내용은 전송되지 않아요.', 'Try a sample question. What you type stays on this page.')}</small>
    </form>`,
  );
  const buddy = $('#buddy'),
    card = $('#buddy-card'),
    form = $('#quick-card'),
    field = $('input', form);
  const toggle = $('.buddy-toggle'),
    launcher = $('.quick-open'),
    include = $('.include'),
    voice = $('.voice-demo');
  let enabled = true,
    phase = 'idle',
    pos = null,
    spring = null,
    touch = false,
    frame = 0,
    deadline,
    hintTimer,
    bounceTimer;
  let active = null,
    selected = null,
    lastFocus = null,
    onFinish,
    held = null;
  let anchorY = scrollY;
  const limits = (n, max) => Math.max(9, Math.min(n, max - 9));
  const size = { width: 0, height: 0 };
  const place = (node, x, y) => (node.style.transform = `translate3d(${x}px,${y}px,0)`);
  function paint(now) {
    frame = 0;
    if (!pos || !enabled || document.hidden || $('dialog[open]')) {
      spring = null;
      buddy.hidden = true;
      return;
    }
    // Only the overlay follows the spring. Ink, hit testing and quick input use the actual pointer.
    const dx = pos.x > innerWidth - 46 ? -30 : 30;
    const dy = pos.y > innerHeight - 38 ? -20 : 20;
    const targetX = pos.x + dx;
    const targetY = pos.y + dy;
    if (touch || reduced.matches) spring = null;
    else if (!spring) spring = new CursorSpring(targetX, targetY, now);
    else if (spring.step(targetX, targetY, now)) schedule();
    const bx = spring?.x ?? targetX;
    const by = spring?.y ?? targetY;
    buddy.hidden = false;
    buddy.classList.toggle('simulated', touch);
    place(buddy, bx - dx, by - dy);
    buddy.style.setProperty('--x', `${dx}px`);
    buddy.style.setProperty('--y', `${dy}px`);
    if (card.hidden) return;
    const w = size.width,
      h = size.height;
    const left = bx + 12 + w < innerWidth - 9 ? bx + 12 : bx - w - 12;
    const top = by + 20 + h < innerHeight - 9 ? by + 20 : by - h - 20;
    place(card, limits(left, innerWidth - w), limits(top, innerHeight - h));
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  new ResizeObserver(() => {
    size.width = card.offsetWidth;
    size.height = card.offsetHeight;
    schedule();
  }).observe(card);
  function locate(e) {
    if (e?.detail !== 0 && Number.isFinite(e?.clientX)) {
      pos = { x: e.clientX, y: e.clientY };
      touch = e.pointerType === 'touch' || !matchMedia('(any-hover:hover)').matches;
    } else if (e?.currentTarget?.getBoundingClientRect) {
      const rect = e.currentTarget.getBoundingClientRect();
      pos = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      touch = true;
    } else if (!pos) {
      pos = { x: innerWidth * 0.42, y: innerHeight * 0.44 };
      touch = true;
    }
    schedule();
  }
  function setPhase(next, markup = '') {
    clearTimeout(deadline);
    clearTimeout(hintTimer);
    anchorY = scrollY;
    phase = next;
    buddy.dataset.phase = next;
    card.dataset.phase = next;
    card.hidden = !markup;
    card.innerHTML = markup;
    if (markup) {
      size.width = card.offsetWidth;
      size.height = card.offsetHeight;
    }
    schedule();
  }
  function dismiss() {
    held = null;
    active?.classList.remove('picked');
    active = null;
    onFinish?.();
    onFinish = null;
    setPhase('idle');
    if (touch) {
      pos = null;
      buddy.hidden = true;
    }
  }
  function respond(example) {
    example.onAnswer?.();
    setPhase(
      'answer',
      `<div class="floating"><header>Picky <span>${t('체험', 'Demo')}</span></header><strong>${example.result}</strong>${example.note ? `<p>${example.note}</p>` : ''}${example.detail || ''}</div>`,
    );
    deadline = setTimeout(dismiss, example.detail ? 7900 : 5600);
  }
  function ask(example, e, { typed = false, finish, hold = false } = {}) {
    if (!enabled) return;
    const initial = pos;
    dismiss();
    pos = initial;
    locate(e);
    onFinish = finish;
    if (example.target && !finish) {
      active = $(example.target);
      if (active) active.classList.add('picked');
    }
    if (reduced.matches && !hold) {
      respond(example);
      return;
    }
    if (typed) {
      process(example);
      return;
    }
    setPhase(
      'listening',
      `<div class="transcript">${wave(7)}<span>${esc(example.ask)}${hold ? `<small>${t('음성 예시 · 키를 떼면 보내요', 'Voice example · let go to send')}</small>` : ''}</span></div>`,
    );
    if (hold) held = example;
    else deadline = setTimeout(() => process(example), Math.max(900, example.ask.length * 54));
  }
  function process(example) {
    if (reduced.matches) {
      respond(example);
      return;
    }
    setPhase('processing', `<div class="floating thinking"><i></i><i></i><i></i>${t('생각 중…', 'Thinking…')}</div>`);
    deadline = setTimeout(() => respond(example), 510);
  }
  function hint(el, text, voiceTip = false) {
    el.addEventListener('pointerenter', (e) => {
      if (e.buttons || e.pointerType !== 'mouse' || !enabled || !form.hidden || phase !== 'idle') return;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => {
        if (phase !== 'idle' || !el.matches(':hover')) return;
        setPhase(
          'hint',
          `<div class="suggestion">${smile}${esc(text)}${voiceTip ? `<small>${t('V 꾹', 'Hold V')}</small>` : ''}</div>`,
        );
      }, 300);
    });
    el.addEventListener('pointerleave', () => {
      clearTimeout(hintTimer);
      if (phase === 'hint') dismiss();
    });
  }
  function cheer() {
    if (!enabled || reduced.matches) return;
    clearTimeout(bounceTimer);
    buddy.classList.add('cheer');
    bounceTimer = setTimeout(() => buddy.classList.remove('cheer'), 600);
  }
  // Reversing the pointer several times invokes the same short shake reaction as the Mac mascot.
  let extreme = 0,
    direction = 0,
    reversals = 0,
    lastTurn = 0;
  function checkShake(e) {
    if (!['idle', 'hint', 'answer'].includes(phase) || reduced.matches || e.buttons || !form.hidden) return;
    if (e.timeStamp - lastTurn > 230) {
      extreme = e.clientX;
      direction = 0;
      reversals = 0;
      lastTurn = e.timeStamp;
      return;
    }
    const dx = e.clientX - extreme;
    if (Math.sign(dx) === direction) {
      extreme = e.clientX;
      return;
    }
    if (Math.abs(dx) < 48) return;
    if (direction) reversals++;
    direction = Math.sign(dx);
    extreme = e.clientX;
    lastTurn = e.timeStamp;
    if (reversals >= 4) {
      dismiss();
      setPhase('startled', `<div class="squeak">${t('꺄악', 'Eek')}</div>`);
      deadline = setTimeout(dismiss, 1350);
      reversals = 0;
    }
  }
  addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse' || !enabled || $('dialog[open]')) return;
      touch = false;
      pos = { x: e.clientX, y: e.clientY };
      schedule();
      checkShake(e);
    },
    { passive: true },
  );
  function leave() {
    dismiss();
    pos = null;
    spring = null;
    buddy.hidden = true;
  }
  document.documentElement.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse') leave();
  });
  addEventListener('blur', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leave();
  });
  reduced.addEventListener('change', schedule);
  addEventListener(
    'scroll',
    () => {
      // A pending scroll event from before the click can be delivered after it.
      if (scrollY === anchorY) return;
      if (phase !== 'idle') dismiss();
      if (!form.hidden) closeInput(false);
    },
    { passive: true },
  );
  addEventListener('resize', () => {
    schedule();
    if (!form.hidden) positionInput();
  });
  function setEnabled(value) {
    enabled = value;
    document.body.classList.toggle('cursor-on', value);
    toggle.setAttribute('aria-pressed', value);
    toggle.title = value
      ? t('커서 체험 끄기', 'Turn off the cursor demo')
      : t('커서 체험 켜기', 'Turn on the cursor demo');
    if (!value) {
      leave();
      closeInput(false);
    }
  }
  toggle.onclick = (e) => {
    setEnabled(!enabled);
    if (enabled) {
      locate(e);
      cheer();
    }
  };
  voice.onclick = (e) => {
    if (!enabled) setEnabled(true);
    closeInput(false);
    ask(context()[0], e);
  };
  setEnabled(true);
  function positionInput() {
    const w = form.offsetWidth,
      h = form.offsetHeight;
    const x = pos?.x ?? innerWidth / 2,
      y = pos?.y ?? innerHeight / 2;
    const left = x + w + 25 < innerWidth ? x + 18 : x - w - 15;
    const top = y + h + 40 < innerHeight ? y + 27 : y - h - 23;
    place(
      form,
      limits(innerWidth < 550 ? (innerWidth - w) / 2 : left, innerWidth - w),
      limits(innerWidth < 550 ? innerHeight * 0.21 : top, innerHeight - h),
    );
  }
  function closeInput(focus = true) {
    if (form.hidden) return;
    form.hidden = true;
    field.value = '';
    launcher.setAttribute('aria-expanded', 'false');
    if (touch) {
      pos = null;
      buddy.hidden = true;
    }
    if (focus && lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  }
  function choose(ex) {
    selected = ex;
    field.value = ex.ask;
    field.focus({ preventScroll: true });
    field.select();
  }
  function openInput(e) {
    if (!form.hidden) {
      closeInput();
      return;
    }
    if (!enabled) setEnabled(true);
    dismiss();
    if (e) locate(e);
    lastFocus = document.activeElement;
    const choices = context(pos);
    $('.presets').innerHTML = choices.map((ex) => `<button type="button">${esc(ex.label)}</button>`).join('');
    $$('.presets button').forEach((b, i) => (b.onclick = () => choose(choices[i])));
    form.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    include.setAttribute('aria-pressed', true);
    include.textContent = withScreen;
    positionInput();
    choose(choices[0]);
  }
  launcher.onclick = openInput;
  $('.quick-close').onclick = () => closeInput();
  include.onclick = () => {
    const flag = include.getAttribute('aria-pressed') !== 'true';
    include.setAttribute('aria-pressed', flag);
    include.textContent = flag ? withScreen : withoutScreen;
    field.focus({ preventScroll: true });
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const q = field.value.trim();
    if (!q) {
      field.focus();
      return;
    }
    const ex =
      examples.find((ex) => ex.ask === q) ||
      examples.find((ex) => ex.pattern.test(q)) ||
      (/^(이거|여기|이것|this|here|that)[?!. ]*$/i.test(q) ? selected : null);
    const excluded = include.getAttribute('aria-pressed') === 'false';
    closeInput();
    ask(
      excluded
        ? {
            result: t('화면을 뺀 상태예요.', 'The screen isn’t included.'),
            note: t(
              '이 예시는 빠른 입력에서 ‘화면 포함’을 켜고 다시 물어보세요.',
              'Turn on ‘Include screen’ in quick input and ask again.',
            ),
          }
        : ex || {
            result: t('이 페이지에서는 예시 질문으로 체험할 수 있어요.', 'On this page, you can try the example questions.'),
            note: t('빠른 입력을 열고 아래에서 질문을 골라 보내 보세요.', 'Open quick input, pick a question below, and send it.'),
          },
      null,
      { typed: true },
    );
  };
  addEventListener(
    'pointerdown',
    (e) => {
      if (form.contains(e.target) || e.target.closest('.trial-bar')) return;
      closeInput(false);
      if (phase !== 'idle') dismiss();
    },
    true,
  );
  addEventListener('keydown', (e) => {
    if (e.isComposing || e.repeat || $('dialog[open]')) return;
    if (e.key === 'Escape') {
      if (!form.hidden) closeInput();
      else dismiss();
      return;
    }
    if (
      !enabled ||
      e.target.closest('input,textarea,[contenteditable]') ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    // Page-only keys avoid triggering Picky's global shortcuts when the Mac app is already installed.
    if ($('.drawing')) return;
    if (e.code === 'KeyQ') {
      e.preventDefault();
      openInput();
    }
    if (e.code === 'KeyV' && form.hidden) {
      e.preventDefault();
      ask(context(pos)[0], null, { hold: true });
    }
  });
  addEventListener('keyup', (e) => {
    if (e.code !== 'KeyV' || !held) return;
    const example = held;
    held = null;
    process(example);
  });
  return {
    ask,
    hint,
    cheer,
    get enabled() {
      return enabled;
    },
  };
}
