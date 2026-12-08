# HUD Performance Profiling Playbook

Use this when the Picky HUD (conversation card, dock, composer) feels laggy
on activation, during streaming, or under any user-visible interaction. The
workflow is "measure before you fix" — fixing without measurement on a
SwiftUI/AppKit hybrid view tree consistently picks the wrong target.

This playbook is a faithful write-up of how the 2026-05 HUD-lag investigation
was done. The same steps work for any future symptom.

## Available instrumentation

### End-user feedback summary

`Picky/HUD/PickyHUDOpenPerformanceTracker.swift` measures the individual
Pickle dock-icon path from click through three distinct milestones: SwiftUI
card mount, initial bottom-pin geometry becoming interactive, and the outer
panel settling after any intentional deferred shrink. Each open receives an
internal attempt token so late callbacks from a close/reopen of the same
session cannot complete the newer attempt.

It emits one notice-level, scalar-only `latency` OSLog record per completed
open in Release and Debug builds. The feedback diagnostics bundle already
collects recent Picky OSLog entries, so reports can include fields such as
`cardMountedMs`, `interactiveMs`, `postMountInteractiveMs`, `panelSettledMs`,
`panelSettleAfterInteractiveMs`, `panelResizeMs`, `messageCount`, and
`wasUnread` without including a session ID, title, message text, or path.
`panelSettledMs` intentionally includes the HUD's animation/deferred-shrink
policy and must not be interpreted as main-thread work; `interactiveMs` is the
primary user-perceived readiness metric.

This summary localizes whether the delay is before card mount, during initial
bottom-pin layout, or only panel settling, but it intentionally does not
replace Instruments: individual SwiftUI body, AppKit lifecycle, and markdown
measurement costs remain Debug-only signposts.

### Local Instruments detail

`Picky/Feedback/PickyPerf.swift` exposes a thin `OSSignposter` wrapper:

```swift
PickyPerf.interval("name") { ... work ... }   // timed interval
PickyPerf.event("name")                       // one-shot marker
```

- Subsystem: `com.jonghakseo.picky`
- Category: `hud-perf`
- Release builds compile the calls down to a direct closure invocation
  with no signpost emission (see the `#if DEBUG` gate). Debug builds emit
  standard `os_signpost` markers visible in Instruments and `log stream`.

You may add or remove signposts freely while investigating — they cost
nothing in Release.

### Main-thread stall stacks

When the main thread stays busy in one run-loop pass for at least a
second, `Picky/Watchdog/PickyMainThreadStackSampler.swift` writes
`~/Library/Application Support/Picky/Logs/stall-*.txt` after the stall
ends. Starting 0.2 s into the stall, it reads main's stack in-process
every 0.2 s (`Picky/Watchdog/PickyThreadBacktrace.c`), groups identical
stacks, and lists the binary images for `atos`. Debug builds show Swift
symbols directly; Release frames need `atos` with the listed base
address. The newest 20 reports are kept.

The `spin-*.txt` files beside them come from `/usr/bin/sample`, started
at the 2 s soft-stall edge. A stall that ends within about a second
after that leaves only the idle aftermath in the spin file
(`stallOutlastedCapture: false`). Read the matching `stall-*.txt`
first. On 2026-10-28 the spin file for a 3 s stall had no Picky frames;
the cause, an AX tree walk on main, was found only by matching
unified-log timestamps.

## Where to plant signposts

Pick the smallest unit that brackets the suspected hot work, not the whole
view body. The 2026-05 round measured:

- `conversation_card_body`, `conversation_list_body` (events) — SwiftUI body
  re-evaluation count. Plant as `let _ = PickyPerf.event(...)` at the top
  of `var body`.
- `agent_bubble_make_nsview`, `agent_bubble_update_nsview` (events) —
  `NSViewRepresentable` lifecycle counts. Reveals whether SwiftUI is
  reusing or recreating bubbles. Same pair for `user_bubble_*`.
- `bubble_configure`, `render_blocks`, `rebuild_block_views`,
  `bubble_measured_size` (intervals) — wrap the bodies of the matching
  methods on `PickyBubbleMarkdownContentView`.

Add the signposts, build Debug, exercise the scenario, then remove or keep
the call sites as the cleanup commit dictates. Keeping signposts on a
function you actively care about is fine — the runtime cost is zero.

## Capturing in Instruments

> **Needs explicit permission before you run it.** `./scripts/run-dev-signed-app.sh`
> quits every running `Picky` process (AppleScript quit for the dev bundle ID,
> then `killall Picky` by process name, so a release Picky is hit too) and
> then relaunches the Debug build. Only run it when the user has explicitly
> asked you to restart the app. Without that permission, do not run it; use
> one of the alternatives below.

```bash
./scripts/run-dev-signed-app.sh   # only with explicit permission; restarts Picky
open -a Instruments
```

The `PickyPerf` signposts below exist only in Debug builds. A running Release
build can still be profiled, but it will not emit those signposts. Without
permission to restart:

- If the running app is already a Debug build, attach Instruments to that
  process without relaunching it.
- Read the `latency` OSLog summary that Release and Debug builds already emit
  per Pickle open (`PickyHUDOpenPerformanceTracker`):
  `log show --last 10m --info --predicate 'subsystem == "com.jonghakseo.picky" && category == "latency"'`.
- Measure in a disposable process instead of the user's app, as
  [`hub-focus-perf.md`](hub-focus-perf.md) does for the Hub.
- Ask the user to restart the app, or to run the script themselves, when
  signposts are the only way to answer the question.

For an existing Debug process, or after an explicitly permitted restart:

1. Template: **Logging** (or empty document with `+` → **os_signpost**).
2. Attach to the running `Picky` process.
3. Record (⏺) → exercise the scenario → stop (⏹). 5–10 seconds is enough.
4. In the bottom detail pane, group/filter by subsystem
   `com.jonghakseo.picky` and category `hud-perf`.
5. Switch the detail-pane mode to **Summary: Name** (or whatever Instruments
   calls the per-name aggregation in the version you have) to see Count,
   Duration sum, Avg, Min, Max, Std Dev per signpost name.

The aggregated view is what makes the bottleneck obvious. Raw timeline
view is harder to read for >100 events.

## Capturing with `log stream` (lightweight alternative)

For a quick count-only check without launching Instruments:

```bash
log stream \
  --predicate 'subsystem == "com.jonghakseo.picky" && category == "hud-perf"' \
  --info --debug --style compact
```

Exercise the scenario in another window, `Ctrl-C`, then count by name:

```bash
log show --last 10s \
  --predicate 'subsystem == "com.jonghakseo.picky" && category == "hud-perf"' \
  --info --debug \
  | grep -oE '(name_a|name_b|name_c)' \
  | sort | uniq -c | sort -rn
```

`log stream` does not show interval durations directly — use Instruments
when timing matters, `log stream` when only call counts matter.

## Reading the results

Two columns matter when picking the next fix:

| You see | What it means | Likely next step |
|---|---|---|
| One interval dominates Duration sum | That function is the bottleneck regardless of how often it is called | Cache the result, memoize per identity, or short-circuit reentry |
| Interval count ≫ work units in the scenario | Some upstream signal triggers the work repeatedly per scenario step | Find the trigger (SwiftUI publish, AppKit layout cycle, event handler) and rate-limit at the source |
| Event count = N × visible items, N > 1 | View identity is being torn down per item per trigger | Look at `.id(...)` boundaries and `@ObservedObject` fan-out |
| Render/parse cost is small per call but call count is huge | Cost is in the call frame, not the body | Cache by input key (markdown, width, etc.) at the boundary |
| Interval duration is tiny but Std Dev is huge | Cold-start cost vs steady-state — first call is paying for setup | Pre-warm in onAppear / .task, or accept it once |

Never reason about "the slow part" without these numbers. The 2026-05 round
suspected cmark parsing was the hot path; profiling showed cmark was
<1% of HUD activation time and a layout-side `measuredSize` cache miss was
83%.

## Case study: 2026-05 HUD activation lag

**Symptom:** activating a Pickle with many message bubbles felt laggy.

**Pre-profile hypotheses (mostly wrong):**
- cmark markdown parsing is heavy → false, <1ms total
- `.id(activeSession.id)` tearing down the bubble tree → real but only ~28ms (8%)
- ViewModel fan-out → real but invisible at this layer

**Actual profile (one activation of a message-heavy Pickle):**

| Signpost | Count | Duration sum | Share |
|---|---|---|---|
| `bubble_measured_size` | 601 | 288.67 ms | **83%** |
| `bubble_configure` | 77 | 30.97 ms | 9% |
| `rebuild_block_views` | 38 | 28.44 ms | 8% |
| `render_blocks` | 38 | 0.67 ms | <1% |

**Read:**

- `bubble_configure` (77) ≫ `render_blocks` (38) → the C-1 short-circuit
  (`Picky/HUD/Conversation/Bubbles/PickyBubbleMarkdownContentView.swift`
  `lastMarkdown` guard) was working.
- `bubble_measured_size` count (601) ÷ unique bubble count (~38) ≈ 16 →
  AppKit's layout cycle requests `measuredSize` for the same view at the
  same width many times per pass. That's not avoidable from the caller
  side; it must be absorbed by a cache on the callee side.

**Fix:** a small width-keyed `(width, NSSize)` cache on both
`PickyBubbleMarkdownContentView` and the `PickyMarkdownBlockNSView` base
class, invalidated only when the block-view set or font scale actually
changes (commit `309fe9a4`). The per-width map matters because SwiftUI/AppKit
can alternate between a couple of near-identical widths during layout; a
single-slot cache would thrash. Expected post-fix `bubble_measured_size`
Duration sum: single-digit ms (one real measure per unique width;
remaining calls are cache hits at <1µs each).

**Lesson:** AppKit layout-cycle reentry is a common HUD-side bottleneck
because SwiftUI fan-out amplifies how often layout runs. Measure first,
cache the deterministic callee, only then chase ViewModel structure.

## Case study: 2026-08 repeated open of a long latest response

A later profile compared a small Pickle (88 ms card mount) with a Pickle that
contained one 2,856pt-high latest response (230 ms card mount, 425 ms average
main-thread microhang). Markdown parsing remained negligible. The long bubble's
text measurement cost about 114–120 ms in each of two initial layout passes and
accounted for 55% of sampled main-thread work.

The existing width map lived on each AppKit bubble instance, so closing and
reopening the card discarded it. `PickyBubbleMeasurementCache` adds a bounded
process-wide layer that stores aggregate and per-block sizes only. Its key uses
the full immutable markdown, exact effective width, font scale, and code-preview
policy. Never bucket or round the width independently: even an adjacent width
can cross a line-wrap boundary and produce a different height. Cache eviction
must always fall back to the original measurement path with identical output.

## Contract: typing re-renders only the composer

A keystroke in a Pickle composer may re-evaluate `composer_body` and
`ime_text_view_update`. It must not fan out to the conversation or the dock.
If `turn_card_body`, `conversation_list_body`, `hud_root_body`, or
`dock_rail_body` grows while you only type, something outside the composer
observes a value that typing changes, and each keystroke pays for the whole
HUD tree.

Two rules keep that true:

- No `@AppStorage` anywhere under `Picky/`. It invalidates its view on a
  write to *any* key in the same UserDefaults domain, not only its own key.
  Read defaults once into `@State` and write explicitly when an edit ends.
  `scripts/check-architecture-rules.js` enforces this
  (`--self-test=app-storage` for the guard alone).
- Keystroke-rate state is not persisted per keystroke.
  `PickySessionComposerDraftController` keeps typed drafts in memory, writes
  them once after typing pauses, and flushes on quit.

Check the contract against a Debug build with two measurements. First, the
same counts while you type into the composer for about 10 seconds:

```bash
log show --last 10s --signpost --style compact \
  --predicate 'subsystem == "com.jonghakseo.picky" AND category == "hud-perf"' \
  | grep -oE 'composer_body|turn_card_body|conversation_list_body|hud_root_body|dock_rail_body' \
  | sort | uniq -c | sort -rn
```

Second, the defaults-write probe. It fires the invalidation path that
isolates UserDefaults fan-out without any typing. Use the bundle identifier
of the running build (`com.jonghakseo.picky.dev` for dev-signed builds):

```bash
for i in $(seq 1 10); do defaults write com.jonghakseo.picky.dev PickyPerfProbeKey -int "$i"; sleep 0.8; done
defaults delete com.jonghakseo.picky.dev PickyPerfProbeKey
```

Then run the same `log show --last 8s` count. With an idle HUD the non-composer
counts should stay near their idle baseline. Before the 2026-09 fix, ten probe
writes produced 348 `turn_card_body` and 30 `hud_root_body` evaluations.

## Case study: 2026-09 composer typing latency

**Symptom:** typing into a Pickle composer lagged, most visibly with the
Korean input method.

**Evidence:** a 30 s `sample` while typing showed about 40% of main-thread
time in SwiftUI updates driven from `PickyIMENSTextView.keyDown`. Most of it
was `PickyTurnCardView.body`, where every collapsed chapter re-ran
`AttributedString(markdown:)` through the collapsed-chapter summary path
(`PickyFocusStackPriorChapterPresentation`, removed with the 2026-10 messenger
layout).
The Korean IME makes a synchronous XPC round trip per key and the run loop
drains SwiftUI observers while it waits, so the render cost lands inside the
keystroke.

**Root cause:** `PickyHUDView` held the utility panel height in
`@AppStorage`. The composer saved its draft to `UserDefaults.standard` on
every keystroke, and that unrelated write invalidated the HUD root.

**Fix:** `b55201060` moved the height to explicit persistence. The
follow-up added the architecture guard and debounced draft persistence
described above.

**Lesson:** when a local interaction is slow, count the body events of views
*outside* the interaction first. Fan-out from a shared notification source
does not show up as a slow function of its own.

## Case study: 2026-10 dock hover lag while Picky is inactive

**Symptom:** moving the pointer from one dock row to the next highlighted the
new row late, sometimes only after the pointer moved again.

**It was not a frame problem.** With Time Profiler and `os_signpost` attached
to the running Debug app, a row change re-evaluated one or two
`dock_row_body` bodies in under 1 ms, and the main thread was 15-30% busy
during the slow windows. The delay happened before SwiftUI saw the hover.

**Evidence (28 row changes each, keyboard idle):**

| Condition | Pixels changed within 600 ms | `dock_row_body` after entry |
|---|---:|---|
| Picky frontmost | 28/28, p50 47 ms, max 62 ms | all within 6 ms |
| Another app frontmost | 14/28 | 12 arrived 300+ ms late, mostly at the next pointer move; 1 never |

A standalone panel with the same window configuration isolated the cause.
With the process inactive, only a global `NSEvent` monitor whose mask includes
`.mouseMoved` broke `NSTrackingArea` enter delivery (3/28 on time with an empty
handler). Plain AppKit rows, SwiftUI rows, explicit `ignoresMouseEvents`
assignment, local monitors, drag-only global monitors, the ink capture's
active tap, and a listen-only `CGEventTap` all delivered 28/28 on time. The
same global monitor in an active app also delivered 28/28.

**Root cause:** `PickyHUDPanel` toggles `ignoresMouseEvents` so the transparent
reserve beside the dock passes clicks through. It observed pointer movement
with a global `.mouseMoved` monitor. `91ba8235b` added that monitor for the
minimized dock only; `f01e14a2e` extended click-through to the expanded dock
and kept the monitor installed whenever the panel is visible. The global
monitor also missed movement from the visible chrome into the transparent
reserve while Picky was inactive, because those events went to Picky's own
window; the local monitor saw nothing either since the panel does not accept
mouse-moved events.

**Fix:** `PickyHUDPointerMovementTap` observes the same movement through a
mouse-only listen-only session tap. In an app bundle without Accessibility or
Input Monitoring grants it created without a prompt and still received pointer
events. `checkGlobalPointerMonitorBoundary` in
`scripts/check-architecture-rules.js` rejects global monitors whose mask
includes mouse-moved events (`--self-test=global-pointer-monitor`).

**Tools:**

- `scripts/perf/hud-hover-latency-probe.swift` measures the running app from
  outside: it reads dock row frames through Accessibility, glides the cursor,
  samples row pixels, and writes per-trial `mach_absolute_time` values that
  align with an xctrace `time-info` `mabs-epoch`.
- `scripts/perf/pointer-hover-repro.swift` compares tracking-area delivery for
  `baseline`, `global-mouse-moved`, and `listen-tap` in an inactive or active
  accessory app.

Record with `xcrun xctrace record --template 'Time Profiler' --instrument
os_signpost --all-processes` when the probe's signposts must share the trace.
System Trace in all-processes mode dropped most signposts in this round.

**Lesson:** pointer-routing changes can pass every unit test that calls
`updateDockPointer` directly and still break real WindowServer delivery. Check
hover and click delivery with Picky inactive as well as frontmost, and compare
the two states before blaming rendering.

## Case study: 2026-11 dock drag stutter

**Symptom:** dragging a Pickle (or a group) in the dock stuttered; the
floating row trailed the cursor in steps.

**Measured in a VM, not guessed.** The user's dock was rebuilt in a
throwaway Tart VM with the Debug build and the mock runtime: 38 visible
Pickles in 9 groups, and a layout that still held 697 session ids because
archived Pickles keep their place (the user's own `dock-layout.json` had 696).
A VNC script held the mouse down on a row and swept it over the list at 60
events a second for 10 s while `/usr/bin/sample` and
`log stream --signpost` ran in the guest. The numbers are for a Debug build
in a VM; a Release build on real hardware was not measured.

| 10 s drag, layout with 697 ids | Before | After |
|---|---:|---:|
| Floating row position updates | about 9 a second | 41-45 a second |
| `dock_rail_body` | 202 | 69-79 |
| `dock_row_body` | 7,476 | about 2,600 |
| Main thread busy | 96% | 50-57% |

With no archived ids in the layout the same drag went from about 20 updates
a second (92% busy) to 48 (35%). A group drag went from 14 updates a second
(88%) to 51 (33%). Moving the pointer over the dock without a press never
evaluated the rail body (24% busy), so the drag state was the cause, not
pointer movement. At 10 events a second the old code was still 91% busy:
one mouse event cost about 90 ms.

**Cause 1: every mouse event re-evaluated the whole rail, twice.** The
reorder controller published its phase (`@Published` on a `@StateObject`),
which ran the rail body; `.onChange` of that phase then wrote the cursor
translation into rail `@State`, which ran it again. 110 mouse events produced
210 rail bodies and about 7,700 row bodies. Rows take closures, so SwiftUI
cannot skip one whose inputs did not change. About 88% of the main thread was
SwiftUI graph update under `NSHostingView.layout()`; drop resolution was 2.7%.

**Cause 2: the render projection was recomputed for every row.** `projection`
was a computed property read once per row, per group, and per
`overflowLayout`, 55 to 60 times a body. During a drag each read copied the
layout for the preview and walked every id in it, archived ones included. It
was 12.5% of the main thread with 38 ids and 33-35% with 697.

**Fix:**

- The controller sends phases through `phaseChanges` and the rail takes them
  with `.onReceive`, which does not invalidate the body.
- The translation lives in `PickyHUDDockDragMotion` (`@Observable`). Only
  `PickyHUDDockFloatingDragLayer` and the dragged group's
  `PickyHUDDockGroupDragOffset` read it in a body. The rail body now runs when
  the landing slot changes, not when the mouse moves.
- `PickyHUDDockRenderProjectionCache` keeps the last projection, keyed by
  everything it is computed from, with the `⌘` numbers as a dictionary.

**What the old lag was hiding.** Two visible behaviors turned out to depend
on the dock being laid out again on every mouse event, and the first build of
the fix changed both:

- A dragged list group lost its header hover (`+`, tint) only because the
  header view lagged behind the pointer by more than its height. Once it
  kept up, the hover actions rode along on the dragged header. The header now
  drops its hover when a press becomes a reorder (`clearForDrag`); a
  horizontal folder cell keeps its tile, as before.
- In a horizontal dock a `+` slot that slid under the pointer took over the
  preview row ("Start a Pickle in ..."), because hover updates were no longer
  starved. The preview row now ignores hover while a drag is in flight.

**Regression check:** the same scripted gestures ran on the build before and
after, from the same restored state: reorder inside a group, group to top
level, top level into a group, pull out to archive, pull out and return, a
new Pickle arriving mid-drag (cancels the drag), group reorder, autoscroll to
the end of the list, and a plain click, in a vertical and a horizontal dock.
The dock layout after every gesture was identical, and so were the
screenshots taken while each drag was held (a 3 px scroll offset during
autoscroll in one run was the only difference seen). In the horizontal run a
macOS notification covered the right third of the dock in the old build's
screenshots; the comparison there covers the rest.

**Left for later:** the rail still evaluates every row when the landing slot
changes, about 35-60 ms each time in this VM (the p90 gap between floating-row
updates is about 40 ms). Rows that can be compared, so that only the rows
that moved are evaluated, would remove that.

**Lessons:**

- State that changes on every mouse event belongs in an observable object
  read only by the view that follows the cursor. In `@State` or a published
  property of a container it re-evaluates the container.
- A computed property that walks a collection is fine once and expensive in a
  `ForEach`. Count how many times a body reads it.
- A fix that removes lag can change what the user sees. Compare behavior
  frame for frame against the old build, not only timings.
- Restoring a VM guest to a known state has to cover the app's defaults
  (`PickyArchivedSessionIDs`, `PickyManuallyArchivedSessionIDs`) as well as the
  support folder, or an archived Pickle stays hidden after its files are back.
- `dock_drag_layer_body` and `dock_group_drag_offset_body` count the updates
  of the dragged row and group; `dock_rail_body` during a drag should stay at
  the number of slot changes.

**Follow-up, 2026-11-29: the list's scroll offset.** The regression check
above compared two builds that were wrong in the same way. The overflowing
list's scroll offset never reached the rail: the list reported it from behind
its rows with a preference key whose `reduce` was `value = nextValue()`, and
on macOS 27 the rows (a `ForEach`) take part with the default after the
report. With the offset stuck at 0, a Pickle dropped after autoscroll landed
where the pointer had been before the list moved (the autoscroll gesture
above left it in a group near the top, out of view, instead of at the end of
the list), a drag to the leading edge never scrolled back, the leading fade
never showed, and the trailing fade stayed at the end of the list.

Letting the offset arrive in the rail's `@State` fixed the behavior and made
every scroll frame evaluate the rail. Same VM and dock (38 Pickles, Debug
build), 5.6 s of wheel scrolling back and forth, either in the middle of the
list or across its start:

| | Where | `dock_rail_body` | `dock_row_body` | Main thread busy |
|---|---|---:|---:|---:|
| Offset never arrives (before) | start | 0 | 55 | 18% |
| Offset in rail `@State` | middle | 77 | 2,945 | 37% |
| Offset in rail `@State` | start | 67 | 2,600 | 40% |
| Offset in `PickyHUDDockDragMotion`, fades reported apart | middle | 0 | 21 | 15% |
| Offset in `PickyHUDDockDragMotion`, fades reported apart | start | 19 | 774 | 23% |

So the offset lives in `PickyHUDDockDragMotion`, which the rail's body does
not read (drop geometry and autoscroll read it in handlers), and the list
reports its two edge fades as a value of their own, which changes only when
the list leaves or reaches an end. Scrolling in the middle of the list does
not evaluate the rail; leaving or reaching an end evaluates it once.

Checked with scripted gestures on the build before and after. In a vertical
dock a Pickle and a group dragged to the trailing edge land at the end of the
list, a Pickle dragged from the end to the leading edge lands at the start, a
Pickle held while the wheel moves the list lands under the pointer, and the
gestures that do not scroll (reorder, in and out of a group, pull out, a
Pickle arriving mid-drag) give the same layout as before. In a horizontal
dock a Pickle dragged to the trailing edge lands at the end and one dragged
back lands at the start. A group dragged by its header autoscrolls when its
block's center, not the pointer, reaches the edge zone; that is unchanged.

Two things about the VM lab itself. The VNC client keeps the 1280x720
placeholder size it connected at for its update requests, so changes outside
that corner never came until the requests named the whole frame. And a wheel
notch is pointer button 4 or 5; a horizontal list did not take either, with
or without Shift.

## When the cleanup decision is "keep" vs "remove"

- **Keep** signposts on functions whose perf you want to track over time
  (e.g. `bubble_measured_size`, `render_blocks`, `bubble_configure`). The
  next regression appears in the same signpost track without re-instrumenting.
- **Remove** ad-hoc signposts added to localize a one-time bug. Carrying
  every probe forever clutters the Instruments view.

The 2026-05 fix kept the four bubble-side signposts and the two body
events; they form a stable baseline for any future HUD perf change.

## Automated Hub focus regression checks

Use [`hub-focus-perf.md`](hub-focus-perf.md) for the complete local runbook: baseline/candidate commands, source and environment recording, JSON metric definitions, regression guards, failure triage, and budget-change rules. It renders the production Hub in disposable test state, rather than attaching to or restarting the user's Picky process. Normal tests exercise menu-update and retained-page contracts without taking focus; the opt-in pre-push path owns the real key-window measurement.

Hub general settings menu choices use `PickyNativeMenuPicker`. Unchanged options must cause no native menu-item mutations, selection changes must not rebuild labels, and translated labels must preserve value identity. The architecture guard rejects direct SwiftUI `Picker` use and menu picker styles in `PickyHubSettingsPage.swift` (an unstyled macOS `Picker` also defaults to a menu) to prevent reintroducing the measured attributed-label path. That rule is deliberately scoped, not a ban on all SwiftUI pickers or accessibility work. Existing menus on other surfaces remain unchanged until evidence justifies migrating them.

## Case study: 2026-09 Hub focus and numeric picker labels

A reported first-popover delay turned out to include a separate Hub activation
stall. In a development-signed Xcode 16.3 build on macOS 15.6.1, the dock picker
mounted 31.7ms after its first button action and 22.3ms after the second. Screen
lookup took under 0.02ms; display-name lookup took 1.27ms cold and 0.065ms warm.
The system recorded roughly 490ms `NSWindowTransformAnimationCoreAnimationPopIn`
operations for both openings. Those operation intervals are not main-thread CPU
time or proof that input was blocked for 490ms.

A separate 10-second capture of the user activating the Hub **Settings** page
exposed the larger stall:

```text
NSWindow.becomeKeyWindow / SwiftUI platform-view update
  -> AppKitPopUpAdaptor.Coordinator.updateMenu
  -> PlatformItemList.Item.applyAccessibilityProperties
  -> Text.resolveAttributedString / LocalizedStringKey.resolve
  -> NSBundle.localizedAttributedStringForKey
  -> _copyStringTable / _CFPropertyListCreateWithData
```

The three font-scale menus used localized string interpolation for numeric
percentages. Their 43 options need literal percentage labels, not catalog lookup.
Changing those two `Text` call sites to `Text(verbatim:)` preserves the displayed
values and selection bindings while bypassing attributed localization during
native menu accessibility refreshes. No global localization cache, accessibility
suppression, popover replacement, or animation change was needed.

| Metric | Before | After |
|---|---:|---:|
| Sampled key-window transitions | 3 | 5 |
| Median CPU samples inside `becomeKeyWindow` | 189ms | 127ms |
| Median first-to-last sample span inside that call | 190ms | 131ms |
| String-table parsing CPU samples over the capture | 1,161ms | 174ms |
| Native picker-menu update CPU samples over the capture | 1,800ms | 1,048ms |

Both recordings used Time Profiler at 1ms sampling plus `os_signpost`. They were
manual runs, not identical scripted workloads; do not compare their total CPU
as if the activation counts matched. The remaining roughly 130ms focus work is
not eliminated. An offscreen control-state microbenchmark did not reproduce the
full accessibility refresh cost, so it was not used as the performance oracle.
The native-menu regression test verifies percentage options survive control
activation; existing settings tests verify font-scale persistence.

Debug markers retained for future comparisons are `hub_dock_picker_click`,
`hub_dock_screens`, `hub_dock_display_names`, `hub_dock_picker_body`,
`hub_dock_picker_appear`, and `hub_dock_picker_disappear`. `appear` means SwiftUI
content mount, not animation completion or input readiness. Capture them with
`xcrun xctrace record --template 'Time Profiler' --instrument os_signpost`.
Local evidence for this run is under `build/perf/hub-dock-open/`, including
`manual-focus.trace`, `manual-focus-fixed.trace`, and `comparison.json`. Raw
traces can include process environment values; keep them local and do not commit
or upload them as an unreviewed diagnostic bundle.

## Case study: 2026-10 Hub work-history scrolling

A 20-second sample while scrolling the work-record table (Debug build
`fd0d2d879`, macOS 27.0.1) put 28.2% of main-thread samples under
`NSWindow._resetDragMarginsIfNeeded`, 20.7% under
`NSHostingView.didRequestHoverUpdate`, and 4.4% under tracking-area updates.
These are sample proportions, not frame times. Grid layout, record-body
construction, and date formatting were not the steady-scroll bottleneck.
An earlier mixed-tab capture included an Accessibility inspection; do not use
its localization costs as the scrolling baseline.

The work table eagerly mounted six selectable, tooltip-bearing cells per row.
Merely replacing `Grid` with `LazyVStack` inside the horizontal-only scroll view
still mounted all 300 rows in a production-page fixture: the horizontal scroll
view needed the full height. The work and model-usage tables now own bounded
vertical/horizontal viewports, with unchanged columns, wrapping, selection,
tooltips, and data order. Short tables use their measured natural height,
including wrapped titles. Geometry observation clamps the height at 480pt
before comparing values, so large-table scroll estimates do not invalidate
the view. Column headings remain pinned during internal scrolling. This
intentionally makes long tables scroll inside the page; it does not discard
records or paginate the data.

`PickyHubStatisticsScrollTests` exercises the production page through its real
statistics store and native clip-view scrolling in an unshown window. The
initial work-table experiment went from 300 mounted selectable title fields to
10. This proves bounded mounting, not live wheel/trackpad latency, momentum
handoff to the containing page, or VoiceOver operation. Compare a fresh live
scroll trace after the user applies the build before claiming a frame-rate gain.

Two related invalidation sources were also narrowed without removing retained
pages: permission polling publishes only changed public flags (the per-probe
accessibility event still fires), and Settings stores raw scroll geometry in its
existing non-observable coordinator. Only the derived active category remains
rendered state. Settings deep links, pinned-header clearance, scroll reset, and
retained-page identity remain covered by their existing runtime contracts.

## Case study: 2026-11 Hub-wide scroll stutter from retained pages

Scrolling stuttered on every Hub page (statistics, guides, plugins). A 20 s
`sample` of the running Debug build while scrolling the statistics page put
about 5,100 of 11,800 main-thread samples under hosting-view layout and
render, and about 3,000 under responder traversal: hover hit tests,
`AccessibilityNode.updateFocus`, and `_regionForOpaqueDescendants` for the
window drag margins. Picky's own view bodies were a few dozen samples.

`PickyHubRetainedPageHost` kept every visited page in one SwiftUI tree at
opacity 0. Invisible pages still took part in each display-list update, hit
test, and drag-region pass. In an unshown-window probe of the real
`PickyHubRootView` (statistics page, 300 records, 8 pt scroll steps with a
run-loop turn, layout, and display per step), one mounted page cost 2.7-3.7 ms
per step; with every page visited it rose to 6.1 ms (p95 11.8 ms, 835 AppKit
views against 205). Each retained page now renders in its own `NSHostingView`
that AppKit hides while unselected; the same probe measured 3.9 ms
(p95 8.3 ms). Run-to-run noise in this probe is about 0.5 ms.

Two cheaper attempts failed. A conditional `.hidden()` removed the cost but
reset page state, because the branch changes the page's structural identity
(`PickyHubPageMountTests` caught it). Turning off text selection on hidden
pages removed only 124 of the 630 extra views and did not change the timing.
The nested hosting view receives the enclosing environment through
`.environment(\.self, context.environment)`, which also carries environment
objects. The page cross-fade is now an AppKit alpha animation, turned off
under Reduce Motion by an explicit flag. Page switches must not carry a
SwiftUI animation: a page's first visit creates a new hosting view, and an
animated transaction animated its first placement from 0x0 at the window's
top-left corner (2026-11-01, traced on the user's build).

Follow-up on the statistics page. Every selectable `Text` is backed by an
AppKit view, and the work-record table mounted six of them per row as rows
scrolled into view (139 on the page). The table's lazy stack also re-ran its
layout from the enclosing page scroll view on every page scroll frame. Table
rows now keep selection only in the first column, labels and captions are
plain text, and both tables render their scroll area in an isolated hosting
view (`PickyHubIsolatedHost`, shared with the retained page host). In the same
probe, scrolling inside the work table went from 3.3-4.0 ms to 1.2-1.3 ms per
step (p95 7.3-8.9 to 3.0 ms), and the page scroll from 1.8 ms to 1.3 ms
(p50 1.3 to 0.87 ms), close to the page with the table replaced by a blank
block of the same height.

## Case study: 2026-11 Hub calendar week scroll and dashed hit shapes

Scrolling the calendar's week timeline stuttered. A first probe in a plain
`[.titled]` unshown window blamed row mounting in the `LazyVStack`, and
`caebb69a3` built all 24 rows up front. In the running Hub, scrolling then
almost stopped: a live `sample` put about 72% of main-thread samples under
`NSWindow _resetDragMargins`, unioning hit shapes with `CGRegion`
(`shape_union`, `memmove`). The Hub window uses `.fullSizeContentView`, and
SwiftUI adds the hit shape of every button in the hosting view to the
window's drag region on each scroll frame. A plain titled window never runs
that pass, so the first probe could not see it.

With the user's real data (48 cron jobs, 42 runs, 12 events, 3 meetings) and
the pass timed by calling `_resetDragMargins` once per scroll step in a
Hub-style probe window (diagnostic only): lazy rows took 15 ms a step, eager
rows about 355 ms. Tooltips and hover state changed nothing. One explicit
`RoundedRectangle` content shape per chip brought the pass under 1 ms with
the lazy stack kept (`fba683bf1`).

A follow-up measured 120 copies of single components in the same kind of
window. Text, text and icon buttons, `PickyHubButton`, toggles, menus, links,
fills, solid strokes, and a chart line all cost 0.1 to 3 ms a pass. A dashed
`.stroke` or `.strokeBorder` cost about 1,100 ms, whether or not it was inside
a button: every dash becomes a piece of the hit shape. The calendar chips'
projected runs used a dashed border, which is what the content shape had
covered. `.allowsHitTesting(false)` on the dashed stroke brought the same 120
copies to 1.2 ms.

- `checkDashedStrokeHitTesting` in `scripts/check-architecture-rules.js`
  requires `.allowsHitTesting(false)` in the modifier chain of every dashed
  stroke; Canvas drawing (`context.stroke(_:with:style:)`) is exempt.
- A Hub scroll probe must use the Hub's window style
  (`.fullSizeContentView`, transparent titlebar), and a fix is confirmed
  with a live sample of the running app, not the probe alone.
- Mounting every row of a list multiplies this pass; prefer lazy stacks for
  lists of buttons.

## Case study: 2026-11 long pasted text in a Hub dialog

A user pasted 1,918 characters into "미리 알려 줄 것" of the virtual meeting
start sheet (0.23.8, macOS 26.7.2). Every keystroke in any box of the sheet
then froze the Hub for 1.2 to 2.8 s, and pressing "대화 시작" for 17 s. The
watchdog's stall stacks had 57 of 59 samples in one path: SwiftUI
`PlatformTextFieldAdaptor._overrideSizeThatFits` →
`-[NSTextFieldCell cellSizeForBounds:]` → `boundingRectWithSize` →
`CTLineCreateWithAttributedString`. Three things multiplied:

- `TextField(axis: .vertical)` is an `NSTextField`. Each time SwiftUI asks its
  size it typesets its whole string, whatever its line limit. On this Mac
  (macOS 27.0.1) one measure of that text takes about 3 ms; each call path in
  the user's `sample` held about 120 ms.
- The Hub window's `NSHostingView` keeps the default sizing options, so after
  every change it asks the root for its smallest, ideal, and largest size on
  top of the layout itself. The dialog sat in a `ZStack` with the window's
  content and was measured for each: 6 whole-text measures per keystroke in
  another box, 7 for one in the box itself.
- At the smallest window size the sheet with a six-line box does not fit, so
  `ViewThatFits` in `PickyHubModalOverlay` built its scrolling copy of the
  whole dialog, measured it, and threw it away: 2 to 4 text boxes made per
  keystroke.

Measured with the production sheet mounted as the Hub mounts it (Debug build,
unshown window, median of 12 keystrokes, 1,918 characters): typing in the
agenda 32.6 ms → 3.8 ms, typing in the long box 28.7 ms → 5.9 ms, and both
counts above → 0. The time no longer grows with the text (4,000 characters:
52.9 ms → 4.6 ms).

- A box that grows with its text is `PickyGrowingTextEditor`, a text view
  (`PickyIMETextView` with `fittingHeight`), or `PickyHubTextArea`, the same
  in the Hub's input chrome. It lays out the paragraph that changed and
  answers its size from that layout.
- `PickyIMETextView` applies its font and color only when they change. Setting
  either rewrites the attributes of the whole text, which was then laid out
  again on every SwiftUI update (3.7 ms per set for 1,974 characters).
- `PickyHubModalOverlay` draws the dialog as an overlay of the window's
  content, so the window's sizing passes no longer reach it
  (`PickyHubModalTests.dialogIsBuiltOnceHoweverOftenItsContentChanges`). The
  dialog exists once, inside one scroll view (`PickyHubModalBody`), whether or
  not it fits the window: 0 text boxes built per keystroke.
- A probe of a Hub dialog must mount the root with a minimum size in a hosting
  view with the default sizing options. With a fixed-size root the same sheet
  measured 4 ms per keystroke before the fix and showed nothing.

**Every growing text field had it.** The follow-up mounted five of the other
seven (same build, 2,000 characters in the box, one keystroke in that box):

| Box | Whole-text measures | Before | After |
|---|---:|---:|---:|
| Quick Input draft (panel, default sizing options) | 9 | 26.8 ms | 2.8 ms |
| Virtual meeting agenda (dialog) | 3 | 13.6 ms | 6.6 ms |
| Memory cleanup rule (dialog) | 3 | 12.0 ms | 7.1 ms |
| Briefing instructions (Hub page) | 3 | 11.4 ms | 2.7 ms |
| Speech vocabulary (Hub page) | 3 | 11.9 ms | 3.8 ms |

The meeting title's rename box and an unused message view had the same field.
All are text views now, and `checkVerticalTextFieldBoundary` in
`scripts/check-architecture-rules.js` fails on `axis: .vertical` anywhere in
`Picky/`.

- A one-line `TextField` is the same `NSTextField`: 3 whole-text measures per
  keystroke, 21 ms with 2,000 characters in a panel. Names, paths, and keys
  do not get that long. A question's free answer can: the Pickle question
  card's `input` and `editor` answers and the question form's text and Other
  answers measured 25 to 27 ms. They are unchanged, because inside a HUD
  panel `PickyHUDKeyboardShortcutPolicy` reads a `PickyIMENSTextView` as the
  Pickle composer.
- The measurements are from macOS 27; nothing here was run on macOS 26.

## Case study: 2026-11 Vault list

A Chrome import puts hundreds of logins on the Vault page, so its list was
checked before anyone reported a problem. Scrolling rows in use, each with two
`PickyNativeMenuPicker` menus, kept the main thread about 81% busy at an
ordinary scroll speed, against 74% for the Settings page in the same run.

Three measurements, each showing something the others could not:

- **Unshown-window probe** (Hub window style, 8 pt steps, 300 and 1,000 rows):
  at most 18 of the rows were mounted and the drag-margin pass stayed near
  1 ms a step, so the list was lazy and held no costly hit shapes. It also
  showed `PickySubtleMenuPopUpButton.draw` at 38% of main-thread samples, which
  overstated the live cost and missed the larger one below.
- **Live `sample`** of the Debug build in a VM, with real wheel events at the
  pointer (120 a second, 6 or 16 px each): `-[NSButton intrinsicContentSize]`
  under `PickyNativeMenuPicker.sizeThatFits` was 17% at the fast speed, and the
  button's `draw` 13% at the ordinary one.
- **Signpost counts** (`PickyPerf.event` in `makeNSView` and `draw`, read with
  `/usr/bin/log stream --signpost`): 8 s of scrolling made 152 buttons and drew
  7,986 times.

Two causes, both in the menu button and so on every Hub page that uses it:

1. Each button measured its whole menu once. A list gives every row the same
   menus and makes rows as they scroll in, so the measurement ran per row. The
   size is now shared by buttons with the same titles, font, and control size.
2. Since macOS 14 a view does not clip to its bounds unless it says so, and its
   `visibleRect` is then the scroll viewport. Each scroll step handed every
   visible button the newly exposed strip as a dirty rect (a logged call:
   `dirty=(-521, 5.5, 882, 6)` for a 210x30 button), and the button drew its
   title again. The subtle chrome draws inside its bounds, so it sets
   `clipsToBounds`. The focus ring, which AppKit draws outside the view, was
   checked in the VM and still shows.

The button also made a new tracking area on every `updateTrackingAreas` call,
which AppKit sends to visible views on each scroll step (about 10,000 calls in
those 8 s). The area uses `.inVisibleRect`, so one lasts the button's life.
This did not change the draw count.

After: 599 draws for 152 buttons (a button draws a few times while it scrolls
in), `intrinsicContentSize` gone from the sample, `draw` 13% to 2% at the
ordinary speed and the main thread 81% to 76% busy; on Settings `draw` went
from 3.1% to 0.1%. Busy share moved about 2 points between identical runs, so
the counts are the firmer evidence. Rows that are off (an opened group) had no
Picky hot spot: 70% busy at the ordinary speed, the rest SwiftUI row creation,
hover hit tests, and the drag-margin pass.

- A view that overrides `draw(_:)` and sits in scrolling content should set
  `clipsToBounds = true` if it draws inside its bounds.
- The conversation bubbles have the same cause and are not fixed yet. On a
  Pickle's conversation card (one user bubble, one agent bubble with three
  table cards), 710 scroll events drew `PickyUserBubbleSurfaceNSView` 920 times
  and `PickyAgentBubbleSurfaceNSView` 845 times; 904 and 478 of those had a
  dirty rect that did not touch the view's bounds. The draw bodies were 0.3%
  each, but layer redisplay (`CA::Layer::display_if_needed`, mostly
  `CABackingStoreUpdate_`) was 16.5% of the main thread, which was 61% busy.
  These views hold subviews (timestamp, hover button, shortcut badge) that
  clipping could cut, so the change needs its own visual check. The review
  window's cells and the Mermaid view also override `draw(_:)` and were not
  measured.
- Count draws against views made before reading a draw percentage.
- Wheel events in the VM: a small program that posts
  `CGEvent(scrollWheelEvent2Source:)` at the pointer, started over ssh. macOS
  attributes it to `sshd-keygen-wrapper`, which has to be turned on under
  Privacy & Security > Accessibility. Page Down does not scroll a Hub page, and
  `picky device` would walk Picky's own accessibility tree while it is sampled.
- `PickyVaultListScrollTests` keeps the list lazy in both row kinds, and
  `PickyNativeMenuPickerTests` keeps the button's visible rect inside its
  bounds.

## Case study: 2026-10 Hub settings entry

A Time Profiler attach to a running dev-signed build (2026-10-28, macOS
27.0.1, no restart, 8 s) recorded two main-thread hangs while the user opened Hub
**Settings** from the calendar page: 1.17 s on the first visit and 388 ms on a
later visit. Main-thread samples inside each hang, assigned to the first
matching category:

| Cause | First visit | Later visit |
|---|---:|---:|
| `_copyStringTable` under `LocalizedStringKey.resolve` | 466 ms (40%) | 69 ms (17%) |
| SwiftUI graph and body updates | 341 ms (29%) | 121 ms (31%) |
| `NSPopUpButton` intrinsic size (`-[NSButton intrinsicContentSize]`) | 113 ms (9%) | 79 ms (20%) |
| Layout and other | 231 ms | 117 ms |

Instruments attributed most of these stacks to
`PickyHubSettingsNavigationHeightPreference.reduce`. That trivial function
shares its code with other symbols; read it as an alias, not as the cost.

**Localized `Text`.** `LocalizedHostingRoot` injects `\.locale`, so SwiftUI
resolves `Text(LocalizedStringKey)` through
`-[NSBundle localizedAttributedStringForKey:value:table:localization:]` with an
explicit localization. Called directly against the built app, that method took
2.1 ms (`en`) and 2.9 ms (`ko`) per call, re-reading the roughly 0.5 MB
`Localizable.strings` every time; with a nil localization it took 0.37 ms.
`L10n.t` (`NSLocalizedString` on the selected `.lproj` bundle) and
`String(localized:)` took 0.001-0.08 ms. The 2026-09 case fixed only the
percentage menus. Hub components and settings views now take `PickyL10nKey`
and render `Text(l10n:)`, which resolves through `L10n.t` and keeps inline
markdown such as code spans. `PickyL10nKey` accepts plain literals only, so an
interpolated key fails to compile instead of silently missing the catalog.

**Popup sizing.** `PickySubtleMenuPopUpButton.updateTruncationToolTip()` read
`intrinsicContentSize` on every `updateNSView` and `layout()`. AppKit measures
every menu item for that value, and the call re-entered pending SwiftUI layout.
The button now keeps the measured menu size until its items, titles, font, or
control size change, and the tooltip compares only the selected title's width.

**Hidden retained pages.** Retained pages observed `PickyHubNavigator`
(directly or through `PickyHubPageScroll`), so every page switch re-rendered
every mounted page. The hidden calendar re-ran `PickyCronCalendarLayout` this
way. Pages now hold the navigator as a plain reference and receive its changes
through `onPickyHubNavigatorChange` and `pickyHubTaskWhileActive`, which
observe it in a modifier body.

Compare a fresh attach trace after the user runs a build with these changes;
the numbers above are the baseline, not the result.
