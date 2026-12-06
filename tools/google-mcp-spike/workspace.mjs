// Remaining checks before the Workspace MCP migration (docs/google-workspace-mcp-migration.md 6.2). Bundled client, shipped scopes.
// Prints this check's own fixtures and counts only; other people's content is never printed.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const load = n => import(pathToFileURL(`${process.cwd()}/agentd/dist/features/connectors/${n}.js`));
const { GoogleOAuthBroker } = await load('google-oauth');
const { BUNDLED_GOOGLE_OAUTH_CLIENT: client } = await load('google-client-config');
const { scopesBeyondServices } = await load('google-services');
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const want = k => ONLY.length === 0 || ONLY.includes(k);
const OTHER = process.env.SPIKE_OTHER_ACCOUNT ?? '';
const stamp = new Date().toISOString().slice(11, 19).replaceAll(':', '');
const secrets = [];
const scrub = s => secrets.reduce((a, x) => a.replaceAll(x, '[redacted]'), String(s)).replace(/Bearer \S+/gi, '[redacted]');
const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'Picky', version: '0.23.14' }, 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } };
const parse = raw => { const m = raw.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => { try { return JSON.parse(l.slice(5)); } catch { return undefined; } }).filter(Boolean); if (m.length) return m; try { return [JSON.parse(raw)]; } catch { return []; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  const t = await new GoogleOAuthBroker({ signInTimeoutMs: 300000 }).signIn({ client, services: ['calendar', 'docs', 'drive'], onAuthUrl: u => { writeFileSync(process.env.SPIKE_AUTH_URL_FILE ?? '/tmp/picky-probe-authurl', u, { mode: 0o600 }); } });
  secrets.push(t.accessToken, t.refreshToken);
  if (scopesBeyondServices(t.scope, ['calendar', 'docs', 'drive']).length) throw Error('unexpected scope');
  const auth = { Authorization: `Bearer ${t.accessToken}`, 'Content-Type': 'application/json' };
  const rest = async (method, url, body, headers) => {
    const r = await fetch(url, { method, headers: { ...auth, ...headers }, redirect: 'error', ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
    const text = await r.text(); let json; try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    return { status: r.status, json };
  };
  const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  /** answer: undefined (leave an approval unanswered) | an enum value | 'cancel' | 'decline' | (args, state) => extra params for the retry. */
  const mcp = async (host, name, args, { declare = true, answer, path = 'mcp/v1', lang } = {}) => {
    const send = async (a, extra) => {
      const r = await fetch(`https://${host}.googleapis.com/${path}`, { method: 'POST', redirect: 'error', headers: { ...auth, Accept: 'application/json, text/event-stream', ...(lang ? { 'Accept-Language': lang } : {}), ...(declare ? { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: structuredClone(a), ...extra, ...(declare ? { _meta: META } : {}) } }) });
      const raw = await r.text(); return { status: r.status, f: parse(raw).find(m => m.result || m.error) ?? {}, raw };
    };
    let res = await send(args, {}); let asked = 0; let choices;
    if (res.f.result?.resultType === 'input_required') {
      asked = 1; const [key, req] = Object.entries(res.f.result.inputRequests)[0]; const [fieldKey, field] = Object.entries(req.params.requestedSchema.properties)[0];
      choices = field.enum; const state = res.f.result.requestState;
      if (typeof answer === 'function') { const o = answer(args, state, key, fieldKey); res = await send(o.args ?? args, o.extra); }
      else if (answer === 'cancel' || answer === 'decline') res = await send(args, { requestState: state, inputResponses: { [key]: { action: answer } } });
      else if (answer) res = await send(args, { requestState: state, inputResponses: { [key]: { action: 'accept', content: { [fieldKey]: answer } } } });
    }
    const f = res.f; const pending = f.result?.resultType === 'input_required';
    const failed = res.status >= 400 || !!f.error || !!f.result?.isError;
    const text = (f.result?.content ?? []).map(c => c.text ?? '').join('\n');
    let data; try { data = f.result?.structuredContent ?? JSON.parse(text); } catch { data = undefined; }
    return { status: res.status, failed, pending, asked, choices, data, text, f, ok: !failed && !pending };
  };
  const line = (label, r) => { console.log(`${label}: HTTP ${r.status} ${r.failed ? 'FAILED' : r.pending ? 'APPROVAL PENDING' : 'ok'}${r.asked ? ` | asked, choices=${JSON.stringify(r.choices)}` : ' | not asked'}`); if (r.failed) console.log('   error:', scrub(r.f.error ? JSON.stringify(r.f.error) : r.text).slice(0, 420)); return r; };
  const evId = r => r.data?.id ?? r.data?.event?.id;
  const cleanupEvents = []; const cleanupFiles = [];

  if (want('invite')) {
    console.log('\n== 1. An event another account organized (invited this account)');
    const q = new URL(CAL); q.search = new URLSearchParams({ timeMin: '2026-12-22T00:00:00+09:00', timeMax: '2026-12-23T00:00:00+09:00', singleEvents: 'true', fields: 'items(id,summary,organizer,creator,status)' });
    const invited = ((await rest('GET', q)).json.items ?? []).filter(e => e.summary === 'Picky MCP invite check');
    console.log('   REST sees the invited event:', invited.length, '| organizer is me:', invited[0]?.organizer?.self === true);
    const id = invited[0]?.id; if (id) secrets.push(id);
    const range = { startTime: '2026-12-22T00:00:00', endTime: '2026-12-23T00:00:00', timeZone: 'Asia/Seoul', pageSize: 50 };
    const has = r => (r.data?.events ?? []).some(e => e.id === id);
    for (const [label, opts] of [['undeclared /mcp/v1', { declare: false }], ['undeclared /mcp/v1self', { declare: false, path: 'mcp/v1self' }], ['declared, unanswered', {}], ['declared, ALLOW_ONCE', { answer: 'ALLOW_ONCE' }]]) {
      const r = line(`list_events ${label}`, await mcp('calendarmcp', 'list_events', range, opts));
      console.log(`   events ${(r.data?.events ?? []).length} | invited event present: ${has(r)} | result keys: ${JSON.stringify(Object.keys(r.data ?? {}))}`);
      if (has(r) && label.startsWith('undeclared /mcp/v1 ') === false && label === 'undeclared /mcp/v1') { const e = r.data.events.find(x => x.id === id); console.log('   invited event keys:', JSON.stringify(Object.keys(e)), '| organizer.self:', e.organizer?.self, '| attendees:', (e.attendees ?? []).length); }
    }
    if (id) for (const [label, opts] of [['undeclared', { declare: false }], ['declared, ALLOW_ONCE', { answer: 'ALLOW_ONCE' }]]) { const r = line(`get_event(invited) ${label}`, await mcp('calendarmcp', 'get_event', { eventId: id }, opts)); console.log('   came back:', r.ok && evId(r) === id); }
    const s = line('search_events("Picky MCP invite") undeclared', await mcp('calendarmcp', 'search_events', { query: 'Picky MCP invite' }, { declare: false }));
    console.log('   found:', (s.data?.events ?? []).some(e => e.id === id), '| keys:', JSON.stringify(Object.keys(s.data ?? {})));
  }

  if (ONLY.includes('invite2')) {
    console.log('\n== 1b. Listing a range that holds an invited event');
    const q = new URL(CAL); q.search = new URLSearchParams({ timeMin: '2026-12-22T00:00:00+09:00', timeMax: '2026-12-23T00:00:00+09:00', singleEvents: 'true', fields: 'items(id,summary,organizer)' });
    const id = ((await rest('GET', q)).json.items ?? []).find(e => e.summary === 'Picky MCP invite check')?.id; secrets.push(id);
    const own = (await rest('POST', `${CAL}?sendUpdates=none`, { summary: `Picky MCP own ${stamp}`, start: { dateTime: '2026-12-22T09:00:00+09:00' }, end: { dateTime: '2026-12-22T09:15:00+09:00' } })).json.id; cleanupEvents.push(own); secrets.push(own);
    await sleep(2000);
    const day = { startTime: '2026-12-22T00:00:00', endTime: '2026-12-23T00:00:00', timeZone: 'Asia/Seoul', orderBy: 'startTime' };
    const tell = (label, r) => { line(label, r); console.log(`   events ${(r.data?.events ?? []).length} | own present: ${(r.data?.events ?? []).some(e => e.id === own)} | invited present: ${(r.data?.events ?? []).some(e => e.id === id)} | nextPageToken: ${typeof r.data?.nextPageToken} | keys: ${JSON.stringify(Object.keys(r.data ?? {}))}`); return r; };
    const step = async label => { console.log(`-- ${label}`); tell('list_events whole day, declared', await mcp('calendarmcp', 'list_events', { ...day, pageSize: 50 }, { answer: 'ALLOW_ONCE' })); tell('list_events whole day, undeclared', await mcp('calendarmcp', 'list_events', { ...day, pageSize: 50 }, { declare: false })); };
    await step('before any persistent approval');
    const p1 = tell('list_events pageSize 1 (own event comes first)', await mcp('calendarmcp', 'list_events', { ...day, pageSize: 1 }, { declare: false }));
    if (p1.data?.nextPageToken) tell('list_events page 2', await mcp('calendarmcp', 'list_events', { ...day, pageSize: 1, pageToken: p1.data.nextPageToken }, { declare: false }));
    tell('list_events morning only (before the invited event)', await mcp('calendarmcp', 'list_events', { startTime: '2026-12-22T00:00:00', endTime: '2026-12-22T11:00:00', timeZone: 'Asia/Seoul', pageSize: 50 }, { declare: false }));
    tell('list_events eventType DEFAULT', await mcp('calendarmcp', 'list_events', { ...day, pageSize: 50, eventType: ['DEFAULT'] }, { declare: false }));
    tell('search_events declared', await mcp('calendarmcp', 'search_events', { query: 'Picky MCP invite check' }, { answer: 'ALLOW_ONCE' }));
    if (process.env.GRANT) {
      const g = line(`get_event(invited) answered ${process.env.GRANT}`, await mcp('calendarmcp', 'get_event', { eventId: id }, { answer: process.env.GRANT })); void g;
      await step(`after ${process.env.GRANT} on get_event`);
      line('get_event(invited) declared again', await mcp('calendarmcp', 'get_event', { eventId: id }, {}));
      line('get_event(invited) undeclared', await mcp('calendarmcp', 'get_event', { eventId: id }, { declare: false }));
    }
  }

  if (ONLY.includes('retest')) {
    console.log('\n== Retests');
    const mk = async (summary, extra) => { const r = await mcp('calendarmcp', 'create_event', { summary, startTime: '2026-12-29T03:00:00', endTime: '2026-12-29T03:30:00', timeZone: 'Asia/Seoul', description: 'Temporary. Safe to delete.', location: 'Room', notificationLevel: 'NONE', ...extra }, { answer: 'ALLOW_ONCE' }); if (evId(r)) { cleanupEvents.push(evId(r)); secrets.push(evId(r)); } return evId(r); };
    const readBack = async id => (await rest('GET', `${CAL}/${id}?fields=summary,start,end,attendees(email),description,location`)).json;
    const a = await mk(`Picky MCP upd ${stamp}`, { attendees: [{ email: OTHER }] }); await sleep(5000);
    const before = await readBack(a);
    line('update_event summary only (after a pause)', await mcp('calendarmcp', 'update_event', { eventId: a, summary: `Picky MCP upd ${stamp} renamed`, notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
    const after = await readBack(a); console.log('   summary changed:', after.summary?.endsWith('renamed'), '| start kept:', JSON.stringify(after.start) === JSON.stringify(before.start), '| end kept:', JSON.stringify(after.end) === JSON.stringify(before.end), '| description kept:', after.description === before.description, '| location kept:', after.location === before.location, '| attendees kept:', (after.attendees ?? []).length === (before.attendees ?? []).length);
    line('update_event right after another update', await mcp('calendarmcp', 'update_event', { eventId: a, location: 'Room 2', notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
    const day = { startTime: '2026-12-29T00:00:00', endTime: '2026-12-30T00:00:00', timeZone: 'Asia/Seoul', pageSize: 50 };
    const l1 = line('list_events on a day with my own event that has an outside attendee', await mcp('calendarmcp', 'list_events', day, { declare: false })); console.log('   events:', (l1.data?.events ?? []).length, '| mine present:', (l1.data?.events ?? []).some(e => e.id === a));
    const inv = { startTime: '2026-12-22T00:00:00', endTime: '2026-12-23T00:00:00', timeZone: 'Asia/Seoul', pageSize: 50 };
    for (const [label, opts] of [['undeclared', { declare: false }], ['declared', { answer: 'ALLOW_ONCE' }]]) { const r = line(`list_events on the day with the invited event, ${label} (retest)`, await mcp('calendarmcp', 'list_events', inv, opts)); console.log('   events:', (r.data?.events ?? []).length); }
    const month = line('list_events for the whole month (holds the invited event)', await mcp('calendarmcp', 'list_events', { startTime: '2026-12-01T00:00:00', endTime: '2027-01-01T00:00:00', timeZone: 'Asia/Seoul', pageSize: 250 }, { answer: 'ALLOW_ONCE' })); console.log('   events:', (month.data?.events ?? []).length);
    const cals = line('list_calendars', await mcp('calendarmcp', 'list_calendars', { pageSize: 50 }, { declare: false }));
    const list = cals.data?.calendars ?? []; console.log('   calendars:', list.length, '| calendar keys:', JSON.stringify(Object.keys(list[0] ?? {})), '| not owned by me:', list.filter(c => c.accessRole && c.accessRole !== 'owner').length);
    const other = list.find(c => c.accessRole === 'reader' || /holiday/i.test(String(c.id)));
    if (other) { secrets.push(other.id); for (const [label, opts] of [['undeclared', { declare: false }], ['declared', { answer: 'ALLOW_ONCE' }]]) { const r = line(`list_events on a calendar I only read (holidays or a subscription), ${label}`, await mcp('calendarmcp', 'list_events', { calendarId: other.id, startTime: '2026-12-01T00:00:00', endTime: '2027-01-10T00:00:00', pageSize: 20 }, opts)); console.log('   events:', (r.data?.events ?? []).length); } }
  }

  if (ONLY.includes('cals')) {
    console.log('\n== Calendar list and search');
    const rl = (await rest('GET', 'https://www.googleapis.com/calendar/v3/users/me/calendarList?fields=items(id,accessRole,primary)&maxResults=250')).json.items ?? [];
    console.log('   REST calendarList:', rl.length, '| roles in order:', rl.map(c => c.primary ? 'primary' : c.accessRole).join(', '));
    for (const n of [1, 2, 3, 5, 50]) for (const [label, opts] of [['undeclared', { declare: false }], ['declared', { answer: 'ALLOW_ONCE' }]]) { const r = line(`list_calendars pageSize ${n} ${label}`, await mcp('calendarmcp', 'list_calendars', { pageSize: n }, opts)); if (r.ok) console.log('   calendars:', (r.data?.calendars ?? []).length, '| roles:', (r.data?.calendars ?? []).map(c => c.primary ? 'primary' : c.accessRole).join(', '), '| nextPageToken:', typeof r.data?.nextPageToken); }
    const none = line('list_calendars with no arguments, declared', await mcp('calendarmcp', 'list_calendars', {}, { answer: 'ALLOW_ONCE' })); if (none.ok) console.log('   calendars:', (none.data?.calendars ?? []).length);
    for (const query of ['', '*', 'a', 'after:2026-12-01 before:2026-12-31', 'Picky']) { const r = line(`search_events ${JSON.stringify(query)} declared`, await mcp('calendarmcp', 'search_events', { query, pageSize: 50 }, { answer: 'ALLOW_ONCE' })); if (r.ok) { const ev = r.data?.events ?? []; console.log('   events:', ev.length, '| organized by others:', ev.filter(e => e.organizer && e.organizer.self !== true).length, '| nextPageToken:', typeof r.data?.nextPageToken, '| event keys:', JSON.stringify(Object.keys(ev[0] ?? {})).slice(0, 200)); } }
    const ro = rl.find(c => !c.primary && c.accessRole === 'reader'); if (ro) { secrets.push(ro.id); for (const [label, opts] of [['undeclared', { declare: false }], ['declared', { answer: 'ALLOW_ONCE' }]]) { const r = line(`list_events on a calendar I only read, ${label}`, await mcp('calendarmcp', 'list_events', { calendarId: ro.id, startTime: '2026-12-01T00:00:00', endTime: '2027-01-10T00:00:00', pageSize: 20 }, opts)); console.log('   events:', (r.data?.events ?? []).length); } }
  }

  if (ONLY.includes('old')) {
    console.log('\n== Older events other people organized (dates and titles not printed)');
    const r = await mcp('calendarmcp', 'search_events', { query: 'a', pageSize: 50 }, { answer: 'ALLOW_ONCE' });
    const others = (r.data?.events ?? []).filter(e => e.organizer && e.organizer.self !== true && (e.start?.dateTime || e.start?.date));
    console.log('   events organized by others found by search:', others.length);
    for (const e of others.slice(0, 3)) {
      const d = new Date(e.start.dateTime ?? `${e.start.date}T00:00:00Z`); const from = new Date(d.getTime() - 12 * 3600e3).toISOString().slice(0, 19) + 'Z'; const to = new Date(d.getTime() + 36 * 3600e3).toISOString().slice(0, 19) + 'Z';
      const q = new URL(CAL); q.search = new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: 'true', fields: 'items(id,organizer)' });
      const restItems = (await rest('GET', q)).json.items ?? [];
      const l = line(`list_events around it (REST sees ${restItems.length}, ${restItems.filter(x => x.organizer?.self !== true).length} by others; organizer is a Google-owned address: ${/calendar\.google\.com$/.test(e.organizer.email ?? '')})`, await mcp('calendarmcp', 'list_events', { startTime: from, endTime: to, pageSize: 50 }, { answer: 'ALLOW_ONCE' }));
      console.log('   events:', (l.data?.events ?? []).length);
    }
  }

  if (want('recur')) {
    console.log('\n== 2. Recurring and cancelled events');
    const mk = async body => (await rest('POST', `${CAL}?sendUpdates=none`, body)).json.id;
    const rec = await mk({ summary: `Picky MCP recur ${stamp}`, start: { dateTime: '2026-12-26T04:00:00+09:00', timeZone: 'Asia/Seoul' }, end: { dateTime: '2026-12-26T04:15:00+09:00', timeZone: 'Asia/Seoul' }, recurrence: ['RRULE:FREQ=DAILY;COUNT=3'] });
    const single = await mk({ summary: `Picky MCP cancel ${stamp}`, start: { dateTime: '2026-12-26T05:00:00+09:00' }, end: { dateTime: '2026-12-26T05:15:00+09:00' } });
    cleanupEvents.push(rec); secrets.push(rec, single);
    const inst = (await rest('GET', `${CAL}/${rec}/instances?fields=items(id)`)).json.items ?? [];
    await rest('DELETE', `${CAL}/${inst[1]?.id}?sendUpdates=none`); await rest('DELETE', `${CAL}/${single}?sendUpdates=none`);
    await sleep(3000);
    const q = new URL(CAL); q.search = new URLSearchParams({ timeMin: '2026-12-26T00:00:00+09:00', timeMax: '2026-12-30T00:00:00+09:00', singleEvents: 'true', showDeleted: 'true', fields: 'items(id,summary,status,recurringEventId)' });
    const mine = l => l.filter(e => String(e.summary ?? '').includes(stamp) || e.recurringEventId === rec || e.id === single || String(e.id).startsWith(rec));
    const restItems = mine((await rest('GET', q)).json.items ?? []);
    console.log('   REST (singleEvents, showDeleted):', restItems.map(e => `${e.status}${e.recurringEventId ? '/instance' : ''}`).join(', '));
    const range = { startTime: '2026-12-26T00:00:00', endTime: '2026-12-30T00:00:00', timeZone: 'Asia/Seoul', pageSize: 50, orderBy: 'startTime' };
    const r = line('list_events', await mcp('calendarmcp', 'list_events', range, { declare: false }));
    const m = mine(r.data?.events ?? []);
    console.log('   MCP:', m.map(e => `${e.status ?? 'no status'}${e.recurringEventId ? '/instance' : ''}${e.recurrence ? '/master' : ''}`).join(', ') || 'none', '| ids are instance ids:', m.every(e => e.id !== rec));
    const off = line('list_events with +09:00 offsets, no timeZone', await mcp('calendarmcp', 'list_events', { startTime: '2026-12-26T00:00:00+09:00', endTime: '2026-12-30T00:00:00+09:00', pageSize: 50 }, { declare: false }));
    console.log('   same events:', mine(off.data?.events ?? []).length === m.length);
    const z = line('list_events with Z times', await mcp('calendarmcp', 'list_events', { startTime: '2026-12-25T15:00:00Z', endTime: '2026-12-29T15:00:00Z', pageSize: 50 }, { declare: false }));
    console.log('   same events:', mine(z.data?.events ?? []).length === m.length);
    const p1 = line('list_events pageSize 1', await mcp('calendarmcp', 'list_events', { ...range, pageSize: 1 }, { declare: false }));
    console.log('   events:', (p1.data?.events ?? []).length, '| nextPageToken:', typeof p1.data?.nextPageToken);
    if (p1.data?.nextPageToken) { const p2 = line('list_events page 2', await mcp('calendarmcp', 'list_events', { ...range, pageSize: 1, pageToken: p1.data.nextPageToken }, { declare: false })); console.log('   events:', (p2.data?.events ?? []).length, '| different event:', p2.data?.events?.[0]?.id !== p1.data?.events?.[0]?.id); }
    const ft = line('list_events fullText', await mcp('calendarmcp', 'list_events', { ...range, fullText: `recur ${stamp}` }, { declare: false }));
    console.log('   matches:', mine(ft.data?.events ?? []).length, 'of', (ft.data?.events ?? []).length);
    const cid = line('list_events calendarId "primary"', await mcp('calendarmcp', 'list_events', { ...range, calendarId: 'primary' }, { declare: false }));
    console.log('   events:', mine(cid.data?.events ?? []).length);
    const big = line('list_events pageSize 250', await mcp('calendarmcp', 'list_events', { ...range, pageSize: 250 }, { declare: false }));
    const big2 = line('list_events pageSize 251', await mcp('calendarmcp', 'list_events', { ...range, pageSize: 251 }, { declare: false }));
    void big; void big2;
  }

  if (want('write')) {
    console.log('\n== 3. create_event / update_event');
    const base = { description: 'Temporary event from a Picky migration check. Safe to delete.' };
    const readBack = async id => (await rest('GET', `${CAL}/${id}?fields=summary,start,end,attendees(email,responseStatus,self),description,location,status`)).json;
    const a = line('create_event offset times, no timeZone', await mcp('calendarmcp', 'create_event', { ...base, summary: `Picky MCP offset ${stamp}`, startTime: '2026-12-27T03:00:00+09:00', endTime: '2026-12-27T03:30:00+09:00', notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
    if (evId(a)) { cleanupEvents.push(evId(a)); secrets.push(evId(a)); const e = await readBack(evId(a)); console.log('   REST start:', JSON.stringify(e.start), 'end:', JSON.stringify(e.end)); }
    const z = line('create_event Z times', await mcp('calendarmcp', 'create_event', { ...base, summary: `Picky MCP zulu ${stamp}`, startTime: '2026-12-26T18:00:00Z', endTime: '2026-12-26T18:30:00Z', notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
    if (evId(z)) { cleanupEvents.push(evId(z)); secrets.push(evId(z)); console.log('   REST start:', JSON.stringify((await readBack(evId(z))).start)); }
    const d = line('create_event allDay with dates', await mcp('calendarmcp', 'create_event', { ...base, summary: `Picky MCP allday ${stamp}`, startTime: '2026-12-28', endTime: '2026-12-29', allDay: true, notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
    if (evId(d)) { cleanupEvents.push(evId(d)); secrets.push(evId(d)); const e = await readBack(evId(d)); console.log('   REST start:', JSON.stringify(e.start), 'end:', JSON.stringify(e.end)); }
    const d2 = line('create_event dates without allDay', await mcp('calendarmcp', 'create_event', { ...base, summary: `Picky MCP dateonly ${stamp}`, startTime: '2026-12-28', endTime: '2026-12-29', notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
    if (evId(d2)) { cleanupEvents.push(evId(d2)); secrets.push(evId(d2)); console.log('   REST start:', JSON.stringify((await readBack(evId(d2))).start)); }
    for (const level of ['NONE', undefined]) {
      const name = `Picky MCP notify-${level ?? 'default'} ${stamp}`;
      const r = line(`create_event with an attendee, notificationLevel ${level ?? '(default)'}`, await mcp('calendarmcp', 'create_event', { ...base, summary: name, startTime: '2026-12-27T05:00:00', endTime: '2026-12-27T05:30:00', timeZone: 'Asia/Seoul', location: 'Test room', attendees: [{ email: OTHER }], ...(level ? { notificationLevel: level } : {}) }, { answer: 'ALLOW_ONCE' }));
      if (evId(r)) { cleanupEvents.push(evId(r)); secrets.push(evId(r)); const e = await readBack(evId(r)); console.log('   REST attendees:', (e.attendees ?? []).length, '| includes me:', (e.attendees ?? []).some(x => x.self), '| title for the inbox check:', name); if (level === 'NONE') {
        const u = line('update_event summary only, NONE', await mcp('calendarmcp', 'update_event', { eventId: evId(r), summary: `${name} renamed`, notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
        const e2 = await readBack(evId(r)); console.log('   after update: summary changed:', e2.summary?.endsWith('renamed'), '| start kept:', JSON.stringify(e2.start) === JSON.stringify(e.start), '| description kept:', e2.description === e.description, '| location kept:', e2.location === e.location, '| attendees kept:', (e2.attendees ?? []).length === (e.attendees ?? []).length);
        const u2 = line('update_event start only (offset)', await mcp('calendarmcp', 'update_event', { eventId: evId(r), startTime: '2026-12-27T06:00:00+09:00', notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' }));
        const e3 = await readBack(evId(r)); console.log('   after start-only update: start', JSON.stringify(e3.start), 'end', JSON.stringify(e3.end)); void u; void u2;
        const u3 = line('update_event clear description with ""', await mcp('calendarmcp', 'update_event', { eventId: evId(r), description: '', notificationLevel: 'NONE' }, { answer: 'ALLOW_ONCE' })); void u3;
        console.log('   description now:', JSON.stringify((await readBack(evId(r))).description));
      } }
    }
  }

  if (want('deny')) {
    console.log('\n== 8. Refusals, cancels, and a changed retry');
    const args = n => ({ summary: `Picky MCP deny-${n} ${stamp}`, startTime: '2026-12-27T07:00:00', endTime: '2026-12-27T07:15:00', timeZone: 'Asia/Seoul', notificationLevel: 'NONE' });
    const show = r => console.log(`   resultType=${r.f.result?.resultType} isError=${r.f.result?.isError} _meta keys=${JSON.stringify(Object.keys(r.f.result?._meta ?? {}))} reason=${r.f.result?._meta?.['google.com/error']?.details?.[0]?.reason} text=${JSON.stringify(scrub(r.text).slice(0, 160))} jsonrpc error=${r.f.error ? JSON.stringify(r.f.error).slice(0, 200) : 'none'}`);
    show(line('answer DENY_ONCE', await mcp('calendarmcp', 'create_event', args('deny'), { answer: 'DENY_ONCE' })));
    show(line('action cancel', await mcp('calendarmcp', 'create_event', args('cancel'), { answer: 'cancel' })));
    show(line('action decline', await mcp('calendarmcp', 'create_event', args('decline'), { answer: 'decline' })));
    const changed = line('ALLOW_ONCE but arguments changed on the retry', await mcp('calendarmcp', 'create_event', args('changed'), { answer: (a, state, key, fieldKey) => ({ args: { ...a, summary: `${a.summary} tampered` }, extra: { requestState: state, inputResponses: { [key]: { action: 'accept', content: { [fieldKey]: 'ALLOW_ONCE' } } } } }) })); show(changed);
    if (evId(changed)) { cleanupEvents.push(evId(changed)); secrets.push(evId(changed)); }
    const bad = line('ALLOW_ONCE with a made-up requestState', await mcp('calendarmcp', 'create_event', args('badstate'), { answer: (a, state, key, fieldKey) => ({ extra: { requestState: '{"elicitationId":"x","requestBinding":"y"}', inputResponses: { [key]: { action: 'accept', content: { [fieldKey]: 'ALLOW_ONCE' } } } } }) })); show(bad);
    if (evId(bad)) { cleanupEvents.push(evId(bad)); secrets.push(evId(bad)); }
    const nostate = line('answer with no approval asked first (inputResponses only)', await mcp('calendarmcp', 'create_event', args('nostate'), { answer: (a, state, key, fieldKey) => ({ extra: { inputResponses: { [key]: { action: 'accept', content: { [fieldKey]: 'ALLOW_ONCE' } } } } }) })); show(nostate);
    if (evId(nostate)) { cleanupEvents.push(evId(nostate)); secrets.push(evId(nostate)); }
    const unknown = line('answer with a value not offered (ALLOW_AUDIENCE_ALWAYS)', await mcp('calendarmcp', 'create_event', args('unknown'), { answer: 'ALLOW_AUDIENCE_ALWAYS' })); show(unknown);
    if (evId(unknown)) { cleanupEvents.push(evId(unknown)); secrets.push(evId(unknown)); }
    await sleep(2000);
    const q = new URL(CAL); q.search = new URLSearchParams({ timeMin: '2026-12-27T06:30:00+09:00', timeMax: '2026-12-27T08:00:00+09:00', fields: 'items(id,summary)' });
    const left = ((await rest('GET', q)).json.items ?? []).filter(e => String(e.summary).includes(`deny-`) || String(e.summary).includes(stamp));
    console.log('   events that exist after the refusals:', left.map(e => String(e.summary).replace(stamp, '').trim()).join(' | ') || 'none');
    for (const e of left) cleanupEvents.push(e.id);
    const bogus = line('get_event with an id that does not exist', await mcp('calendarmcp', 'get_event', { eventId: 'doesnotexist123' }, { declare: false })); show(bogus);
    const badTool = line('a tool that does not exist', await mcp('calendarmcp', 'no_such_tool', {}, { declare: false })); show(badTool);
    const badArg = line('list_events with a wrong argument type', await mcp('calendarmcp', 'list_events', { pageSize: 'many' }, { declare: false })); show(badArg);
  }

  if (want('sheets')) {
    console.log('\n== 4. update_values: how values are read');
    const made = line('drive create_file (spreadsheet, no content)', await mcp('drivemcp', 'create_file', { title: `Picky MCP sheet ${stamp}`, contentMimeType: 'application/vnd.google-apps.spreadsheet' }, { declare: false }));
    let sid = made.data?.id; console.log('   mimeType:', made.data?.mimeType);
    if (!sid) { const alt = line('drive create_file (spreadsheet via csv)', await mcp('drivemcp', 'create_file', { title: `Picky MCP sheet ${stamp}`, textContent: 'a\n', contentMimeType: 'text/csv' }, { declare: false })); sid = alt.data?.id; console.log('   mimeType:', alt.data?.mimeType); }
    if (sid) {
      cleanupFiles.push(sid); secrets.push(sid);
      const S = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values`;
      const meta = (await rest('GET', `https://sheets.googleapis.com/v4/spreadsheets/${sid}?fields=sheets(properties(title))`)).json; const tab = meta.sheets?.[0]?.properties?.title; console.log('   first tab title:', JSON.stringify(tab));
      line('update_values strings', await mcp('sheetsmcp', 'update_values', { spreadsheetId: sid, range: 'A1:E1', values: [['=1+1', '007', '2026-12-05', 'TRUE', "'=text"]] }, { declare: false }));
      line('update_values typed', await mcp('sheetsmcp', 'update_values', { spreadsheetId: sid, range: 'A2:C2', values: [[7, true, 1.5]] }, { declare: false }));
      line('update_formulas', await mcp('sheetsmcp', 'update_formulas', { spreadsheetId: sid, range: 'A3:A3', formulas: [['=2+2']] }, { declare: false }));
      const raw = line('update_values with valueInputOption RAW (not in the schema)', await mcp('sheetsmcp', 'update_values', { spreadsheetId: sid, range: 'A4:A4', values: [['=3+3']], valueInputOption: 'RAW' }, { declare: false })); void raw;
      for (const opt of ['FORMULA', 'UNFORMATTED_VALUE', 'FORMATTED_VALUE']) console.log(`   REST ${opt}:`, JSON.stringify((await rest('GET', `${S}/A1:E4?valueRenderOption=${opt}`)).json.values));
      const g = line('get_values', await mcp('sheetsmcp', 'get_values', { spreadsheetId: sid, range: 'A1:E4' }, { declare: false }));
      console.log('   MCP get_values:', JSON.stringify(g.data?.values), '| keys:', JSON.stringify(Object.keys(g.data ?? {})), '| range:', g.data?.range);
      const big = Array.from({ length: 3 }, (_, i) => [`r${i}`, '', 'x']);
      line('update_values with empty strings', await mcp('sheetsmcp', 'update_values', { spreadsheetId: sid, range: 'A6:C8', values: big }, { declare: false }));
      console.log('   REST after:', JSON.stringify((await rest('GET', `${S}/A6:C8`)).json.values));
      const badRange = line('get_values with a tab that does not exist', await mcp('sheetsmcp', 'get_values', { spreadsheetId: sid, range: 'Nope!A1:B2' }, { declare: false })); void badRange;
    }
  }

  if (want('docs')) {
    console.log('\n== 5. read_doc: the content it returns');
    const boundary = `b${stamp}`; const html = '<h1>Heading One</h1><p>First paragraph with <b>bold</b> text.</p><ul><li>item a</li><li>item b</li></ul><table><tr><td>c11</td><td>c12</td></tr><tr><td>c21</td><td>c22</td></tr></table><p>Last line.</p>';
    const body = [`--${boundary}`, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify({ name: `Picky MCP doc ${stamp}`, mimeType: 'application/vnd.google-apps.document' }), `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', '', html, `--${boundary}--`, ''].join('\r\n');
    const up = await rest('POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', body, { 'Content-Type': `multipart/related; boundary=${boundary}` });
    const did = up.json.id; console.log('   fixture doc made over REST: HTTP', up.status);
    if (did) {
      cleanupFiles.push(did); secrets.push(did);
      const walk = els => (els ?? []).map(el => el.paragraph ? (el.paragraph.elements ?? []).map(p => p.textRun?.content ?? '').join('') : el.table ? (el.table.tableRows ?? []).map(row => (row.tableCells ?? []).map(c => walk(c.content).trim()).join('\t') + '\n').join('') : '').join('');
      const doc = (await rest('GET', `https://docs.googleapis.com/v1/documents/${did}`)).json;
      console.log('   what google_docs_read returns today:', JSON.stringify(`Title: ${doc.title}\n\n${walk(doc.body?.content)}`));
      const r = line('read_doc', await mcp('docsmcp', 'read_doc', { documentId: did }, { declare: false }));
      const sc = r.f.result?.structuredContent; console.log('   structuredContent keys:', JSON.stringify(Object.keys(sc ?? {})), '| content type:', typeof sc?.content, Array.isArray(sc?.content) ? 'array' : '', '| text content length:', r.text.length);
      const content = sc?.content ?? r.text; const asText = typeof content === 'string' ? content : JSON.stringify(content);
      console.log('   read_doc content (this check\'s fixture):', JSON.stringify(asText.slice(0, 1500)));
      let inner; try { inner = typeof content === 'string' ? JSON.parse(content) : content; } catch { inner = undefined; }
      if (inner && typeof inner === 'object') { console.log('   content parses as JSON, top keys:', JSON.stringify(Object.keys(inner)), '| has body.content:', Array.isArray(inner.body?.content) || Array.isArray(inner.tabs)); if (Array.isArray(inner.body?.content)) console.log('   same text as today:', walk(inner.body.content) === walk(doc.body?.content)); if (Array.isArray(inner.tabs)) console.log('   tabs:', inner.tabs.length, '| first tab keys:', JSON.stringify(Object.keys(inner.tabs[0] ?? {})), '| same text as today:', walk(inner.tabs[0]?.documentTab?.body?.content) === walk(doc.body?.content)); }
      const rf = line('drive read_file_content (same doc)', await mcp('drivemcp', 'read_file_content', { fileId: did }, { declare: false }));
      console.log('   fileContent:', JSON.stringify(String(rf.data?.fileContent ?? '').slice(0, 600)));
      const ap = line('update_doc append', await mcp('docsmcp', 'update_doc', { documentId: did, requests: [{ insertText: { endOfSegmentLocation: {}, text: '\nAppended line.' } }] }, { declare: false }));
      console.log('   update_doc reply keys:', JSON.stringify(Object.keys(ap.data ?? {})));
      const link = line('read_doc given a full link instead of an id', await mcp('docsmcp', 'read_doc', { documentId: `https://docs.google.com/document/d/${did}/edit` }, { declare: false })); void link;
    }
  }

  if (want('drive')) {
    console.log('\n== 7. create_file: conversion');
    const mk = async (label, extra) => { const r = line(`create_file ${label}`, await mcp('drivemcp', 'create_file', { title: `Picky MCP conv ${stamp} ${label}`, ...extra }, { declare: false })); console.log('   mimeType:', r.data?.mimeType, '| title:', JSON.stringify(String(r.data?.title ?? '').replace(stamp, ''))); if (r.data?.id) { cleanupFiles.push(r.data.id); secrets.push(r.data.id); } return r; };
    await mk('text/plain default', { textContent: 'plain body', contentMimeType: 'text/plain' });
    await mk('text/plain no-convert', { textContent: 'plain body', contentMimeType: 'text/plain', disableConversionToGoogleType: true });
    await mk('text/markdown default', { textContent: '# md\n\nbody', contentMimeType: 'text/markdown' });
    await mk('text/markdown no-convert', { textContent: '# md\n\nbody', contentMimeType: 'text/markdown', disableConversionToGoogleType: true });
    await mk('text/csv default', { textContent: 'a,b\n1,2\n', contentMimeType: 'text/csv' });
    await mk('application/json no-convert', { textContent: '{"a":1}', contentMimeType: 'application/json', disableConversionToGoogleType: true });
    await mk('text/html default', { textContent: '<p>html body</p>', contentMimeType: 'text/html' });
    await mk('name with .txt', { title: `Picky MCP conv ${stamp} notes.txt`, textContent: 'plain body', contentMimeType: 'text/plain', disableConversionToGoogleType: true });
    await mk('deprecated mimeType field', { textContent: 'plain body', mimeType: 'text/plain' });
    console.log('\n== Drive search by the terms a Picky tool would build');
    await sleep(4000);
    for (const [label, query] of [['title contains', `title contains 'Picky MCP conv ${stamp}'`], ['title contains + mimeType', `title contains 'Picky MCP conv' and mimeType = 'application/vnd.google-apps.document'`], ['fullText contains', "fullText contains 'plain body'"], ["a quote in the value", "title contains 'it\\'s'"], ['REST syntax (name contains)', "name contains 'Picky'"], ['bare words', 'Picky MCP conv']]) {
      const r = line(`search_files ${label}`, await mcp('drivemcp', 'search_files', { query, pageSize: 20, excludeContentSnippets: true }, { declare: false }));
      if (r.ok) console.log('   files:', (r.data?.files ?? []).length, '| nextPageToken:', typeof r.data?.nextPageToken);
    }
    const rec = line('list_recent_files orderBy modifiedTime', await mcp('drivemcp', 'list_recent_files', { pageSize: 5, excludeContentSnippets: true, orderBy: 'modifiedTime desc' }, { declare: false }));
    console.log('   files:', (rec.data?.files ?? []).length, '| file keys:', JSON.stringify(Object.keys(rec.data?.files?.[0] ?? {})));
    const meta = line('get_file_metadata on a file this check made', await mcp('drivemcp', 'get_file_metadata', { fileId: cleanupFiles.at(-1) }, { declare: false })); void meta;
  }

  if (want('shared')) {
    console.log('\n== Files other people own, through the Drive and Sheets read tools (counts only)');
    const found = line('search_files(shared docs) ALLOW_ONCE', await mcp('drivemcp', 'search_files', { query: "sharedWithMe = true and mimeType = 'application/vnd.google-apps.document'", pageSize: 3, excludeContentSnippets: true }, { answer: 'ALLOW_ONCE' }));
    const f = found.data?.files?.[0];
    if (f) { secrets.push(f.id); for (const [label, opts] of [['undeclared', { declare: false }], ['declared', {}]]) { line(`read_file_content(shared) ${label}`, await mcp('drivemcp', 'read_file_content', { fileId: f.id }, opts)); line(`get_file_metadata(shared) ${label}`, await mcp('drivemcp', 'get_file_metadata', { fileId: f.id }, opts)); } }
    const fs = (await mcp('drivemcp', 'search_files', { query: "sharedWithMe = true and mimeType = 'application/vnd.google-apps.spreadsheet'", pageSize: 3, excludeContentSnippets: true }, { answer: 'ALLOW_ONCE' })).data?.files?.[0];
    if (fs) { secrets.push(fs.id); for (const [label, opts] of [['undeclared', { declare: false }], ['declared', {}]]) line(`get_values(shared sheet, A1:A1) ${label}`, await mcp('sheetsmcp', 'get_values', { spreadsheetId: fs.id, range: 'A1:A1' }, opts)); }
  }

  console.log('\n== Cleanup');
  let ev = 0; for (const id of new Set(cleanupEvents)) { const r = await rest('DELETE', `${CAL}/${encodeURIComponent(id)}?sendUpdates=none`); if (r.status === 204 || r.status === 410) ev += 1; }
  let fl = 0; for (const id of new Set(cleanupFiles)) { const r = await rest('PATCH', `https://www.googleapis.com/drive/v3/files/${id}`, { trashed: true }); if (r.status === 200) fl += 1; }
  console.log(`   test events removed: ${ev}/${new Set(cleanupEvents).size} | temporary files trashed: ${fl}/${new Set(cleanupFiles).size}`);
}
run().catch(e => { console.error('Probe stopped:', e.name, scrub(e.message).slice(0, 300), scrub(e.stack ?? '').split('\n')[1] ?? ''); process.exitCode = 1; });
