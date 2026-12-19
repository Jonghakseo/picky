# Product content renderer

Renders the landing and Hub guide images from production Picky components. The same scenes feed three places:

| Output | Source of the words | Lands in |
|---|---|---|
| 11 JPEGs per language (1920×1200) | `assets/screenshots/copy.json` | `assets/screenshots/<lang>/`, and the eight the landing uses in `picky-day/public/images/` |
| 6 guides' stills (24 PNGs) | `docs/guides/<lang>/<id>.md` captions; scenes in [`guide-scenes.json`](guide-scenes.json) | `Picky/Resources/HubGuides/native-guide-<id>-<step>-<lang>.png` |
| Hub pages with the new guides | production Hub | `build/product-content/<lang>/layers/` (review only) |

Everything generated stays under `build/product-content/` (git-ignored, or `$PICKY_PRODUCT_CONTENT_OUT`). Nothing here edits `Picky/`, `assets/`, `docs/` or `picky-day/` until you run `export.py --apply`. No step launches Picky, connects to a daemon, publishes, or commits.

## What is real and what is staged

- **Production:** Dock, conversation card, review window, the card’s bottom terminal panel, Quick Input, annotations, cursor answer bubbles, report window, Hub pages, and the phone PWA. The private cursor mascot and voice bubble are cut verbatim out of `Picky/Overlay/BlueCursorView.swift` by `prepare-native.py`, which stops if their signatures move. The PWA is built from `agentd/web` with `src/demo/fixtures.ts` (data) replaced at build time, and the demo's one git answer changed to "not a git repository", since the quotes folder is no repository.
- **Sample data:** every conversation, quote, note, file list, sales row and the 3 PM photographer meeting. The scenes are static states, not a recording of a model run. They prove nothing about response quality, timing, or file moves.
- **Sample repository:** the review and terminal scenes read a throwaway git repository with an uncommitted fix. `render.sh` creates it with [`dev-repo.sh`](dev-repo.sh) at `/Users/Shared/shop`, whose path shows in the terminal header, and removes it afterwards. `PICKY_PRODUCT_CONTENT_DEV_REPO` picks another path; the script refuses any folder it did not create.
- **Staged:** wallpaper, document windows, browser frame, macOS pointer, phone bezel, keycaps, the spreadsheet, and the terminal text (fed to SwiftTerm through a process host that never starts a shell).
- **Spreadsheet:** a fictional HTML/CSS mockup in [`sheets/`](sheets/) of a Google Sheets-style screen, as requested for the primary example. It is not Google Sheets and uses no Google service or account. Its ledger, per-client sums and pivot are asserted at capture time. The Insert → Pivot table path follows [Google's pivot table guide](https://support.google.com/docs/answer/1272900?hl=en).
- Material, vibrancy and glyph rendering of an offscreen host can differ from a live window. Click, IME, scroll, permissions and remote connection are not exercised.

## Prerequisites

Xcode 27.1, a Debug build in the shared DerivedData (`~/Library/Caches/Picky/AgentDD`, or `PICKY_DERIVED_DATA_PATH`) newer than every `Picky/**/*.swift`, installed Google Chrome (`PICKY_CHROME_PATH` to override), Node with `agentd` dependencies (`pnpm --dir agentd install`), and `sips` (macOS). `render.sh` never creates DerivedData and stops if an `xcodebuild` is using it. Its temporary app bundle is unregistered with `lsregister -u -R` and deleted on exit. Build first only if needed:

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" build
```

## Regenerate

From the repository root:

```bash
node tools/product-content/sheets/capture.mjs      # spreadsheet mockup, asserts the sums
node tools/product-content/pwa/capture.mjs         # real PWA with demo fixture data (ko, en)
tools/product-content/render.sh                    # layers, frames, screenshots, guide stills (ko, en)
python3 tools/product-content/export.py            # JPEG/PNG export tree plus checks, still not applied
python3 tools/product-content/export.py --apply    # copy into the repository after you reviewed the images
python3 tools/hub-guides/catalog.py --check        # catalog and media agree
tools/hub-guides/render-hub-guides.sh --validate-catalog   # clips and native steps match the catalog
```

`render.sh --hub-only` redraws only the Hub guide pages from earlier frames. `render.sh --skip-dev` leaves out the coding scenes (09-review, 10-projects, 11-terminal); export after it with `export.py --keep-missing`, which keeps the committed JPEGs for scenes that were not rendered. Those scenes' review window and git chip read the sample repository through the Host's repository queries. The renderer starts no Host: [`swift/DevRepositoryQueries.swift`](swift/DevRepositoryQueries.swift) runs each query through [`node/repository-answer.mts`](node/repository-answer.mts), which calls the Host's own `queryRepository` and serializer with `agentd`'s `tsx`, so the answers are the ones the app would get. `agentd` dependencies must be installed. Review `build/product-content/<lang>/screenshots/*.png`, `.../frames/*.png`, and `.../layers/hub-guides.png` before `--apply`.

`pwa/capture.mjs --copy=<file.json>` captures the same two phone screens with another sample conversation of the same shape (`{ ko, en }`), for a blog post's own stills; with `PICKY_PRODUCT_CONTENT_OUT` set it writes elsewhere and leaves the landing captures alone. `tools/hub-guides/README.md` "Blog stills" shows the use.

Both captures use a throwaway Chrome profile. The sheet mockup loads only local files; the PWA capture serves from `127.0.0.1` and fails every non-local request. Both leave their manifests (`sheets/manifest.json`, `pwa/manifest.json`) with the checks that ran, and `render.sh` writes `render-provenance.json` with the source and Debug module hashes.

## Change something

| To change | Edit | Then |
|---|---|---|
| Words inside an image | `assets/screenshots/copy.json` (keep it consistent with `design/UX_WRITING.md` and the landing page) | `render.sh`, `export.py` |
| A guide's title or caption | `docs/guides/<lang>/<id>.md`, then `python3 tools/hub-guides/catalog.py` | no render needed |
| Which scene a guide step shows | `guide-scenes.json`, and `.native` in `tools/hub-guides/Sources/Guides/Levels/` | `render.sh`, `export.py`, `--validate-catalog` |
| Sample conversations, the dock, sales rows | `swift/ContentFixtures.swift`, `sheets/data.js` | recapture the sheet, then `render.sh` |
| Scene layout and poster composition | `swift/NativeContentRenderer.swift` | `render.sh` |
| The picky.day blog animation `blog-ask` (voice question, then the answer and numbered card on the sheet) | `ContentRenderer.renderBlogAskSequence` | `render.sh` writes `<lang>/blog-ask/frame-NNN.png` at 12 fps; turn them into `picky-day/public/images/blog/mac-ai-apps-that-see-your-screen/picky-ask-<lang>.gif` with `ffmpeg -framerate 12 -i frame-%03d.png` plus a palette pass, 1200 px wide, under 1.5 MB |
| The picky.day blog scene `report-background` (month-end report Pickle in the Dock) | `ContentReportNotes` and `ContentFixtures.reportDockSessions` | `render.sh`, then copy `<lang>/frames/report-background.png` to `picky-day/public/images/blog/picky-vs-chatgpt-desktop/report-background-<lang>.png` (`export.py` does not export it) |
| Coding scenes (09-review, 10-projects, 11-terminal) and their sample repository | `swift/DevContentScenes.swift`, `swift/DevRepositoryQueries.swift`, `node/repository-answer.mts`, `dev-repo.sh` | `render.sh`, `export.py` |
| Wallpaper, desktop chrome | `tools/hub-guides/Sources/Stage/` (the compositor adapter is generated) | `render.sh` and a hub-guides render |

Guides keep their ids, levels and order. Steps 1 and 2 of `phone-access` remain Hub views from `tools/hub-guides`; step 3 is the phone question scene. Old `guide-*` clips for the six guides were removed, so a full `render-hub-guides.sh` run can no longer bring back the earlier images, and it leaves `native-guide-*` untouched.

Keep JPEGs at 1920×1200. A different size also changes the metadata in `picky-day/src/components/Landing.astro` and `src/route-middleware.ts` (see `runbook/picky-day.md`). The site build and checks (`pnpm check`) belong to that runbook, not to this tool.
