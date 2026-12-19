# Hub guides

Hub → **Guides** shows step-by-step guides made of GIFs and screenshots. [Markdown guides](../../docs/guides/README.md) are the source for their copy and can be read directly as Markdown in the repository. The generated catalog and media ship in the app bundle, so the feed works offline and changes only with an app update.

| Path | Role |
|---|---|
| `docs/guides/<ko\|en>/<id>.md` | Canonical title, summary, level, date, reading order, captions, and media links. Paths are relative to the repository root. |
| `catalog.py` | Compiles paired Markdown sources into the app catalog. `--check` rejects stale JSON, invalid sources, or missing media. Every run also rejects a `README.md` index whose entry for a guide differs from that guide's title and summary, or that leaves a guide out. |
| `Sources/Guides/Levels/<Level>.swift` | Guide IDs, clips, and layers only they use. No duplicate titles or captions. |
| `Sources/Guides/GuideCatalog.swift` | Joins the levels into the feed. |
| `Sources/Guides/GuideCore.swift` | `GuideClip`, `GuideFrame`, media-only `GuideDefinition`, keycaps, and timeline helpers. |
| `Sources/Guides/GuideCopy.swift` | Text inside shared frames: spoken requests, replies, typed input. |
| `Sources/Stage/` | Staged desktop, mock data, and the Hub fixture, copied from the README promo renderer (`build/promo`). `StageLayers.renderHub` renders a Hub page; `DesktopState.windows/belowHUD/aboveHUD/top` place extra layers. |
| `Sources/Blog/`, `blog/` | Stills for picky.day posts and the phone copy they use; see [Blog stills](#blog-stills). Not guide media. |
| `pwa/` | Legacy headless Chrome capture of the phone web app in demo mode. No current guide uses it; the phone guide's question scene comes from `tools/product-content`. |
| `preview.py` | Writes `build/hub-guides/preview.html` for review. |
| `Picky/Resources/hub-guides.json` | Generated from Markdown by `catalog.py`. Do not edit by hand. |
| `Picky/Resources/HubGuides/` | Generated media, `guide-<id>-<step>-<ko\|en>.gif\|png`, plus `native-guide-<id>-<step>-<ko\|en>.png` stills from `tools/product-content`. |
| `tools/product-content/guide-scenes.json` | Maps the guide steps marked `.native` below to their scenes. |

The review workflow (propose, check behavior, render, self-review, user review, commit) is in [runbook/hub-guides.md](../../runbook/hub-guides.md).

## Native stills

Six guides use approved static scenes rendered by [`tools/product-content`](../product-content/README.md) (production components with sample data, an optional spreadsheet mockup backdrop and a phone bezel): `voice`, `quick-input`, `ink-mark`, `pickle`, `results`, and step 3 of `phone-access`. In `Levels/` those steps are `.native` (no clip). The catalog names them `native-guide-<id>-<step>-<lang>.png`. This renderer never redraws, overwrites, or deletes those files: a full run only removes `guide-*` files, and a native step fails the run if its file is missing. Steps 1 and 2 of `phone-access` stay here, as Hub views. To change a native scene, edit `tools/product-content`, then export it. To change a guide's text, edit `docs/guides` as usual.

`--validate-catalog` checks the catalog names for native steps too, so a guide cannot silently move between the two renderers: change `.native` in `Levels/` and `guide-scenes.json` together.

## What is real and what is staged

Picky surfaces are production SwiftUI components rendered offscreen with mock data and `FakePickyAgentClient`: the Dock, conversation card, screen annotations, cursor reply bubble, activity chips, Quick Input, and capture border. The wallpaper, menu bar, browser window, landing page, macOS pointer, and keycaps are staged. The cursor mascot and voice prompt bubble are private views in `BlueCursorView`, so the stage redraws them with the same assets, colors, and sizes. The `github-pr` guide feeds the production GitHub card, PR badge, and popover the same summaries the Host sends, built with `PickyTests/PickyGithubPullRequestFixtures.swift` (compiled into the renderer); the popover is drawn in `AdvPopoverFrame` because a native popover cannot render offscreen. The `background-work` guide renders the Hub Conversation page from a Hub fixture of its own and gives the handed-off Pickle's card a session through `PickyTests/PickyProjectionEventFixtures.swift` (also compiled into the renderer). In the `rewind` guide the picker content and the undo row are production views; the card menu and the sheet's surface are staged, as in the other card-menu guides.

The inbox, connector, calendar, meeting, memory, and review guides feed production stores and views what the Host would answer (`Levels/FeatureFixtures.swift` and each guide's level file). Three things there are staged: the meeting hand-off confirmation is drawn as its own floating panel beside the card, where the app opens it; the review window's send sheet, a native sheet that cannot render offscreen, is its production content on a sheet surface below the window's title bar; and the calendar opens its detail panel through `PickyHubCronCalendarView(initialSelection:)`, the state a click sets. The calendar renders in an offscreen window that is never shown (`StageLayers.render(inWindow:)`) so the week scrolls to its first hour; that window reports itself key and main, so its switches and selected segment draw as in the front window.

The renderer also draws these itself, from the app's strings and design tokens: the card's ⋯ menu (`AdvMacMenu`) and the Dock row's context menu (`IntermediateDockMenu`), which SwiftUI cannot render offscreen; the popover surface behind detached popover content (`BeginnerPopoverSurface`); the macOS notification banner (`BeginnerNotificationBanner`); the screen-context notice capsule and the Clear annotations button (`StarterExtras.swift`, private views in the app); the Finder, terminal, editor, Safari, Notes, and Chrome windows; and the app-control ring ripple and settings group header. Some Hub page tops are recomposed from production parts because the page reads view-local state or a live store: the Integrations page's services section (`IntermediateConnectors.ConnectorsPage`, which counts the connected GitHub as the page does, and ends with the MCP servers heading that follows on the production page), the Calendar page header with its Refresh button (`CalStage.render`), and the MCP servers section (`AdvHub.renderMcpPage`). A Hub page cannot be scrolled offscreen, so a scrolled page (the Dashboard in `hub-tour`, Plugins in `plugins` step 3, Integrations in `connect-services` step 3) is the production page with its content moved up under a still sidebar. Package update and duplicate checks are answered by the stage client with nothing to update, so the Plugins page shows the state it settles on.

The `vault` guide feeds the production Vault page, its dialogs, the notice card, and the question in the conversation what the Host would answer. The Add dialog keeps its fields in view-local state, so the renderer mounts the Hub in an offscreen window and types into the real fields (`GuideInput` in `Levels/FeatureFixtures.swift`). The Chrome step of `app-control` shows the production auto-allow card without Chrome's own permission dialog. In `follow-up-steer`, a click cannot reach the composer's view-local state offscreen, so the opened scheduled bar is the production panel and bar composed over the card, and the row's hover toolbar, a private view, is a staged copy (`ScheduledRowToolbarCopy`).

Frames are static renders. Hover, real transition timing, and material/vibrancy can differ from the running app. The first row of the Hub sidebar's footer follows the displays attached to the Mac (Hide Dock with one, Dock Display Control with more); the renderer pins it to one display through `PickyHubDockControl.connectedScreens`, so guide images do not change with the monitors plugged in while rendering. The Dashboard greets by the hour, so the renderer sets `PickyHubDashboardPresentation.greetingClock` to the 2:14 PM the stage's menu bar shows. One thing still follows the clock of the render: relative times read against the moment a layer renders, so a dock row or rewind entry drawn more than half a minute after the renderer starts reads "1 minute ago" instead of "just now". Keep a committed image whose only difference is such a time.

Scenes that frame the Hub derive their camera, scroll offsets, and points inside centered dialogs from `PickyHubTheme.Layout.defaultWindowSize` (`AdvancedGuides.hubPageCamera`, `StarterGuides.hubCamera`), so a change to the Hub's default size moves them with it; points inside the page are measured from the window's top-left.

The desktop and phone backdrops use the approved Aqua-deep-2 wallpaper in `StageWallpaper`: `#5699F3 → #3E7EEE → #2563EB`, from top-left to bottom-right. The dark end keeps Picky Action Blue; the blurred ellipses soften the transition. The local, untracked README renderer (`build/promo/src/PromoCompositor.swift`) uses the same wallpaper for both the desktop and outer backdrop. Re-render both languages when changing it.

## Edit copy without rendering

Edit both `docs/guides/ko/<id>.md` and `docs/guides/en/<id>.md`, then run from the repository root:

```bash
python3 tools/hub-guides/catalog.py
python3 tools/hub-guides/catalog.py --check
python3 -m unittest discover -s scripts/tests -p 'test_hub_guide_markdown.py'
```

No Xcode build or GIF generation is needed for title, summary, or caption edits. Text inside an image is still defined by the Swift stage and needs a re-render. Each language's `README.md` index repeats every guide's title and summary as `- [title](id.md): summary`; `catalog.py` fails until the index matches, so update it in the same edit.

### Markdown format

```markdown
---
id: voice
kind: guide
level: starter
publishedOn: 2026-10-12
order: 1
---

# Ask by voice

Ask out loud about what is on screen.

## 1

Hold the Push to Talk shortcut and talk.

![Ask by voice (1)](../../../Picky/Resources/HubGuides/guide-voice-1-en.gif)
```

Keep metadata identical across languages. `order` is a unique positive reading-order number; `level` is `starter`, `beginner`, `intermediate`, or `advanced` (omit it for an `update`). The body is intentionally small: one title, a plain-text summary, numbered `## 1`, `## 2` steps, one plain-text caption and one local GIF/PNG per step. This is not MDX or an arbitrary Markdown-to-SwiftUI renderer. JSX, embedded HTML, and rich-text formatting in app captions are not supported. Media links point to the existing resources, so images are not duplicated in docs.

## Re-render

Needs Xcode 27.1, `ffmpeg`, and a Debug build in `~/Library/Caches/Picky/AgentDD` that is newer than every `Picky/**/*.swift` file (the script checks this). Build first if needed:

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" build

tools/hub-guides/render-hub-guides.sh --validate-catalog # compile/check clips, no rendering
tools/hub-guides/render-hub-guides.sh          # ko and en
GUIDE_ONLY=pickle tools/hub-guides/render-hub-guides.sh ko

```

The phone guide needs no PWA capture here. The script does not run `xcodebuild`, launch Picky, or connect to a daemon. It gives the renderer the guide language's region (`-AppleLocale ko_KR` or `en_US`), so views that format with the system locale read the same on any Mac. Intermediate layers and frames go to `build/hub-guides/<lang>/`; check a single frame there before committing a long GIF. A full run deletes and rewrites that language's `guide-*` files (never `native-guide-*`); `GUIDE_ONLY` rewrites only the listed guides.

Phone frames use the [iPhone 18 Pro specifications](https://www.apple.com/iphone-18-pro/specs/): a 71.9×150 mm body and a 1206×2622-pixel display at 460 ppi (402×874 points at 3x). The staged status bar and home indicator reserve 62 and 34 points, leaving a 402×778 web viewport. `PhoneFrame.height` is the outer device height; keep paired phones at the same height and top edge. Chrome captures must be regenerated when these dimensions change. Corners and system chrome are approximations, not an iOS simulator capture.

## Blog stills

A picky.day post can get its own stills from this renderer, with the post's own sample data, instead of reusing guide media. `Sources/Blog/` holds one file per post; `GUIDE_BLOG=<slug>` renders that post's stills and writes no guide media. Stills are PNGs, so `ffmpeg` is not needed.

```bash
# The phone scene: the production phone web app with the post's sample conversation.
PICKY_PRODUCT_CONTENT_OUT="$PWD/build/blog-shots/picky-vs-cloud-agents" \
  node tools/product-content/pwa/capture.mjs --copy=tools/hub-guides/blog/picky-vs-cloud-agents.pwa.json
GUIDE_BLOG=picky-vs-cloud-agents GUIDE_BLOG_PWA_DIR="$PWD/build/blog-shots/picky-vs-cloud-agents/pwa" \
  tools/hub-guides/render-hub-guides.sh
cp build/hub-guides/{ko,en}/blog/picky-vs-cloud-agents/*.png picky-day/public/images/blog/picky-vs-cloud-agents/
```

Files are named `<scene>-<lang>.png` (1440×900). Without `GUIDE_BLOG_PWA_DIR` the phone still is skipped. `Sources/Blog/BlogCloudAgents.swift` (the "Picky vs Grok Bot, Muse, and dots" post) stages an invented store's ad manager in Chrome, a report note, and a report document; the operated-window border and tag, the activity chip, the Stop pill, the Dock, the Vault notice card, and the Hub Inbox are the production views the guides use. Numbers in them are sample data, kept consistent across the stills and the phone copy.

To add a post, add a file beside it with a `slug`, `prepare()`, `renderLayers(hub:)`, and `render(to:)`, and name it where `GuideMain.swift` reads `GUIDE_BLOG`.

## Adding a guide

1. Check the behavior in `docs/user-manual.md` and the code. Captions must describe what the app does now. Name shortcuts as the setting plus its default (for example "the Push to Talk shortcut (Control + Option by default)") because users can change them.
2. Add paired Markdown files and links in `docs/guides/<ko|en>/README.md`.
3. Render layers the guide needs in its level's `renderLayers(hub:)`. A view that loads after it appears (a store that answers a selection, a list that refreshes when shown, a Hub dialog that has to be gone before the next layer) renders in `GuideFeatureFixtures.prepare` instead, which runs before that synchronous pass and can wait. Add a `GuideClip` to the level enum. A clip with `stillTime` becomes a PNG; otherwise a looping GIF of `duration` seconds at 15 fps. Keep GIFs under about 8 seconds.
4. Add the media-only guide definition to the level's `all` and render. The renderer verifies IDs, step counts, and media names against the Markdown-generated catalog before replacing media.
5. Run `catalog.py --check` and `PickyHubGuideCatalogTests`. These verify source/catalog agreement, full app decoding, and every media file in the bundle.

Keep the frame 960×600 (16:10), which the Hub viewer and cards assume (`PickyHubGuideViewerDialog.mediaAspectRatio`). Watch the bundle size reported per file.

If other `xcodebuild` runs keep the shared DerivedData busy, render from a frozen copy and unregister it afterwards:

```bash
SNAP="$(mktemp -d /private/tmp/PickyGuideDD.XXXXXX)"
mkdir -p "$SNAP/Build/Products" && cp -cR "$HOME/Library/Caches/Picky/AgentDD/Build/Products/Debug" "$SNAP/Build/Products/"
PICKY_DERIVED_DATA_PATH="$SNAP" GUIDE_ALLOW_STALE=1 tools/hub-guides/render-hub-guides.sh
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u -R "$SNAP"; rm -rf "$SNAP"
```

Copy only while no build is running, and check that the copy matches your checkout.
