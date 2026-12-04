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

Refs come from a snapshot and are single-use after an input in that window: snapshot again before using one after a click, type, or key press. Check the app for a bundle id with `osascript -e 'id of app "TextEdit"'`.

`picky device status` shows whether the Picky app is connected.

## Request reference

`{ "steps": [ ... ], "limits": { "maxDurationMs": 60000 } }`. At most 32 steps; `limits` is optional (at most 300000). Steps run in order and stop at the first one that does not go through.

A **target** is `{ "ref": "w<window>:s<snapshot>:<row>" }` copied from a snapshot, or `{ "app", "window"?, "role"?, "name"?, "nameContains"?, "id"?, "index"? }`. Roles: button, textbox, checkbox, combobox, link, menuitem, heading, dialog, sheet, window, statictext, radio, tab, cell, row, image, other.

| op | fields |
| --- | --- |
| `snapshot` | `app`, `window?`, `query?`, `max?` |
| `read` | `target` |
| `wait_for` | `target`, `gone?`, `value?`, `timeoutMs?` |
| `expect` | `target`, `value?`, `checked?` |
| `click` | `target`, `action?` (press, open, confirm, show_menu; to open a list item, click it and then send `key` `enter`; use `open` only if that does not work), `timeoutMs?`, `optional?` |
| `set` | `target`, `value` or `checked`, `timeoutMs?`, `optional?` |
| `type` | `target`, `text`, `replace?`, `timeoutMs?`, `optional?` |
| `key` | `app`, `window?`, `combo` (for example `enter` or `cmd+s`) |
| `menu` | `app`, `path` (for example `["File","Export as PDF…"]`) |
| `open` | `app` (launch it) |
| `confirm` | `label` (stops the run and asks the user; the only step that asks) |
| `scroll` | `target` (the area to scroll, a wheel at that element) or `app` (and `window?`, scrolls by pages), `direction` (up, down, left, right), `amount?` (1 to 20 steps, default 3). "Nothing new came into view" means the end |

Unknown fields are rejected. Add an `expect` or `read` after an input when the outcome matters.

`set` on a text field finishes the edit the way pressing tab does, so the keyboard focus can move on to the next control. To press `enter` in a field after filling it (a search box, a field that submits), fill it with `type` and then send `key` `enter`: `type` leaves the focus in the field, and it replaces the old text of a field that did not have the focus.

## What stops a run

Picky does not ask the user before it operates an app, for any caller, and a phone request is the same. Two things still refuse a run: "Operate apps" turned off in Picky's settings (`turned_off`), and an app on the block list or the fixed list of terminals, password managers, System Settings, and Picky itself (`blocked_target`). Do not look for another way around either; tell the user.

Add a `confirm` step when something is hard to undo or the user should choose: the run waits for their answer (on the phone when the request came from there). If they decline, the run ends with `needs_approval`; do not retry, tell the user it was declined.

## Reading the result

One line per step (index, op, effect, optional `next=...`, detail), then `status=completed|stopped|refused`, then the last snapshot if there is one.

| next | meaning |
| --- | --- |
| `needs_approval` | the user declined your `confirm` step: do not retry, tell them |
| `turned_off` | device control is off in Picky settings: nothing was done, offer to guide instead |
| `observe_before_retry` | the step may or may not have happened: take a new snapshot before anything else |
| `needs_takeover` | the app cannot be operated in the background for this step: stop and tell the user what you would have done |
| `window_busy`, `user_took_over` | another run is using that window, or the user clicked or typed in it: stop and tell them |
| `blocked_target` | the app is never operated: tell the user |
| `needs_permission`, `app_unavailable`, `engine_unavailable` | Picky cannot reach the app or lacks a permission: tell the user |
| `correct_request` | the request was wrong: fix it and retry |
| `cancelled` | the turn was cancelled: stop |

## Exit codes

| code | meaning |
| --- | --- |
| 0 | completed |
| 1 | stopped: a step did not do what was asked, or the run could not go on |
| 2 | refused: declined, blocked, turned off, or the Picky app is unavailable |
| 64 | the request itself is invalid (nothing was sent) |
