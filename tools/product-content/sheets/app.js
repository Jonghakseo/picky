(() => {
  const D = window.SHEETS_DATA;
  const params = new URLSearchParams(location.search);
  const lang = params.get('lang') === 'en' ? 'en' : 'ko';
  const state = params.get('state') === 'setup' ? 'setup' : 'menu';
  const T = D.strings[lang];
  document.documentElement.lang = lang;
  document.title = `${T.title} - ${state}`;

  const P = {
    undo: 'M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z',
    redo: 'M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-4.65 0-8.58 3.03-9.96 7.22L3.9 16c1.05-3.19 4.05-5.5 7.6-5.5 1.95 0 3.73.72 5.12 1.88L13 16h9V7l-3.6 3.6z',
    print: 'M19 8H5c-1.66 0-3 1.34-3 3v6h4v4h12v-4h4v-6c0-1.66-1.34-3-3-3zm-3 11H8v-5h8v5zm3-7c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm-1-9H6v4h12V3z',
    paint: 'M18 4V3c0-.55-.45-1-1-1H5c-.55 0-1 .45-1 1v4c0 .55.45 1 1 1h12c.55 0 1-.45 1-1V6h1v4H9v11c0 .55.45 1 1 1h2c.55 0 1-.45 1-1v-9h8V4h-3z',
    search: 'M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
    star: 'M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z',
    folder: 'M20 6h-8l-2-2H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 12H4V8h16v10z',
    cloud: 'M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM19 18H6c-2.21 0-4-1.79-4-4 0-2.05 1.53-3.76 3.56-3.97l1.07-.11.5-.95C8.08 7.14 9.94 6 12 6c2.62 0 4.88 1.86 5.39 4.43l.3 1.5 1.53.11c1.56.1 2.78 1.41 2.78 2.96 0 1.65-1.35 3-3 3z',
    history: 'M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
    comment: 'M21.99 4c0-1.1-.89-2-1.99-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h14l4 4-.01-18zM18 14H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z',
    lock: 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z',
    person: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
    caret: 'M7 10l5 5 5-5z',
    right: 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
    close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
    add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
    bold: 'M15.6 10.79c.97-.67 1.65-1.77 1.65-2.79 0-2.26-1.75-4-4-4H7v14h7.04c2.09 0 3.71-1.7 3.71-3.79 0-1.52-.86-2.82-2.15-3.42zM10 6.5h3c.83 0 1.5.67 1.5 1.5s-.67 1.5-1.5 1.5h-3v-3zm3.5 9H10v-3h3.5c.83 0 1.5.67 1.5 1.5s-.67 1.5-1.5 1.5z',
    italic: 'M10 4v3h2.21l-3.42 8H6v3h8v-3h-2.21l3.42-8H18V4z',
    strike: 'M10 19h4v-3h-4v3zM5 4v3h5v3h4V7h5V4H5zM3 14h18v-2H3v2z',
    fill: 'M16.56 8.94L7.62 0 6.21 1.41l2.38 2.38-5.15 5.15a1.49 1.49 0 0 0 0 2.12l5.5 5.5c.29.29.68.44 1.06.44s.77-.15 1.06-.44l5.5-5.5c.59-.58.59-1.53 0-2.12zM5.21 10L10 5.21 14.79 10H5.21zM19 11.5s-2 2.17-2 3.5c0 1.1.9 2 2 2s2-.9 2-2c0-1.33-2-3.5-2-3.5z',
    borders: 'M3 3v18h18V3H3zm8 16H5v-6h6v6zm0-8H5V5h6v6zm8 8h-6v-6h6v6zm0-8h-6V5h6v6z',
    merge: 'M3 5v14h18V5H3zm16 12H5V7h14v10zM8 11l-2 2 2 2v-1.5h2v-1H8V11zm8 0v1.5h-2v1h2V15l2-2-2-2z',
    halign: 'M15 15H3v2h12v-2zm0-8H3v2h12V7zM3 13h18v-2H3v2zm0 8h18v-2H3v2zM3 3v2h18V3H3z',
    valign: 'M8 19h3v4h2v-4h3l-4-4-4 4zm8-14h-3V1h-2v4H8l4 4 4-4zM4 11v2h16v-2H4z',
    wrap: 'M4 19h6v-2H4v2zM20 5H4v2h16V5zm-3 6H4v2h13.25c1.1 0 2 .9 2 2s-.9 2-2 2H15v-2l-3 3 3 3v-2h2c2.21 0 4-1.79 4-4s-1.79-4-4-4z',
    link: 'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z',
    chart: 'M3 3v18h18V3H3zm6 14H7v-5h2v5zm4 0h-2V7h2v10zm4 0h-2v-7h2v7z',
    filter: 'M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z',
    sigma: 'M18 4H6v2l6.5 6L6 18v2h12v-3h-7l5-5-5-5h7z',
    menu: 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z',
    up: 'M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z',
    expand: 'M12 5.83L15.17 9l1.41-1.41L12 3 7.41 7.59 8.83 9 12 5.83zm0 12.34L8.83 15l-1.41 1.41L12 21l4.59-4.59L15.17 15 12 18.17z',
    drag: 'M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2zm-2-8c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z'
  };
  const ic = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24"><path d="${P[n]}"/></svg>`;

  // Simple line icons for the Insert menu.
  const MI = {
    cells: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M12 4v16M4 12h16"/>',
    rows: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M4 9.3h16M4 14.7h16"/>',
    cols: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M9.3 4v16M14.7 4v16"/>',
    sheet: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M12 8.5v7M8.5 12h7"/>',
    chart: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
    pivot: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M4 9h16M9 9v11"/><path class="f" d="M4 5.5A1.5 1.5 0 0 1 5.5 4H9v5H4zM9 9h11v0H9z"/><path d="M13 13.5h4.5M15.5 12l2 1.5-2 1.5"/>',
    image: '<rect x="4" y="5" width="16" height="14" rx="1.5"/><path d="M4 16l4.5-4.5 4 4 2.5-2.5L20 17"/><circle cx="15.5" cy="9" r="1.2"/>',
    drawing: '<circle cx="9" cy="9" r="4.5"/><rect x="11" y="11" width="9" height="9" rx="1"/>',
    func: '<path d="M17 5H7l5 7-5 7h10"/>',
    link: '<path d="M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1"/>',
    checkbox: '<rect x="4.5" y="4.5" width="15" height="15" rx="2.5"/><path d="M8.5 12.2l2.5 2.5 4.5-5"/>',
    dropdown: '<circle cx="12" cy="12" r="8"/><path d="M8.5 10.5l3.5 3.5 3.5-3.5"/>',
    emoji: '<circle cx="12" cy="12" r="8"/><path d="M8.5 14a4 4 0 0 0 7 0"/><circle class="f" cx="9.3" cy="10" r="1"/><circle class="f" cx="14.7" cy="10" r="1"/>',
    chip: '<rect x="3.5" y="7.5" width="17" height="9" rx="4.5"/><path d="M8 12h8"/>',
    comment: '<path d="M5 5h14v10H9l-4 4z"/>',
    note: '<path d="M5 5h14v9l-5 5H5z"/><path d="M14 19v-5h5"/>'
  };
  const miSvg = n => `<svg viewBox="0 0 24 24">${MI[n]}</svg>`;

  const rows = D.rows.map(r => {
    const [m, d, id, client, region, owner, item, qty, unit, status] = r;
    return {date: T.date(m, d, D.year), id, client: D.clients[client][lang], region: D.regions[region][lang],
      owner: D.owners[owner][lang], item: D.items[item][lang], qty, unit, sales: qty * unit,
      statusKey: status, status: D.status[status][lang]};
  });
  const fmt = n => n.toLocaleString('en-US');
  const letters = 'ABCDEFGHIJKLMNOP'.split('');

  const docIcon = `<svg class="doc-icon" viewBox="0 0 22 30"><path d="M2 0h12l8 8v20a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2z" fill="#188038"/><path d="M14 0l8 8h-6a2 2 0 0 1-2-2z" fill="#0b5a28"/><rect x="5" y="14" width="12" height="10" rx="1" fill="#fff"/><path d="M5 17.3h12M5 20.6h12M9 14v10" stroke="#188038" stroke-width="1.2" fill="none"/></svg>`;

  const tbBtn = (inner, cls = '') => `<div class="tb ${cls}">${inner}</div>`;
  const toolbar = [
    ['search', 'undo', 'redo', 'print', 'paint'].map(n => tbBtn(ic(n))).join(''),
    '|', `<div class="tb zoom"><span>${T.zoom}</span>${ic('caret', 'caret')}</div>`,
    '|', tbBtn('₩', 'txt'), tbBtn('%', 'txt'), tbBtn('.0', 'txt'), tbBtn('.00', 'txt'), tbBtn('123' + ic('caret', 'caret'), 'txt'),
    '|', `<div class="tb font"><span>Arial</span>${ic('caret', 'caret')}</div>`,
    '|', `<div class="tb size"><i>−</i><b>10</b><i>+</i></div>`,
    '|', tbBtn(ic('bold')), tbBtn(ic('italic')), tbBtn(ic('strike')), `<div class="tb color"><span>A</span></div>`, tbBtn(ic('fill')),
    '|', tbBtn(ic('borders')), tbBtn(ic('merge')),
    '|', tbBtn(ic('halign')), tbBtn(ic('valign')), tbBtn(ic('wrap')),
    '|', tbBtn(ic('link')), tbBtn(ic('comment')), tbBtn(ic('chart')), tbBtn(ic('filter')), tbBtn(ic('sigma'))
  ].map(x => x === '|' ? '<div class="sep"></div>' : x).join('');

  const menubar = T.menus.map((m, i) => `<span class="${state === 'menu' && i === 3 ? 'open' : ''}" data-menu="${i}">${m}</span>`).join('');

  // ---- grid ----
  let gridHtml, selection;
  const EMPTY_TAIL = 6;
  if (state === 'menu') {
    const widths = [90, 90, 80, 120, 140, 120, 60, 90, 110, 120, 100, 100];
    const numeric = new Set([0, 6, 7, 8]);
    const total = 46 + widths.reduce((a, b) => a + b, 0);
    const head = `<tr><th class="corner"></th>${widths.map((_, i) => `<th class="${i < 10 ? 'hl' : ''}">${letters[i]}</th>`).join('')}</tr>`;
    const hdr = `<tr class="frozen"><th class="hl">1</th>${T.headers.map((h, i) => `<td class="in hd${numeric.has(i) ? 'n' : ''}" data-cell="${letters[i]}1">${h}</td>`).join('')}<td></td><td></td></tr>`;
    const body = rows.map((r, k) => {
      const cells = [[r.date, 'n'], [r.id, ''], [r.region, ''], [r.owner, ''], [r.client, ''], [r.item, ''], [r.qty, 'n'], [fmt(r.unit), 'n'], [fmt(r.sales), 'n'],
        [`<span class="chip ${r.statusKey}">${r.status}</span>`, '']];
      return `<tr data-row="${k + 2}"><th class="hl">${k + 2}</th>${cells.map((c, i) => `<td class="in ${c[1]}" data-cell="${letters[i]}${k + 2}">${c[0]}</td>`).join('')}<td></td><td></td></tr>`;
    }).join('');
    const tail = Array.from({length: EMPTY_TAIL}, (_, k) => `<tr><th>${k + 20}</th>${widths.map(() => '<td></td>').join('')}</tr>`).join('');
    gridHtml = `<table class="grid ledger" style="width:${total}px"><colgroup><col style="width:46px">${widths.map(w => `<col style="width:${w}px">`).join('')}</colgroup><thead>${head}</thead><tbody>${hdr}${body}${tail}</tbody></table>`;
    selection = ['A1', 'J19'];
  } else {
    const widths = [160, 150, 100, 100, 100, 100, 100];
    const groups = new Map();
    rows.forEach(r => groups.set(r.client, (groups.get(r.client) || 0) + r.sales));
    const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], lang === 'ko' ? 'ko' : 'en'));
    const grand = sorted.reduce((a, [, v]) => a + v, 0);
    const total = 46 + widths.reduce((a, b) => a + b, 0);
    const head = `<tr><th class="corner"></th>${widths.map((_, i) => `<th class="${i === 0 ? 'hl' : ''}">${letters[i]}</th>`).join('')}</tr>`;
    const line = (n, a, b, cls, hl) => `<tr><th class="${hl ? 'hl' : ''}">${n}</th><td class="${cls}" data-cell="A${n}">${a}</td><td class="${cls}${cls === 'hd' ? 'n' : ' n'}" data-cell="B${n}">${b}</td>${widths.slice(2).map(() => '<td></td>').join('')}</tr>`;
    let body = line(1, T.pivotHeaders[0], T.pivotHeaders[1], 'hd', true);
    sorted.forEach(([c, v], i) => { body += line(i + 2, c, fmt(v), '', false); });
    body += line(sorted.length + 2, T.grand, fmt(grand), 'tot', false);
    for (let k = sorted.length + 3; k < sorted.length + 3 + 24; k++) body += `<tr><th>${k}</th>${widths.map(() => '<td></td>').join('')}</tr>`;
    gridHtml = `<table class="grid pivot" style="width:${total}px"><colgroup><col style="width:46px">${widths.map(w => `<col style="width:${w}px">`).join('')}</colgroup><thead>${head}</thead><tbody>${body}</tbody></table>`;
    selection = ['A1', 'A1'];
  }

  // ---- bottom tabs ----
  const sheetIcon = '<svg viewBox="0 0 24 24"><path d="M3 3v18h18V3H3zm8 16H5v-6h6v6zm0-8H5V5h6v6zm8 8h-6v-6h6v6zm0-8h-6V5h6v6z"/></svg>';
  const tabs = state === 'menu'
    ? [[T.ledger, true], [T.clientsTab, false]]
    : [[T.ledger, false], [T.pivotTab, true], [T.clientsTab, false]];
  const bottom = `<div class="bottom"><div class="bt">${ic('add')}</div><div class="bt">${ic('menu')}</div>${tabs.map(([n, a]) => `<div class="tab ${a ? 'active' : ''}" data-tab="${n}">${n}${a ? ic('caret') : ''}</div>`).join('')}${state === 'menu' ? `<div class="status" data-status>${T.status((rows.length + 1) * 10)}${ic('caret')}</div>` : ''}</div>`;

  // ---- insert menu ----
  const menu = state === 'menu'
    ? `<div class="menu" data-insert-menu>${T.insert.map(it => it === '-' ? '<div class="msep"></div>' :
      `<div class="mi ${it[0] === 'pivot' ? 'hover' : ''}" data-item="${it[0]}">${miSvg(it[0])}<span class="lab">${it[1]}</span>${it[2] === 'sub' ? ic('right', 'arrow') : it[2] ? `<span class="sc">${it[2]}</span>` : ''}</div>`).join('')}</div>`
    : '';

  // ---- pivot editor ----
  const E = T.editor;
  const sel = (label, value) => `<div class="field"><small>${label}</small><div class="sel-box"><span>${value}</span>${ic('caret')}</div></div>`;
  const panel = state === 'setup'
    ? `<div class="panel" data-editor><h2><span>${E.title}</span>${ic('close')}</h2>
      <div class="sect" data-section="rows"><div class="sect-h"><span>${E.rows}</span><span class="addbtn">${ic('add')}${E.add}</span></div>
        <div class="card" data-card="rows"><div class="card-h">${ic('drag')}<span class="nm">${E.client}</span>${ic('up')}${ic('close')}</div>
          ${sel(E.order, E.asc)}${sel(E.sortBy, E.client)}
          <div class="check"><span class="cb">${ic('check')}</span><span>${E.totals}</span></div></div></div>
      <div class="sect" data-section="columns"><div class="sect-h"><span>${E.columns}</span><span class="addbtn">${ic('add')}${E.add}</span></div></div>
      <div class="sect" data-section="values"><div class="sect-h"><span>${E.values}</span><span class="addbtn">${ic('add')}${E.add}</span></div>
        <div class="card" data-card="values"><div class="card-h">${ic('drag')}<span class="nm">${E.sales}</span>${ic('up')}${ic('close')}</div>
          ${sel(E.summarize, '<b data-sum style="font-weight:500">SUM</b>')}${sel(E.showAs, E.def)}</div></div>
      <div class="sect" data-section="filters"><div class="sect-h"><span>${E.filters}</span><span class="addbtn">${ic('add')}${E.add}</span></div></div></div>`
    : '';

  const addons = `<div class="addons"><div class="a" style="background:#1a73e8;border-radius:5px"></div><div class="a" style="background:#fbbc04;border-radius:4px 10px 4px 4px"></div><div class="a" style="background:#4285f4;border-radius:50%"></div><div class="rule"></div><div class="plus">${ic('add')}</div><div class="fold">${ic('right')}</div></div>`;

  const mainRight = state === 'setup' ? 40 + 300 + 1 : 40;
  const nameText = selection[0] === selection[1] ? selection[0] : `${selection[0]}:${selection[1]}`;
  const activeText = state === 'menu' ? T.headers[0] : T.pivotHeaders[0];

  document.body.innerHTML = `<div class="app">
    <div class="top">${docIcon}<div class="title-row"><span class="title" data-title>${T.title}</span><div class="ib">${ic('star')}</div><div class="ib">${ic('folder')}</div><div class="ib">${ic('cloud')}</div></div><div class="menubar">${menubar}</div>
      <div class="top-right"><div class="round">${ic('history')}</div><div class="round">${ic('comment')}</div><div class="share">${ic('lock')}<span>${T.share}</span></div><div class="avatar">${ic('person')}</div></div></div>
    <div class="toolbar">${toolbar}</div>
    <div class="main" style="right:${mainRight}px"><div class="formula"><div class="namebox" data-namebox><span>${nameText}</span>${ic('caret')}</div><div class="fx">fx</div><div class="fx-text">${activeText}</div></div>
      <div class="gridwrap" id="gw">${gridHtml}</div>${bottom}</div>
    ${panel}${addons}${menu}</div>`;

  // selection outline from real cell geometry
  const gw = document.getElementById('gw');
  const a = gw.querySelector(`[data-cell="${selection[0]}"]`), b = gw.querySelector(`[data-cell="${selection[1]}"]`);
  const gr = gw.getBoundingClientRect(), ar = a.getBoundingClientRect(), br = b.getBoundingClientRect();
  const box = document.createElement('div');
  box.className = 'selbox'; box.dataset.selection = '';
  Object.assign(box.style, {left: ar.left - gr.left - 1 + 'px', top: ar.top - gr.top - 1 + 'px', width: br.right - ar.left + 2 + 'px', height: br.bottom - ar.top + 2 + 'px'});
  box.innerHTML = '<i></i>';
  gw.appendChild(box);
  if (state === 'menu') a.classList.remove('in'), a.style.background = '#fff';
  document.fonts.ready.then(() => { document.documentElement.dataset.ready = '1'; });
})();
