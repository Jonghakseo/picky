---
name: picky-device
description: Use when the user asks you to operate, click, or type in a Mac app other than Google Chrome (an app's window, a Safari page, a native dialog) from a Picky Pickle or a Pi terminal, through the `picky device` CLI of the running Picky.app. Chrome pages use the picky-chrome skill.
---

# Picky device control

`picky device` lets you operate other Mac apps through the running Picky.app, through accessibility. Picky owns the screen, does not ask the user before it acts, and tells you what happened. Use it only when the user asked you to do something in an app. Google Chrome, Edge, and Brave pages are refused here: Chrome's go through `picky chrome` (the picky-chrome skill).

## When to use it

- The user says to do something in an app (click, fill in, send, save, open), even if it takes several steps.
- The user asks how or where to do something: do not operate the app. Explain, or point at the spot if your host can.
- Prefer files, CLIs, and APIs over operating the screen. Reach for `picky device` when no such path exists.
- If operating is blocked (`needs_takeover`, `user_took_over`, a canvas or a game), stop and tell the user what you would have done.
- While the user is using the Mac, Picky acts only from behind their window. When they are away (no keyboard, mouse, or trackpad input for the time set in Picky's Settings > Advanced and diagnostics > Operate apps, five minutes by default; the screen unlocked; and nothing keeping the display awake, such as a video, a call, a presentation, or a keep-awake tool like Amphetamine or caffeinate unless the user turned on "Ignore keep-awake tools"), a step that cannot be done from behind is done with the app in front, and the user's app is put back when the run ends; that step's detail says so. So `needs_takeover` means Picky did not or could not do the step in front (the user is at the Mac, the screen is locked, the app did not come forward, another window holds the keyboard, or the choice is the user's; the detail says which). Follow the detail (when it names a setting, tell the user), do not retry the same step to force it, and never ask anyone to unlock the Mac for you. If the user comes back while Picky works in front, the run stops with `user_took_over`.
- Never use it from a Picky Task worker. Do not pass `--from-main`; the session context identifies you. This limit covers `picky device` only; APIs and CLIs stay available.

## How to run it

1. Look first. This prints the window as compact text, each row with a ref:

   ```bash
   picky device snapshot --app <bundle-id> [--window <title-or-id>] [--query <text>] [--max <rows>]
   ```

2. Act. Give the JSON request through a quoted heredoc:

   ```bash
   picky device run --stdin <<'EOF'
   {"steps":[
     {"op":"click","target":{"ref":"w123:s00000001:4"}},
     {"op":"type","target":{"app":"com.apple.TextEdit","role":"textbox"},"text":"Hello","replace":true}
   ]}
   EOF
   ```

   `--file <path>` reads the request from a file instead. `--json` prints the result as JSON.

3. Run it in the foreground: `bash` without `runInBackground`, never `bash_async`, and with no bash timeout under 200 seconds. A `confirm` step waits for the user's answer, and a shorter timeout ends the wait while the question is open (Pi's plain `bash` kills the run; Picky's `bash` moves it to the background, so the result arrives in a later turn).

Prefer `--query <text>`: it keeps only the matching rows, so the output is shorter and carries less of the user's screen text. A row with no name of its own (a chat in a list, for example) is named by the text inside it, joined with ` · `, such as `cell "Room · 4 · 4:58 PM"`; target it with `nameContains`. A row that has its own name shows its text as `text="a · b"` after the name.

A snapshot's first line names the window: `window <id> "<title>"`. A title can change, so once you have the id, give it as `--window` (or `"window"`) to keep naming the same window.

Without `--window`, a snapshot also shows the app's open popups, menus, and alerts below its window, each under its own header (`window 102040 menu`, `window 9812 dialog`), and ends with the app's other windows (`other windows: 129 "Open"`). A target without `"window"` looks in those popups first, so `{"app":"…","role":"menuitem","name":"File"}` reaches an item of a menu the app opened as a window of its own, and `{"app":"…","role":"button","name":"OK"}` reaches an alert's button. A step whose only effect was opening or closing one of them counts as a change and prints it. When a key step is refused because another window of the app holds the keyboard, the detail names that window and the result shows it: answer it first.

A run that ends with an input prints the window's new state after the step lines. Read that instead of taking another snapshot to check the result.

Batch the steps you can already predict into one run, even the first time you operate an app, and put a check where the next step depends on the screen: `wait_for` until a dialog or sheet appears, `expect` a value or a checked state. The run stops at the first check that fails and prints the window, so sending more steps costs nothing when a guess is wrong. End the run and snapshot only where you must read the screen to decide, such as choosing a row from a list you have not seen. For example, saving a TextEdit document under a new name:

```bash
picky device run --stdin <<'EOF'
{"steps":[
  {"op":"menu","app":"com.apple.TextEdit","path":["File","Save…"]},
  {"op":"wait_for","target":{"app":"com.apple.TextEdit","role":"sheet"},"timeoutMs":3000},
  {"op":"set","target":{"app":"com.apple.TextEdit","role":"textbox","name":"Save As:"},"value":"meeting-notes"},
  {"op":"click","target":{"app":"com.apple.TextEdit","role":"button","name":"Save"}},
  {"op":"wait_for","target":{"app":"com.apple.TextEdit","role":"sheet"},"gone":true}
]}
EOF
```

## Attaching or opening a file

To attach a file in a chat app or open one in an editor, open the app's Open panel with the app's own control, then `choose_file` with the absolute path in the same run. It waits for the panel (`timeoutMs`, default 5 seconds), goes to the file from the panel's sidebar, selects it, and presses Open. Do not type a path, press keys (`cmd+shift+g`), or click rows in the panel: the panel of a sandboxed app (Telegram, TextEdit, most App Store apps) is drawn by another process, so keys and clicks sent to the app never reach it, and a folder pressed there is chosen as the attachment. Pasting a file into the app is no better. For example, attaching a note in a chat app:

```bash
picky device run --stdin <<'EOF'
{"steps":[
  {"op":"click","target":{"app":"ru.keepcoder.Telegram","role":"button","name":"Attach"}},
  {"op":"click","target":{"app":"ru.keepcoder.Telegram","role":"menuitem","name":"File"}},
  {"op":"choose_file","app":"ru.keepcoder.Telegram","files":["/Users/me/Downloads/notes.md"]}
]}
EOF
```

If the attach button is missing from the snapshot, click it with a `pointer` step and check the result: the menu it opens is listed below the window. `files` holds up to 10 files of one folder. Paths in hidden folders, key stores, browser profiles, or Picky's own data are refused (`blocked_target`). A file the app does not take is refused with `correct_request`, and the panel stays open. With two Open panels open in the app, name the window whose panel to use with `window`. When the panel shows two items by the file's name (a hidden extension), Picky chooses nothing and answers `needs_takeover`: ask the user to choose it. The run then prints the app's window: check what it shows (a send preview, the open document) before you send or save.

Refs come from a snapshot and are single-use after an input in that window: snapshot again before using one after a click, type, or key press. Check the app for a bundle id with `osascript -e 'id of app "TextEdit"'`.

`picky device status` shows whether the Picky app is connected.

## When accessibility is not enough

Some apps (Electron and web-based ones especially) do not show everything to accessibility: a dropdown opens but its items never appear in the snapshot, or a `click` on a button does nothing. Only then, fall back to positions:

1. Try the accessibility way first: `click`, then `click` with `"action":"press"` or `"show_menu"`, then a snapshot (with `--query`) to see what appeared. Controls a row shows only under the pointer appear with `click` `"action":"show_alternate_ui"` on the row; there is no hover.
2. To see what the snapshot cannot show, take a picture of the window: `picky device screenshot --app <bundle-id> [--window <id>]` (or a `screenshot` step). It prints `image=<path>`; read that file to look at it. One pixel is one point from the window's top-left unless the line says otherwise.
3. Find the spot: `picky device snapshot --app <bundle-id> --frames` adds each row's place as `@x,y wxh` (points from the window's top-left) and the window's size to the first line; or read it off the screenshot.
4. Act with a `pointer` step: `{"op":"pointer","target":{"ref":"..."}}` clicks the element's center (add `x`, `y` to aim from its top-left), and `{"op":"pointer","app":"<bundle-id>","window":"<id>","x":640,"y":320}` clicks that window point. `gesture` is `click` (default), `double_click`, or `right_click`.
5. A `pointer` step whose effect the tree does not show ends `unverifiable` and the run goes on: take a screenshot to check it before relying on it.

Do not reach for `pointer` while the accessibility way works: it is blind to what it hits. Moving the window is fine (positions are window-relative), but a window whose size changed since your last screenshot or `--frames` snapshot is refused (`observe_before_retry`), so look again. Do not chain several `pointer` steps blind: when the tree cannot confirm one, check it with a screenshot before the next. The same limits apply as for every step: `turned_off`, `blocked_target`, `needs_takeover`, and `user_took_over` stop it, and it is sent in the background without moving the user's pointer. If a screenshot fails with `needs_permission`, Picky likely lacks Screen Recording access: tell the user.

## Request reference

`{ "steps": [ ... ], "limits": { "maxDurationMs": 60000 } }`. At most 32 steps; `limits` is optional (at most 300000). Steps run in order and stop at the first one that does not go through.

A **target** is `{ "ref": "w<window>:s<snapshot>:<row>" }` copied from a snapshot, or `{ "app", "window"?, "role"?, "name"?, "nameContains"?, "id"?, "index"? }`. Roles: button, textbox, checkbox, combobox, link, menuitem, heading, dialog, sheet, window, statictext, radio, tab, cell, row, image, other.

| op | fields |
| --- | --- |
| `snapshot` | `app`, `window?`, `query?`, `max?`, `frames?` (true adds `@x,y wxh` per row) |
| `read` | `target` |
| `wait_for` | `target`, `gone?`, `value?`, `timeoutMs?` |
| `expect` | `target`, `value?`, `checked?` |
| `click` | `target`, `action?` (press, open, confirm, show_menu, show_alternate_ui; to open a list item, click it and then send `key` `enter`; use `open` only if that does not work), `timeoutMs?`, `optional?` |
| `set` | `target`, `value` or `checked`, `timeoutMs?`, `optional?` |
| `type` | `target`, `text`, `replace?`, `timeoutMs?`, `optional?` |
| `key` | `app`, `window?`, `combo` (for example `enter` or `cmd+s`) |
| `menu` | `app`, `path` (for example `["File","Export as PDF…"]`) |
| `open` | `app` (launch it) |
| `confirm` | `label` (stops the run and asks the user; the only step that asks) |
| `scroll` | `target` (the area to scroll, a wheel at that element) or `app` (and `window?`, scrolls by pages), `direction` (up, down, left, right), `amount?` (1 to 20 steps, default 3). "Nothing new came into view" means the end |
| `pointer` | fallback only: `target` (its center, or `x`, `y` from its top-left) or `app`, `window?`, `x`, `y` (points from the window's top-left), `gesture?` (click, double_click, right_click) |
| `screenshot` | `app`, `window?`: saves the window as an image; the step line ends with `image=<path>` |
| `choose_file` | `app`, `window?`, `files` (absolute paths in one folder), `timeoutMs?`: chooses them in the app's open Open panel and presses Open |

Unknown fields are rejected. Add an `expect` or `read` after an input when the outcome matters.

`set` on a text field finishes the edit the way pressing tab does, so the keyboard focus can move on to the next control. To press `enter` in a field after filling it (a search box, a field that submits), fill it with `type` and then send `key` `enter`: `type` leaves the focus in the field, and it replaces the old text of a field that did not have the focus.

While the user is at the Mac, `set` the pop-ups of an app before you click anything in it. A pop-up in a background app can be chosen from behind until the first click in that app; after it, every pop-up choice there ends `needs_takeover`. This is a known engine issue (trycua/cua#9823), and this order works until the engine fixes it.

## What stops a run

Picky does not ask the user before it operates an app, for any caller, and a phone request is the same. Two things still refuse a run: "Operate apps" turned off in Picky's settings (`turned_off`), and an app on the block list or the fixed list of terminals, password managers, System Settings, and Picky itself (`blocked_target`). Do not look for another way around either; tell the user.

Add a `confirm` step when something is hard to undo or the user should choose: the run waits for their answer (on the phone when the request came from there). If it is not approved, the run ends with `needs_approval`, and the step's detail says why: `The user did not confirm this step.` when no yes came back (usually they said no), `This run ran out of time to ask you.` when the run's time to wait for an answer ran out. Do not retry on your own; tell the user what the detail says rather than assume they declined.

## Reading the result

One line per step (index, op, effect, optional `next=...`, detail, and `image=<path>` for a screenshot), then `status=completed|stopped|refused`, then the last snapshot if there is one.

| next | meaning |
| --- | --- |
| `needs_approval` | your `confirm` step was not approved: the detail says whether the user declined or the wait ran out. Do not retry; tell them which |
| `turned_off` | device control is off in Picky settings: nothing was done, offer to guide instead |
| `observe_before_retry` | the step may or may not have happened: take a new snapshot before anything else |
| `needs_takeover` | Picky did not or could not do this step in front (the user is at the Mac, the screen is locked, the app did not come forward, another window holds the keyboard, or a choice is the user's to make; the detail says which): follow the detail, or stop and tell the user what you would have done |
| `window_busy`, `user_took_over` | another run is using that window, or the user clicked or typed in it (or came back to the Mac while Picky worked with the app in front): stop and tell them |
| `blocked_target` | the app is never operated: tell the user |
| `needs_permission`, `app_unavailable`, `engine_unavailable` | Picky cannot reach the app or lacks a permission: tell the user |
| `correct_request` | the request was wrong: fix it and retry |
| `cancelled` | the turn was cancelled: stop |

## Exit codes

| code | meaning |
| --- | --- |
| 0 | completed |
| 1 | stopped: a step did not do what was asked, or the run could not go on, or a confirm step was not approved |
| 2 | refused: blocked, turned off, or the Picky app is unavailable |
| 64 | the request itself is invalid (nothing was sent) |

`picky device screenshot` uses the same codes.
