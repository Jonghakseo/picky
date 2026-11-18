# HUD panel that no click could focus (stale AppKit key mark)

Status: worked around on 2026-11-18 in `PickyHUDPanel.makeKey()` and `becomeKey()`. The exact user
action that produced the state that day is not known; see "Still open".

## Symptom

A Pickle card is on screen. Clicking it, or its composer, does nothing visible: no caret, the composer
stays dim, typed keys go to another app or nowhere. It stays that way until the user switches to
another app and clicks the card again. Reported twice: after opening a Pickle from its notification
(2026-11-13, `e72bf8317`) and after Mission Control round trips with the Hub open (2026-11-18).

## What the state is

AppKit keeps a "this window is key" mark in the window (`_wFlags` bit `0x10`, `-[NSWindow _isKeyWindow]`).
`isKeyWindow` is that mark **and** `NSApp.isActive`. The mark is set only in `becomeKeyWindow` and cleared
only in `resignKeyWindow`.

In the broken state the HUD panel carries the mark while the app is inactive:

- `isKeyWindow` is false, so the composer does not own the keyboard and draws unfocused.
- `makeKey()` runs `-[NSWindow _changeKeyAndMainLimitedOK:]`, which sets `NSApp._keyWindow` and then
  sends "become key" through `_NXSendWindowNotification`. That function skips `becomeKeyWindow` for a
  window that already has the mark. No key-focus steal happens, nothing changes, on every click.
- The composer's `NSApp.activate` then makes Picky the front process in the WindowServer, but AppKit
  stayed inactive in the real app (observed, not explained), so the card is frontmost and still dead.
- A real deactivation ends it: `_NXEndKeyAndMain` sends "resign key" to `NSApp._keyWindow`, which by then
  is the panel (the failed `makeKey()` calls put it there), and `resignKeyWindow` clears the mark. That
  is why switching apps and clicking again worked, and why an activation that made the Hub key in
  between did not.

Read from the AppKit of macOS 27.0.1 (26A434) with lldb. Private names can change between releases.

## How the mark gets set without the keyboard

`becomeKeyWindow` of a nonactivating panel asks the WindowServer for the key focus
(`_stealKeyFocusWithOptions:`). When that is refused it still sets the mark if `NSApp._hasKeyFocus` is
true, without making the app active. Two facts make this reachable:

- `_hasKeyFocus` stayed true for the rest of the run once the panel stole the key focus and Picky then
  became the front process (the composer activation of `e72bf8317`); seen in the VM. `resignKeyWindow`
  resets the flag only when the release succeeds, and by then the WindowServer has dropped the steal.
- The steal is refused while Picky is already the front process and AppKit has not handled that
  activation yet. Calling `makeKeyWindow` on the panel in that gap left it marked and inactive in the VM.

The mark can also be left behind when the key window changes without a "resign key" to the panel:
`_changeKeyAndMainLimitedOK:` sends it to the public `NSApp.keyWindow`, which is nil while the app is
inactive or a mouse activation is in progress, and menu tracking swaps `_keyWindow` directly.

## The workaround

- `becomeKey()`: when the panel is not key after `super.becomeKey()`, the mark was set without the
  keyboard. `resignKey()` takes it back at once.
- `makeKey()`: when the panel is not key after `super.makeKey()`, clear a mark that went stale some other
  way with `resignKey()` and call `super.makeKey()` once more.

Both write one `hud-focus` log line every time (`panel key refused`, `panel key repair: recovered=...`)
with the app's activation state:

```bash
log show --last 1h --predicate 'subsystem == "com.jonghakseo.picky" AND category == "hud-focus"'
```

## Reproducing the state

There is no user-level reproduction. In a throwaway VM (never on the developer desktop), with the app
running, another app frontmost, and a Pickle in the dock, set the mark with lldb:

```text
expr -l objc -- long $hud = 0; for (NSWindow *w in (NSArray*)[(id)NSApp windows]) { if ((BOOL)[w isVisible] && (long)[w level]==19) $hud = (long)w; } $hud
expr -l objc -- long $off = (long)ivar_getOffset((void *)class_getInstanceVariable((Class)[NSWindow class], "_wFlags")); $off
expr -l objc -- *(unsigned long long *)($hud + $off) |= 0x10
detach
```

Before the workaround: clicking a dock row opens the card unfocused, clicking the composer makes Picky
frontmost and still unfocused, and clicking another app and then the composer focuses it. After it: the
first click focuses the composer and the log has one `panel key repair: recovered=true` line.

## Still open

- Which user action set the mark on 2026-11-18. The logs show the first dead click right after the Hub was
  opened from the status item and picked in Mission Control twice. Replaying those steps in a VM (also
  with a menu open during the switch) did not set it.
- Why AppKit did not become active after the composer's `NSApp.activate` in the broken state. A minimal
  app with the same panel did become active there.
