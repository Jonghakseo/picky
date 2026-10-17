# README and landing screenshots

The English and Korean JPEGs show production Picky components rendered with mock data, composited over a staged desktop. They illustrate the product; they are not recordings of live work. The landing page uses copies of images 01 through 05 under `picky-day/public/images/` and `picky-day/public/images/ko/`.

## Copy source

[`copy.json`](copy.json) holds the bilingual titles and captions embedded in the images. Keep it consistent with [the product positioning guide](../../design/UX_WRITING.md), the README captions, and the landing page. Voice and screen context remain subject to permissions and settings. Local execution does not imply offline models, and phone access requires a configured connection and an awake Mac with Picky running.

The existing local renderer is under `build/promo/`, which is not tracked. `src/PromoScenes.swift` reads this copy file through `PROMO_COPY`. Its cached `out/layers/` and `out-en/layers/` contain the production UI renders; `out/pwa/` and `out-en/pwa/` contain the phone demo captures. A copy-only refresh reuses those layers and changes the surrounding promotional text. It does not validate current app behavior or redraw the Picky UI.

From the repository root, with that renderer and its cached layers present:

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export PICKY_DERIVED_DATA_PATH="$HOME/Library/Caches/Picky/AgentDD"
export PROMO_COPY="$PWD/assets/screenshots/copy.json"
PROMO_LANG=ko build/promo/render-promo.sh build/promo/out stills
PROMO_LANG=en build/promo/render-promo.sh build/promo/out-en stills
```

The compositor links an existing Debug build; it does not build or launch Picky or connect to a daemon. Keep the image dimensions at 1920×1200 when exporting JPEGs. Inspect both languages for wrapping and overlap, then refresh the site copies. Changing dimensions also requires updating the image metadata in `Landing.astro` and `src/route-middleware.ts`, as described in [the website runbook](../../runbook/picky-day.md).

If the local renderer or its layers are missing, restore the production render workflow rather than recreating the app interface in an image editor.
