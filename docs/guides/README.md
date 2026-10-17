# Picky guides

[한국어 가이드](ko/README.md) · [English guides](en/README.md)

These Markdown files are the source for the guides shown in Picky Hub. Each language has one file per guide with its title, summary, numbered steps, and links to the same GIFs and screenshots shipped in the app. Any Markdown viewer can render them without a site build or MDX runtime.

To edit copy, change both language files and run:

```bash
python3 tools/hub-guides/catalog.py
python3 tools/hub-guides/catalog.py --check
```

This generates `Picky/Resources/hub-guides.json`; the app loads that bundled catalog, not Markdown at runtime. No network connection is needed. Media rendering remains in Swift under `tools/hub-guides/Sources/`. Text embedded inside a rendered image still needs a media re-render.

See the [authoring tool documentation](../../tools/hub-guides/README.md) for the Markdown format and the [guide review runbook](../../runbook/hub-guides.md) for visual changes.
