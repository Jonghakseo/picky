// Gmail MCP with the user's own Gmail client (read from the Keychain by Picky's own code, never printed) and a fresh sign-in.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const root = `${process.cwd()}/agentd/dist`;
const { GoogleOAuthBroker } = await import(pathToFileURL(`${root}/features/connectors/google-oauth.js`));
const { GmailClientStore } = await import(pathToFileURL(`${root}/features/connectors/gmail-client.js`));
const { createSecretStore } = await import(pathToFileURL(`${root}/platform/keychain.js`));
const { grantedServicesFromScope, scopesBeyondServices } = await import(pathToFileURL(`${root}/features/connectors/google-services.js`));
const secrets = [];
const scrub = s => secrets.reduce((a, x) => a.replaceAll(x, '[redacted]'), String(s)).replace(/[\w.+-]+@[\w.-]+/g, '[email]').replace(/Bearer \S+/gi, '[redacted]');
const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'Picky', version: '0.23.14' }, 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } };
const parse = raw => { const m = raw.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => { try { return JSON.parse(l.slice(5)); } catch { return undefined; } }).filter(Boolean); if (m.length) return m; try { return [JSON.parse(raw)]; } catch { return []; } };

async function run() {
  const store = new GmailClientStore(() => createSecretStore({ service: 'com.jonghakseo.picky.connectors', account: 'gmail-client' }));
  const client = await store.client();
  if (!client) throw Error('no gmail client in the keychain');
  secrets.push(client.clientId, ...(client.clientSecret ? [client.clientSecret] : []));
  console.log('gmail client loaded from the keychain (not printed)');
  const t = await new GoogleOAuthBroker({ signInTimeoutMs: 300000 }).signIn({ client, services: ['gmail'], onAuthUrl: u => { writeFileSync(process.env.SPIKE_AUTH_URL_FILE ?? '/tmp/picky-probe-authurl', u, { mode: 0o600 }); console.log('auth url ready'); } });
  secrets.push(t.accessToken, t.refreshToken);
  console.log('gmail granted:', grantedServicesFromScope(t.scope).includes('gmail'), '| scopes beyond gmail.readonly + gmail.compose:', scopesBeyondServices(t.scope, ['gmail']).length);
  const auth = { Authorization: `Bearer ${t.accessToken}`, 'Content-Type': 'application/json' };
  const call = async (name, args, { declare = false, path = 'mcp/v1', label = name } = {}) => {
    let r, raw, f;
    for (let i = 0; i < 4; i++) {
      r = await fetch(`https://gmailmcp.googleapis.com/${path}`, { method: 'POST', redirect: 'error', headers: { ...auth, Accept: 'application/json, text/event-stream', ...(declare ? { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...(declare ? { _meta: META } : {}) } }) });
      raw = await r.text(); f = parse(raw).find(m => m.result || m.error) ?? {};
      if (!(r.status === 403 && /has not been used|is disabled/.test(raw)) || i === 0 && process.env.NO_WAIT) break;
      if (i === 0) { console.log('   service not enabled or still propagating'); break; }
    }
    const pending = f.result?.resultType === 'input_required';
    const failed = r.status >= 400 || !!f.error || !!f.result?.isError;
    const text = (f.result?.content ?? []).map(c => c.text ?? '').join('\n');
    const field = pending ? Object.values(Object.values(f.result.inputRequests ?? {})[0]?.params?.requestedSchema?.properties ?? {})[0] : undefined;
    console.log(`gmailmcp/${path.split('/')[1]}/${label}: HTTP ${r.status} ${failed ? 'FAILED' : pending ? 'APPROVAL ASKED (left unanswered)' : 'ok'} | declared=${declare}${pending ? ` | choices=${JSON.stringify(field?.enum)}` : ''}`);
    if (failed) console.log('   error:', scrub(f.error ? JSON.stringify(f.error) : text || raw).slice(0, 500));
    let data; try { data = f.result?.structuredContent ?? JSON.parse(text); } catch { data = undefined; }
    return { ok: !failed && !pending, pending, data, text };
  };
  const OTHER = process.env.SPIKE_OTHER_ACCOUNT ?? '';
  const G = 'https://gmail.googleapis.com/gmail/v1/users/me';
  const restGet = async url => { const r = await fetch(url, { headers: auth }); return r.ok ? r.json() : { httpStatus: r.status }; };
  const mcp = async (name, args, answer) => {
    const send = async extra => { const r = await fetch('https://gmailmcp.googleapis.com/mcp/v1', { method: 'POST', redirect: 'error', headers: { ...auth, Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: structuredClone(args), ...extra, _meta: META } }) }); const raw = await r.text(); return { status: r.status, f: parse(raw).find(m => m.result || m.error) ?? {} }; };
    let res = await send({}); let asked = 0; let choices;
    if (res.f.result?.resultType === 'input_required') { asked = 1; const [key, req] = Object.entries(res.f.result.inputRequests)[0]; const [fieldKey, field] = Object.entries(req.params.requestedSchema.properties)[0]; choices = field.enum; if (answer) res = await send({ requestState: res.f.result.requestState, inputResponses: { [key]: { action: 'accept', content: { [fieldKey]: answer } } } }); }
    const failed = res.status >= 400 || !!res.f.error || !!res.f.result?.isError; const pending = res.f.result?.resultType === 'input_required';
    const text = (res.f.result?.content ?? []).map(c => c.text ?? '').join('\n'); let data; try { data = res.f.result?.structuredContent ?? JSON.parse(text); } catch { data = undefined; }
    return { status: res.status, failed, pending, asked, choices, data, text, f: res.f };
  };
  const line = (label, r) => { console.log(`${label}: HTTP ${r.status} ${r.failed ? 'FAILED' : r.pending ? 'APPROVAL PENDING' : 'ok'}${r.asked ? ` | asked, choices=${JSON.stringify(r.choices)}` : ' | not asked'}`); if (r.failed) console.log('   error:', scrub(r.f.error ? JSON.stringify(r.f.error) : r.text).slice(0, 300)); return r; };
  const hdr = (m, n) => (m.payload?.headers ?? []).find(h => h.name.toLowerCase() === n.toLowerCase())?.value;
  const bodyOf = m => { const out = []; const walk = p => { if (!p) return; if (p.body?.data && p.mimeType === 'text/plain') out.push(Buffer.from(p.body.data, 'base64url').toString('utf8')); (p.parts ?? []).forEach(walk); }; walk(m.payload); return out.join('\n'); };
  const drafts = [];
  const inspect = async (label, r) => {
    const id = r.data?.id; if (!id) return; drafts.push(id); secrets.push(id);
    const d = await restGet(`${G}/drafts/${id}?format=full`); const m = d.message ?? {};
    console.log(`   ${label}: threadId=${m.threadId === thread?.id ? 'the replied thread' : 'a new thread'} | To is the other account: ${String(hdr(m, 'To') ?? '').includes(OTHER)} | To count: ${String(hdr(m, 'To') ?? '').split(',').filter(x => x.trim()).length} | Cc: ${hdr(m, 'Cc') ? 'present' : 'none'} | Subject: ${JSON.stringify(scrub(hdr(m, 'Subject') ?? ''))} | In-Reply-To: ${hdr(m, 'In-Reply-To') ? 'present' : 'none'} | mime: ${m.payload?.mimeType}`);
    const b = bodyOf(m); console.log(`   body length ${b.length} | starts with the text given: ${b.startsWith(r.given)} | body is exactly the text given: ${b.trim() === r.given.trim()}`);
  };
  console.log('== 6. Gmail: thread shapes and reply drafts (the test invite thread from the other account)');
  const found = line('search_threads default view', await mcp('search_threads', { query: '"Picky MCP invite check"', pageSize: 5 }, 'ALLOW_ONCE'));
  const thread = found.data?.threads?.[0]; if (!thread) throw Error('test thread not found'); secrets.push(thread.id);
  console.log('   threads:', found.data.threads.length, '| thread keys:', JSON.stringify(Object.keys(thread)), '| message keys:', JSON.stringify(Object.keys(thread.messages?.[0] ?? {})));
  for (const view of ['THREAD_VIEW_METADATA_ONLY', 'THREAD_VIEW_IDS_ONLY', 'THREAD_VIEW_SUMMARY']) { const r = line(`search_threads ${view}`, await mcp('search_threads', { query: '"Picky MCP invite check"', pageSize: 5, view }, 'ALLOW_ONCE')); console.log('   thread keys:', JSON.stringify(Object.keys(r.data?.threads?.[0] ?? {})), '| message keys:', JSON.stringify(Object.keys(r.data?.threads?.[0]?.messages?.[0] ?? {}))); }
  line('search_threads pageSize 50', await mcp('search_threads', { query: 'in:inbox', pageSize: 50, view: 'THREAD_VIEW_IDS_ONLY' }, 'ALLOW_ONCE'));
  line('search_threads pageSize 51', await mcp('search_threads', { query: 'in:inbox', pageSize: 51, view: 'THREAD_VIEW_IDS_ONLY' }, 'ALLOW_ONCE'));
  let msgId;
  for (const messageFormat of [undefined, 'FULL_CONTENT', 'METADATA_ONLY']) {
    const g = line(`get_thread ${messageFormat ?? '(default PLAIN_TEXT)'}`, await mcp('get_thread', { threadId: thread.id, ...(messageFormat ? { messageFormat } : {}) }, 'ALLOW_ONCE'));
    const m = g.data?.messages?.[0] ?? {}; msgId ??= m.id;
    console.log('   messages:', (g.data?.messages ?? []).length, '| message keys:', JSON.stringify(Object.keys(m)), '| plaintextBody length:', (m.plaintextBody ?? '').length, '| htmlBody length:', (m.htmlBody ?? '').length, '| sender shape:', typeof m.sender, '| date:', typeof m.date, JSON.stringify(m.date)?.slice(0, 40));
  }
  secrets.push(msgId);
  const restThread = await restGet(`${G}/threads/${thread.id}?format=minimal`);
  console.log('   MCP ids are REST ids: thread', restThread.id === thread.id, '| message', (restThread.messages ?? []).some(m => m.id === msgId));
  const give = async (label, args) => { const r = line(`create_draft ${label}`, await mcp('create_draft', args, 'ALLOW_ONCE')); r.given = args.body ?? ''; await inspect(label, r); return r; };
  {
    const r = line('create_draft reply', await mcp('create_draft', { replyToMessageId: msgId, body: 'Reply check body.\nSecond line.' }, 'ALLOW_ONCE')); const id = r.data?.id; drafts.push(id); secrets.push(id);
    const m = (await restGet(`${G}/drafts/${id}?format=full`)).message ?? {};
    const tree = p => `${p.mimeType}${p.filename ? '(file)' : ''}${p.body?.data ? `[${Buffer.from(p.body.data, 'base64url').toString('utf8').length}]` : ''}${p.parts ? `{${p.parts.map(tree).join(', ')}}` : ''}`;
    console.log('   parts:', tree(m.payload ?? {}));
    const texts = []; const walk = p => { if (p.body?.data && /^text\//.test(p.mimeType)) texts.push([p.mimeType, Buffer.from(p.body.data, 'base64url').toString('utf8')]); (p.parts ?? []).forEach(walk); }; walk(m.payload ?? {});
    for (const [mime, text] of texts) console.log(`   ${mime}: has the given text: ${text.includes('Reply check body.')} | given text comes first: ${text.replace(/<[^>]+>/g, '').trimStart().startsWith('Reply check body.')} | quotes the original (longer than the text given): ${text.length > 200} | keeps the line break: ${/Reply check body\.(\r?\n|<br)/.test(text)}`);
    const r2 = line('create_draft reply with htmlBody only', await mcp('create_draft', { replyToMessageId: msgId, htmlBody: '<p>Html reply.</p>' }, 'ALLOW_ONCE')); if (r2.data?.id) { drafts.push(r2.data.id); secrets.push(r2.data.id); }
  }
  let gone = 0; for (const id of drafts) { const r = await fetch(`${G}/drafts/${id}`, { method: 'DELETE', headers: auth }); if (r.status === 204) gone += 1; }
  console.log(`   test drafts removed: ${gone}/${drafts.length}`);
}
run().catch(e => { console.error('Probe stopped:', e.name, scrub(e.message).slice(0, 300)); process.exitCode = 1; });
