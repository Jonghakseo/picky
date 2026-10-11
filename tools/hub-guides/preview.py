#!/usr/bin/env python3
"""Writes build/hub-guides/preview.html: every guide in the shipped catalog,
grouped by level, with its media and captions in Korean and English. This is
the page the reviewer reads (runbook/hub-guides.md)."""
import html
import json
import pathlib
import sys

root = pathlib.Path(__file__).resolve().parents[2]
catalog = json.loads((root / "Picky/Resources/hub-guides.json").read_text())
media = (root / "Picky/Resources/HubGuides").as_uri() + "/"
out = root / "build/hub-guides/preview.html"
only = set(sys.argv[1].split(",")) if len(sys.argv) > 1 else None

levels = [("starter", "입문", "Getting started"), ("beginner", "초급", "Basics"),
          ("intermediate", "중급", "Intermediate"), ("advanced", "고급", "Advanced"), (None, "업데이트", "Updates")]
parts = ["""<!doctype html><meta charset="utf-8"><title>Picky Hub guides</title><style>
body{font:15px -apple-system,sans-serif;background:#16171a;color:#e8e9ec;margin:0;padding:32px 48px}
h1{font-size:24px;margin:0 0 12px}h2{font-size:22px;margin:56px 0 0;color:#8fb0ff}h3{font-size:19px;margin:36px 0 4px}
.sum{color:#9a9ca3;margin:0 0 12px}.id{color:#6b6e75;font:12px ui-monospace,monospace;margin-left:8px}
nav{position:sticky;top:0;background:#16171a;padding:8px 0;z-index:1}nav a{color:#8fb0ff;margin-right:14px}
.lang{display:inline-block;margin-right:6px;padding:4px 10px;border-radius:6px;background:#2a2c31;cursor:pointer}.lang.on{background:#3a6df0;color:#fff}
.step{display:grid;grid-template-columns:720px 1fr;gap:20px;margin:14px 0;align-items:start}
.step img{width:720px;border-radius:10px;border:1px solid #33353b}.n{color:#9a9ca3;font-size:13px}
.ko-only [data-l=en],.en-only [data-l=ko]{display:none}
</style><body class="ko-only"><h1>Picky Hub guides</h1><nav>
<span class="lang on" onclick="document.body.className='ko-only';for(const e of document.querySelectorAll('.lang'))e.classList.toggle('on',e===this)">한국어</span>
<span class="lang" onclick="document.body.className='en-only';for(const e of document.querySelectorAll('.lang'))e.classList.toggle('on',e===this)">English</span>"""]
for key, ko, en in levels:
    if any(e.get("level") == key for e in catalog):
        parts.append(f'<a href="#{key or "updates"}">{ko}</a>')
parts.append("</nav>")
for key, ko, en in levels:
    entries = [e for e in catalog if e.get("level") == key and (only is None or e["id"] in only)]
    if not entries:
        continue
    parts.append(f'<h2 id="{key or "updates"}"><span data-l="ko">{ko}</span><span data-l="en">{en}</span></h2>')
    for e in entries:
        for lang in ("ko", "en"):
            parts.append(f'<div data-l="{lang}"><h3>{html.escape(e["title"][lang])}<span class="id">{e["id"]}</span></h3>'
                         f'<p class="sum">{html.escape(e["summary"][lang])}</p>')
            for i, step in enumerate(e["steps"]):
                parts.append(f'<div class="step"><img loading="lazy" src="{media}{step["media"][lang]}">'
                             f'<div><div class="n">{i + 1}/{len(e["steps"])}</div><p>{html.escape(step["caption"][lang])}</p></div></div>')
            parts.append("</div>")
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text("\n".join(parts))
print(out)
