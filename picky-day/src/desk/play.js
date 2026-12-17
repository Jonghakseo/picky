import { draft } from './content.ts';
import { $, $$, reduced } from './dom.js';
import { createCompanion, esc, t } from './companion.js';

// Wires the page's demo objects to the cursor companion. The page (HomeDesk) owns the markup,
// the desk items and the mail panel; every answer here is an authored example in the page language.
export function startPlayground({ items, demo, prompts, showMailExample }) {
  // Quick input matches typed words in either language; specific requests come first (see buddy).
  const names = [
    /사진|후지|어디서 찍|photo|picture|fuji|where.*(taken|shot)/i,
    /메모|미리 알림|환전|여행 전|memo|note|reminder|currency|esim|pack/i,
    /항공|비행|탑승|캘린더|flight|plane|boarding|ticket|calendar/i,
    /폴더|파일|도시별|folder|file|by city|sort/i,
  ];
  const objects = $$('[data-object]');
  // English labels sit mid-sentence ("the photo"); Korean labels stay as written.
  const named = (label) => t(label, label.toLowerCase());
  function keep(i) {
    objects[i].classList.add('done');
    const untouched = objects.findIndex((b) => !b.classList.contains('done'));
    const next = untouched < 0 ? '' : named(items[untouched].label);
    const mailTip = t('아래 메일도 열어 보세요', 'Now try the email below');
    $('.desktop-tip').textContent =
      untouched < 0
        ? reduced.matches
          ? mailTip
          : t('이제 커서를 좌우로 흔들어 보세요', 'Now shake the cursor left and right')
        : t(`${next} 위에서 V를 꾹 눌렀다 떼어 보세요`, `Hold V over the ${next}, then let go`);
    $('.touch-tip').textContent = untouched < 0 ? mailTip : t(`이번엔 ${next}도 눌러 보세요`, `Now tap the ${next}`);
  }
  const desk = items.map((item, i) => ({
    ...item,
    target: `[data-object="${i}"]`,
    pattern: names[i],
    onAnswer: () => keep(i),
  }));
  const mail = [
    {
      label: t('내 할 일', 'My to-dos'),
      ask: t('이 메일에서 내가 할 일만 알려줘.', 'What do I need to do from this email?'),
      result: t(
        '목요일 오후 3시까지 김민지 팀장님께 실적표를 보내세요.',
        'Send the sales report to Minji Kim by Thursday at 3 PM.',
      ),
      pattern: /메일|마감|실적표|내가 할 일|e-?mail|deadline|sales report|to-?dos?|need to do/i,
    },
    {
      label: t('바뀐 일정', 'What changed'),
      ask: t('회의랑 마감이 언제로 바뀌었어?', 'When are the meeting and the deadline now?'),
      result: t('금요일 오전 10시에 회의가 있어요.', 'The meeting is now Friday at 10 AM.'),
      note: t('실적표는 목요일 오후 3시까지 보내면 돼요.', 'The sales report is due Thursday at 3 PM.'),
      pattern: /일정|회의|언제로|schedule|meeting|moved|changed/i,
    },
    {
      label: t('답장 초안', 'Draft a reply'),
      ask: t('이 메일에 답장 초안 써줘.', 'Draft a reply to this email.'),
      result: t(draft.ko, draft.en),
      pattern: /답장|회신|reply|respond|draft/i,
    },
  ].map((example, i) => ({ ...example, onAnswer: () => showMailExample(i) }));
  const how = {
    label: t('사용법', 'How to'),
    ask: t('Picky는 어떻게 불러?', 'How do I call Picky?'),
    result: t(
      'Mac에서는 Control을 두 번 누르면 커서 옆에 입력창이 열려요.',
      'On your Mac, press Control twice and a prompt opens by your cursor.',
    ),
    note: t(
      '여기서는 Q로 빠른 입력을, V를 꾹 눌러 음성 예시를 체험해 보세요.',
      'Here, press Q for quick input, or hold V to try a voice example.',
    ),
    pattern: /피키|picky|사용법|어떻게 불러|how (do|can) i|shortcut/i,
  };
  const phone = {
    label: t('견적', 'Quotes'),
    ask: t('수정 2회 기준으로 다시 비교해줘.', 'Compare them again with two revisions.'),
    result: t('두 번 수정하면 B가 5만 원 더 저렴해요.', 'With two revisions, B costs ₩50,000 less.'),
    note: t(
      '서울 출장비까지 합쳐서 A는 38만 원, B는 33만 원이에요.',
      'Including travel in Seoul, A comes to ₩380,000 and B to ₩330,000.',
    ),
    pattern: /수정|견적|가격|revision|quote|price|cheaper/i,
  };
  // Story and FAQ copy is read back from the page, so it is escaped before it reaches the card.
  const text = (el) => esc(el?.textContent.trim() ?? '');
  const storyRows = $$('.stories-index button');
  const stories = storyRows.map((row, i) => ({
    label: $('small', row).textContent.trim(),
    ask: $('h3', row).textContent.trim(),
    result: text($('p', row)),
    note: t('이 사례를 누르면 실제 영상을 볼 수 있어요.', 'Select this example to watch the video.'),
    pattern: [
      /재직증명|서류 발급|certificate|paperwork/i,
      /견적 비교|compar\w* (the )?quotes|quote comparison/i,
      /회의록|회의 기록|meeting notes|minutes/i,
      /코드 리뷰|PR 리뷰|code review|pull request|\bPR\b/i,
    ][i],
  }));
  const questions = $$('.questions details');
  const faqs = questions.map((el, i) => ({
    label: [
      t('가격', 'Price'),
      t('개인정보', 'Privacy'),
      t('지원 기기', 'Requirements'),
      t('AI 계정', 'AI account'),
      t('작업 중지', 'Stopping a task'),
      t('폰 연결', 'Phone access'),
    ][i],
    ask: $('summary', el).textContent.trim(),
    result: text($('p', el).firstChild),
    pattern: [
      // Asked before the quote example, so only words about Picky's own price.
      /무료|공짜|유료|요금|free|paid|pricing|(picky|피키).*(가격|비용|얼마|price|cost|how much)|(가격|비용|price|cost).*(picky|피키)/i,
      /개인정보|수집|전송|대화 기록|privacy|collect|telemetry|my data|history/i,
      /사양|맥북|지원 기기|which mac|requirement|macbook|macos|apple silicon/i,
      /계정|구독|account|subscription|chatgpt|claude/i,
      /중지|멈추|stop|pause|cancel/i,
      /모바일|휴대폰|폰 연결|phone|mobile|iphone/i,
    ][i],
  }));
  const first = (items, item) => (item ? [item, ...items.filter((x) => x !== item)] : items);
  function context(pos) {
    const el = pos && document.elementFromPoint(pos.x, pos.y);
    const section =
      el?.closest('section') || document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('section');
    if (section?.id === 'mail') return first(mail, mail[prompts.indexOf(el?.closest('button'))]);
    if (section?.classList.contains('away')) return [phone, faqs[5], how];
    if (section?.id === 'try') {
      if (el?.closest('.this')) return [how, ...desk.slice(0, 3)];
      return first(desk, desk[objects.indexOf(el?.closest('[data-object]'))]);
    }
    if (section?.id === 'stories') return first(stories, stories[storyRows.indexOf(el?.closest('button'))]);
    if (section?.id === 'faq') return first(faqs, faqs[questions.indexOf(el?.closest('details'))]);
    return [how, phone, faqs[0], faqs[1]];
  }
  // Match specific requests (such as sorting photos) before generic ones (a photo).
  const buddy = createCompanion(
    [...stories, desk[3], desk[1], desk[2], desk[0], mail[2], mail[1], mail[0], faqs[0], phone, ...faqs.slice(1), how],
    context,
  );
  objects.forEach((object, i) => {
    object.onclick = (e) => (buddy.enabled ? buddy.ask(desk[i], e) : demo(i));
    buddy.hint(object, desk[i].ask, true);
  });
  const keyword = $('.this');
  keyword.onclick = (e) => {
    if (buddy.enabled) buddy.ask(how, e);
    else demo(0);
  };
  buddy.hint(keyword, how.ask);
  prompts.forEach((button, i) => {
    button.onclick = (e) => {
      showMailExample(i);
      if (!buddy.enabled) return;
      // The inline answer may be below the fold on a phone.
      const reply =
        innerWidth <= 800
          ? mail[i]
          : {
              ...mail[i],
              result: [
                t('실적표 마감일을 찾았어요.', 'Found the sales report deadline.'),
                t('두 날짜가 바뀌었어요.', 'Two dates changed.'),
                t('초안을 썼어요. 아직 보내지 않았어요.', 'Drafted a reply. Nothing is sent yet.'),
              ][i],
              note: '',
            };
      buddy.ask({ ...reply, onAnswer: null }, e);
    };
    buddy.hint(button, mail[i].ask, true);
  });
  const thread = $('.thread');
  buddy.hint(thread, t('이 메일, 내가 할 일만 알려줘.', 'This email: just my to-dos?'), true);
  thread.onclick = (e) => {
    if (!window.getSelection()?.toString()) buddy.ask(mail[0], e);
  };
  storyRows.forEach((b, i) => buddy.hint(b, `${stories[i].label} · ${t('50초 영상 보기', 'Watch the 50s film')}`));
  const request = $('.scribble');
  request.onclick = (e) => {
    if (!buddy.enabled) {
      $('.quick-open').click();
      return;
    }
    buddy.ask(phone, e);
    if (!reduced.matches)
      $('.pack .mobile').animate([{ translate: '0' }, { translate: '0 -11px' }, { translate: '0' }], {
        duration: 510,
        easing: 'ease-out',
      });
  };
  buddy.hint(request, t('조건을 추가해 보세요.', 'Add one more condition.'));
  $$('.brand').forEach((b) => b.addEventListener('pointerenter', buddy.cheer));
  $$('.questions summary').forEach((b) => buddy.hint(b, t('커서 옆에서 답 보기', 'See the answer by the cursor'), true));
  const highFive = $('.high-five');
  const fiveAsk = t('하이파이브?', 'High five?');
  buddy.hint(highFive, fiveAsk);
  highFive.onclick = (e) => {
    buddy.cheer();
    buddy.ask({ ask: fiveAsk, result: t('짝. 이제 Mac에서 만나요.', 'Up top. See you on your Mac.') }, e);
    if (reduced.matches) return;
    for (let n = 0; n < 15; n++) {
      const bit = document.createElement('i');
      highFive.append(bit);
      const a = (n * Math.PI * 2) / 15,
        radius = 52 + Math.random() * 90;
      bit.style.background = ['#ffdb51', '#ff7856', '#fff', '#8ef5ce'][n % 4];
      const animation = bit.animate(
        [
          { opacity: 1, transform: 'scale(.4)' },
          { opacity: 1, offset: 0.55 },
          {
            opacity: 0,
            transform: `translate(${Math.cos(a) * radius}px,${Math.sin(a) * radius}px) rotate(${n * 133}deg)`,
          },
        ],
        { duration: 740, easing: 'cubic-bezier(.12,.64,.32,1)' },
      );
      animation.onfinish = () => bit.remove();
    }
  };
  connectInk(buddy, objects, desk, how);
}

// The web demo arms ink only on the paper desk. Vertical touch scrolling remains native.
function connectInk(buddy, objects, scenes, how) {
  const board = $('.board'),
    path = $('.ink-layer path');
  let stroke = null,
    skipClick = false;
  function clear() {
    stroke = null;
    path.removeAttribute('d');
    board.classList.remove('drawing');
  }
  board.addEventListener('pointerdown', (e) => {
    skipClick = false;
    if (
      !buddy.enabled ||
      e.pointerType !== 'mouse' ||
      e.button !== 0 ||
      e.target.closest('.actions') ||
      e.shiftKey ||
      e.metaKey ||
      e.ctrlKey
    )
      return;
    const box = board.getBoundingClientRect();
    stroke = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      box,
      left: e.clientX,
      top: e.clientY,
      right: e.clientX,
      bottom: e.clientY,
      d: `M${e.clientX - box.left} ${e.clientY - box.top}`,
      drawing: false,
    };
  });
  board.addEventListener('dragstart', (e) => {
    if (stroke) e.preventDefault();
  });
  board.addEventListener('pointermove', (e) => {
    const s = stroke;
    if (!s || s.id !== e.pointerId) return;
    if (!e.buttons) {
      clear();
      return;
    }
    if (!s.drawing) {
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) < 7) return;
      s.drawing = true;
      board.setPointerCapture(s.id);
      board.classList.add('drawing');
    }
    const points = e.getCoalescedEvents?.();
    for (const p of points?.length ? points : [e]) {
      s.left = Math.min(p.clientX, s.left);
      s.top = Math.min(p.clientY, s.top);
      s.right = Math.max(p.clientX, s.right);
      s.bottom = Math.max(p.clientY, s.bottom);
      s.d += ` L${Math.round(p.clientX - s.box.left)} ${Math.round(p.clientY - s.box.top)}`;
    }
    path.setAttribute('d', s.d);
  });
  board.addEventListener('pointerup', (e) => {
    const s = stroke;
    stroke = null;
    board.classList.remove('drawing');
    if (!s?.drawing) return;
    skipClick = true;
    const x = (s.left + s.right) / 2,
      y = (s.top + s.bottom) / 2;
    const all = [...objects, $('.this')];
    const i = all.findIndex((el) => {
      const b = el.getBoundingClientRect();
      return x >= b.left - 18 && x <= b.right + 18 && y >= b.top - 18 && y <= b.bottom + 18;
    });
    const example =
      scenes[i] ||
      (i === objects.length
        ? how
        : {
            ask: t('이거?', 'This?'),
            result: t('사진이나 메모를 동그라미로 감싸 보세요.', 'Try circling the photo or the memo.'),
            note: t('항공권과 파란 폴더도 눌러볼 수 있어요.', 'You can also click the boarding pass and the blue folder.'),
          });
    buddy.ask(example, { clientX: e.clientX, clientY: e.clientY, pointerType: 'mouse' }, { finish: clear });
  });
  board.addEventListener(
    'click',
    (e) => {
      if (e.detail && skipClick) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  board.addEventListener('pointercancel', clear);
  board.addEventListener('pointerleave', () => {
    if (stroke && !stroke.drawing) clear();
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && stroke) {
      clear();
      skipClick = true;
    }
  });
  addEventListener('blur', clear);
}
