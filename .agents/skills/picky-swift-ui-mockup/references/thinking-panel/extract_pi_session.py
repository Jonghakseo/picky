"""Turns a Pi session file into the thinking panel fixture: every user turn with its
thinking blocks and tool calls in the order the model produced them. Nothing is invented;
times are the Pi entry timestamps (an assistant entry is written when its message ends)."""
import json, os, sys
src, out = sys.argv[1], sys.argv[2]
turns = []
title = ''
for line in open(src):
    e = json.loads(line)
    m = e.get('message') or {}
    role = m.get('role')
    ts = e.get('timestamp')
    if e.get('type') == 'session_info' and e.get('name'):
        title = e['name']
    if role == 'user':
        text = ''.join(c.get('text', '') for c in m.get('content', []) if c.get('type') == 'text')
        turns.append({'user': text, 'startedAt': ts, 'endedAt': ts, 'items': []})
    elif role == 'assistant' and turns:
        turn = turns[-1]
        turn['endedAt'] = ts
        for c in m.get('content', []):
            if c.get('type') == 'thinking' and c.get('thinking', '').strip():
                turn['items'].append({'kind': 'thinking', 'text': c['thinking'].strip(), 'at': ts,
                                      'redacted': bool(c.get('redacted'))})
            elif c.get('type') == 'toolCall':
                a = c.get('arguments') or {}
                name = c.get('name')
                if name == 'bash':
                    detail = a.get('title') or a.get('command', '').splitlines()[0]
                elif name in ('read', 'edit', 'write'):
                    detail = os.path.basename(a.get('path', ''))
                else:
                    detail = a.get('command') or a.get('query') or ''
                turn['items'].append({'kind': 'tool', 'name': name, 'detail': str(detail)[:120], 'at': ts})
json.dump({'source': src, 'title': title, 'turns': turns}, open(out, 'w'), ensure_ascii=False, indent=1)
for i, t in enumerate(turns):
    th = [x for x in t['items'] if x['kind'] == 'thinking']
    print(i, repr(t['user'][:40]), 'thinking', len(th), 'tools', len(t['items']) - len(th), t['startedAt'], t['endedAt'])
