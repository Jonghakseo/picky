# Hub guides

Hub → **Guides & Updates** shows step-by-step guides made of GIFs and screenshots. They ship in the app bundle, so the feed works offline and changes only with an app update.

| Path | Role |
|---|---|
| `Sources/Guides/Levels/<Level>.swift` | Guides of one level (starter, beginner, intermediate, advanced): definitions, captions (ko/en), clips, and layers only they use. Catalog order inside a level is the reading order. |
| `Sources/Guides/GuideCatalog.swift` | Joins the levels into the feed. |
| `Sources/Guides/GuideCore.swift` | `GuideClip`, `GuideFrame`, `GuideDefinition`, keycaps, and timeline helpers. |
| `Sources/Guides/GuideCopy.swift` | Text inside shared frames: spoken requests, replies, typed input. |
| `Sources/Stage/` | Staged desktop, mock data, and the Hub fixture, copied from the README promo renderer (`build/promo`). `StageLayers.renderHub` renders a Hub page; `DesktopState.windows/belowHUD/aboveHUD/top` place extra layers. |
| `pwa/` | Headless Chrome capture of the phone web app in demo mode. |
| `preview.py` | Writes `build/hub-guides/preview.html` for review. |
| `Picky/Resources/hub-guides.json` | Generated catalog. Do not edit by hand. |
| `Picky/Resources/HubGuides/` | Generated media, `guide-<id>-<step>-<ko\|en>.gif\|png`. |

The review workflow (propose, check behavior, render, self-review, user review, commit) is in [runbook/hub-guides.md](../../runbook/hub-guides.md).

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

# Phone web app captures for phone guides (once per language)
node agentd/web/build.mjs --out /private/tmp/picky-guides-web
node tools/hub-guides/pwa/pwa-shots.mjs /private/tmp/picky-guides-web build/hub-guides/pwa/ko
PWA_LANG=en PWA_MAP=tools/hub-guides/pwa/pwa-demo-en.json \
  node tools/hub-guides/pwa/pwa-shots.mjs /private/tmp/picky-guides-web build/hub-guides/pwa/en
```

The script does not run `xcodebuild`, launch Picky, or connect to a daemon. Intermediate layers and frames go to `build/hub-guides/<lang>/`; check a single frame there before committing a long GIF. A full run deletes and rewrites that language's `guide-*` files; `GUIDE_ONLY` rewrites only the listed guides.

## Adding a guide

1. Check the behavior in `docs/user-manual.md` and the code. Captions must describe what the app does now. Name shortcuts as the setting plus its default (for example "the Push-to-Talk shortcut (Control + Option by default)") because users can change them.
2. Render layers the guide needs in its level's `renderLayers(hub:)`.
3. Add a `GuideClip` to the level enum. A clip with `stillTime` becomes a PNG; otherwise a looping GIF of `duration` seconds at 15 fps. Keep GIFs under about 8 seconds.
4. Add the guide to the level's `all` and render.
5. Run `PickyHubGuideCatalogTests`. It fails when the shipped JSON does not decode in full or names a file missing from the bundle.

Keep the frame 960×600 (16:10), which the Hub viewer and cards assume (`PickyHubGuideViewerDialog.mediaAspectRatio`). Watch the bundle size reported per file.

If other `xcodebuild` runs keep the shared DerivedData busy, render from a frozen copy and unregister it afterwards:

```bash
SNAP="$(mktemp -d /private/tmp/PickyGuideDD.XXXXXX)"
mkdir -p "$SNAP/Build/Products" && cp -cR /private/tmp/PickyAgentDD/Build/Products/Debug "$SNAP/Build/Products/"
PICKY_DERIVED_DATA_PATH="$SNAP" GUIDE_ALLOW_STALE=1 tools/hub-guides/render-hub-guides.sh
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u -R "$SNAP"; rm -rf "$SNAP"
```

Copy only while no build is running, and check that the copy matches your checkout.
