# Hub guides

Hub → **Guides & Updates** shows step-by-step guides made of GIFs and screenshots. They ship in the app bundle, so the feed works offline and changes only with an app update.

| Path | Role |
|---|---|
| `Sources/Guides/GuideCatalog.swift` | Guide list: id, title, summary, date, steps and their captions (ko/en). Single source for the feed. |
| `Sources/Guides/GuideClips.swift` | Timeline for each step on the staged desktop, plus the keycap overlay. |
| `Sources/Guides/GuideCopy.swift` | Text inside the frames: spoken requests, replies, typed input. |
| `Sources/Stage/` | Staged desktop and mock data, copied from the README promo renderer (`build/promo`). |
| `Picky/Resources/hub-guides.json` | Generated catalog. Do not edit by hand. |
| `Picky/Resources/HubGuides/` | Generated media, `guide-<id>-<step>-<ko\|en>.gif\|png`. |

## What is real and what is staged

Picky surfaces are production SwiftUI components rendered offscreen with mock data and `FakePickyAgentClient`: the Dock, conversation card, screen annotations, cursor reply bubble, activity chips, Quick Input, and capture border. The wallpaper, menu bar, browser window, landing page, macOS pointer, and keycaps are staged. The cursor mascot and voice prompt bubble are private views in `BlueCursorView`, so the stage redraws them with the same assets, colors, and sizes.

Frames are static renders. Hover, real transition timing, and material/vibrancy can differ from the running app.

## Re-render

Needs Xcode 16.3, `ffmpeg`, and a Debug build in `/private/tmp/PickyAgentDD` that is newer than every `Picky/**/*.swift` file (the script checks this). Build first if needed:

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  xcodebuild -project Picky.xcodeproj -scheme Picky \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath /private/tmp/PickyAgentDD build

tools/hub-guides/render-hub-guides.sh          # ko and en
GUIDE_ONLY=pickle tools/hub-guides/render-hub-guides.sh ko
```

The script does not run `xcodebuild`, launch Picky, or connect to a daemon. Intermediate layers and frames go to `build/hub-guides/<lang>/`; check a single frame there before committing a long GIF. A full run deletes and rewrites that language's `guide-*` files; `GUIDE_ONLY` rewrites only the listed guides.

## Adding a guide

1. Check the behavior in `docs/user-manual.md` and the code. Captions must describe what the app does now. Name shortcuts as the setting plus its default (for example "the Push-to-Talk shortcut (Control + Option by default)") because users can change them.
2. Add any new frame text to `GuideCopy` and its layers to `StageLayerSet.renderAll()`.
3. Add a `GuideClip` to `GuideClips`. A clip with `stillTime` becomes a PNG; otherwise a looping GIF of `duration` seconds at 15 fps. Keep GIFs under about 8 seconds.
4. Add the guide to `GuideCatalog.guides` and render.
5. Run `PickyHubGuideCatalogTests`. It fails when the shipped JSON does not decode in full or names a file missing from the bundle.

Keep the frame 960×600 (16:10), which the Hub viewer and cards assume (`PickyHubGuideViewerDialog.mediaAspectRatio`). Watch the bundle size reported per file.
