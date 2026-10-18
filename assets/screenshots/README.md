# Product screenshots

The English and Korean JPEGs show production Picky components rendered with mock data, composited over a staged desktop. They illustrate the product; they are not recordings of live work. The landing page uses copies of images 01 through 05 and 09 through 11 under `picky-day/public/images/` and `picky-day/public/images/ko/`.

## Copy source

[`copy.json`](copy.json) holds the bilingual titles and captions embedded in the images. Keep it consistent with [the product positioning guide](../../design/UX_WRITING.md) and the landing page. Captions say what the user gets and how to do it. Leave out how the images are made (sample data, the spreadsheet mockup, staging), setup conditions, and disclaimers. Setup conditions belong in the website's Getting started page and privacy notice. The root READMEs do not embed these images. Never claim more than the product does.

The tracked renderer is [`tools/product-content`](../../tools/product-content/README.md). It reads this copy file directly, renders both languages from production components with sample data over a staged desktop and a spreadsheet mockup, and writes 1920×1200 JPEGs. Nothing is published by default: `export.py` builds a tree under `build/product-content/export/` and only `export.py --apply` copies it into `assets/screenshots/` and `picky-day/public/images/`. The README there lists what is real, staged, and sample data, the Debug build and Chrome it needs, and the exact commands.

From the repository root:

```bash
node tools/product-content/sheets/capture.mjs
node tools/product-content/pwa/capture.mjs
tools/product-content/render.sh
python3 tools/product-content/export.py            # dry run, writes only under build/
python3 tools/product-content/export.py --apply    # after reviewing the rendered images
```

The renderer links an existing Debug build; it does not build or launch Picky or connect to a daemon. Keep the image dimensions at 1920×1200 when exporting JPEGs. Inspect both languages for wrapping and overlap before applying. Changing dimensions also requires updating the image metadata in `Landing.astro` and `src/route-middleware.ts`, as described in [the website runbook](../../runbook/picky-day.md).

If the renderer or a prerequisite is missing, fix the workflow rather than recreating the app interface in an image editor.
