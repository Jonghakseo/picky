---
name: picky-device
description: Use when the user asks you to operate, click, or type in a Mac app (another app's window, a browser page, a native dialog) from a Picky Pickle or a Pi terminal, through the `picky device` CLI of the running Picky.app.
---

# Picky device control

`picky device` lets you operate other Mac apps through the running Picky.app. Picky owns the screen, asks the user before it does anything but read, and tells you what happened. Use it only when the user asked you to do something in an app.

## When to use it

- The user says to do something in an app (click, fill in, send, save, open), even if it takes several steps.
- The user asks how or where to do something: do not operate the app. Explain, or point at the spot if your host can.
- Prefer files, CLIs, and APIs over operating the screen. Reach for `picky device` when no such path exists.
- If operating is blocked (`needs_takeover`, `user_took_over`, a canvas or a game), stop and tell the user what you would have done.
- Never use it from a Picky Task worker. Do not pass `--from-main`; the session context identifies you. This limit covers `picky device` only; APIs and CLIs stay available.
- Work on a website (go somewhere, change something there): use `open` with its url. It opens Picky's own browser window, which first receives the user's Chrome cookies for that site, so it is usually signed in, and the user's own tabs stay as they are. The step waits for the page and prints it with its address; the result says whether it carries the sign-in. While that window is open (until 5 minutes unused), Chromium targets without `window` mean it.
- Reach the user's own browser window only when the task is about the page they have open now (the captured context's browser page): `--app com.google.Chrome` (or Edge's or Brave's bundle id) with that page's browser title as `--window`. To send that tab to another address, use `open` with `url`, `app`, and `window`. The first time, Picky asks the user, and the browser comes to the front once for its own remote-debugging prompt.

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

3. Run it in the foreground: `bash` without `runInBackground`, never `bash_async`, and with no bash timeout under 200 seconds. Picky may ask the user first, and a shorter timeout ends the wait while the question is open (Pi's plain `bash` kills the run; Picky's `bash` moves it to the background, so the result arrives in a later turn).

Prefer `--query <text>`: it keeps only the matching rows, so the output is shorter and carries less of the user's screen text. A row with no name of its own (a chat in a list, for example) is named by the text inside it, joined with ` · `, such as `cell "Room · 4 · 4:58 PM"`; target it with `nameContains`. A row that has its own name shows its text as `text="a · b"` after the name.

A snapshot's first line names the window: `window <id> "<title>"`, and a web page's address. A title follows the tab in front, so once you have the id, give it as `--window` (or `"window"`) to keep naming the same window.

A run that ends with an input prints the window's new state after the step lines, and `open` with a url prints the page it opened. Read that instead of taking another snapshot to check the result.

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
| `open` | `url` (Picky's own browser window), `app` (launch it), or `url` with a browser `app` and `window?` (the tab in front of the user's window goes there) |
| `confirm` | `label` (always asks the user, even when input is always allowed) |
| `dialog` | `app`, `window?`, `action` (accept, dismiss), `text?` (a prompt's answer): answers a web page's own alert, confirm, or prompt. While one is open the page is stopped and every other step in that tab says so. A confirm usually guards a delete or a send: accept only what the user asked for |
| `upload` | `target`, `files` (1 to 10 absolute paths): a row marked `[upload]`, or in Picky's own window the button that opens a file picker. Asks the user with the file names every time; files from hidden folders, keychains, browser profiles, or Picky's data are refused |
| `scroll` | `target` (a row marked `[scroll]`) or `app` (and `window?`), `direction` (up, down, left, right), `amount?` (1 to 20 steps, default 3). Runs without asking; "Nothing new came into view" means the end |
| `hover` | `target`: rests the pointer on a web button or link (web pages only). Runs without asking |

Unknown fields are rejected. Add an `expect` or `read` after an input when the outcome matters.

## Approval

The first input step of a run asks the user in Picky. Inside a Picky session the card names that session, and "allow for this task" covers the rest of the current task. Reading (`snapshot`, `read`, `wait_for`, `expect`) does not ask. `confirm` always asks. When the request came from the phone, the question appears on the phone like any other question from you.

If the user says no, the run ends with `needs_approval`. Do not retry and do not look for another way around it; tell the user it was declined.

## Reading the result

One line per step (index, op, effect, optional `next=...`, detail), then `status=completed|stopped|refused`, then the last snapshot if there is one.

| next | meaning |
| --- | --- |
| `needs_approval` | the user declined: do not retry, tell them |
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
| 2 | refused: not approved, blocked, or the Picky app is unavailable |
| 64 | the request itself is invalid (nothing was sent) |
