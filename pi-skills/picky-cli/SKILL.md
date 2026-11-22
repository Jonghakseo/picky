---
name: picky-cli
description: Use the Picky CLI only when the user explicitly asks to control Picky.app, create or steer Pickles, submit to the main Picky session, start or manage a meeting or a virtual meeting (a spoken 1:1 with a persona), or operate Picky push-to-talk.
---

# Picky CLI

Use this skill only when the user explicitly asks to control Picky.app from Pi or asks for a Picky CLI workflow.

The `picky` CLI is Picky.app's local programmatic interface. It can submit text to the main Picky session, create and manage Pickle sessions in the Picky dock, record and read meetings, start a virtual meeting, and control Picky push-to-talk.

## First checks

1. Check whether the CLI is available:

   ```bash
   command -v picky
   ```

2. If `picky` is missing, handle it by where you run:

   - External terminal or Pi session: tell the user they can install the optional `picky` shell command in Picky's Hub settings (Advanced and diagnostics), then try again.
   - Session hosted by Picky.app (the main agent or a Pickle): Picky supplies an internal `picky` command automatically, so a missing one is a runtime failure. Report it. Do not ask the user to install anything.
   - Task worker: report the work as blocked. Do not ask the user to install the CLI, and do not create or delegate Pickles.

3. If `picky` is available, inspect the current command surface before choosing arguments:

   ```bash
   picky --help
   picky <command> --help
   ```

## Main commands

- `picky submit <text>` sends text to the main Picky session. By default, Picky.app captures live desktop context.

  - Use `--no-context` when the user explicitly wants a context-free message.
  - Use `--cwd <path>` when the request should be tied to a specific workspace.
  - Use `--wait` when you need the main session's reply in stdout.

- `picky pickle-create [title] --instructions <text>` creates a new Pickle session shown in the Picky dock.

  - Use this when the user says things like "open a Pi session", "create a Pickle", "run this in a separate Picky session", or "delegate this to a separate session".
  - Not for the Picky main agent: it creates Pickles with its `pickle_delegation` tool (action `create`), and `--from-main` is rejected here.
  - Use `--cwd <path>` to bind the Pickle to a workspace.
  - Use `--worktree <repo> [--branch <name>] [--base <ref>]` instead of `--cwd` when the Pickle should change code on its own branch. Picky runs plain git to create the worktree at `~/.worktrees/<repository name>/<last branch segment>` (branch defaults to a slug of the title; base defaults to origin's default branch after a fetch, else HEAD) and starts the Pickle there. An existing branch or folder is an error, and the worktree is removed again if Picky refuses the Pickle or can't be reached; after a timeout or dropped connection it is kept and its path is in the error. Do not run `git worktree add` yourself first.
  - Use `--no-context` only when live app-side context should be skipped.
  - Use `--wait` only when the caller needs the final Pickle answer before continuing.
  - Use `--group <name>` to assign the Pickle to a dock group.
  - Use `--notify-main on|off` and/or `--notify-macos on|off` only when the user asks how this Pickle should report completion (`main` = report to Main Picky, `macos` = macOS notification). An omitted one takes the new-Pickle default in Settings.
  - Use `picky pickle-create --empty` only when the user asks for a blank Pickle.

- `picky pickle-list` lists Pickle sessions currently shown in the Picky dock.

  - Prefer `--json` for automation. It returns the safe compact allowlist: session identity, state, timestamps, archive metadata, compact artifacts (without local paths), and compact dock-group metadata.
  - Reserve `--raw-json` for explicit diagnostics or legacy migration that truly needs omitted session details. It may expose sensitive data and its `messages` array may be unavailable rather than authoritative. Tool, log, subagent, and async-task histories are always omitted.
  - Use `--include-archived` or `--archived` only when archived Pickles are relevant.
  - Use `--query <text>` to filter sessions by their searchable fields. Filtering still includes hidden summary and final-answer text before compact projection.
  - For counts, read `total` (JSON) or the final `# total=N scope=...` line (text with `--limit`/`--cursor`). It counts every Pickle matching the archive scope and query, across pages.
  - To list everything in pages, pass `--limit <n>`, then repeat the same options with `--cursor <nextCursor>` until `nextCursor` is `null` (text: `end of list`). The first page is most recently active first.

- `picky pickle-archive <session-id>` hides a Pickle from the dock; `picky pickle-unarchive <session-id>` restores it within the retention window.

- `picky pickle-notify <session-id>` shows a Pickle's completion notifications (`main` = report to Main Picky, `macos` = macOS notification). Change them only when asked, with `--main on|off` and/or `--macos on|off`; omitted channels stay unchanged. Add `--json` for `{ schemaVersion: 1, id, notifications: { main, macos }, changed }`. New-Pickle defaults in Settings are not affected.

- `picky alarm-add "<message>" --at <HH:MM>` (or `--in <duration>` such as `10m` or `1h30m`) sets an alarm. At that time Picky shows the message in the dock until it is dismissed, plays a sound, and reads it aloud when idle. Add `--label <name>` to find it again. A time that already passed today is an error; pass `--at "YYYY-MM-DD HH:MM"` for another day. Use it when the user only needs to be told something at a time; an alarm runs no work.

  - `picky alarm-list` lists alarms soonest first (`scheduled`, `ringing`, `missed`).
  - `picky alarm-cancel <alarm-id>` or `picky alarm-cancel --label <name>` cancels or dismisses one.
  - `picky alarm-snooze <alarm-id> [duration]` rings it again later (default `5m`).

- `picky vault-list` lists the credentials kept in Picky's Vault with their settings (on or off, who may use each, what happens before a use, and the note on when to use one). Narrow with `--on`, `--off`, or `--search <text>`; add `--json` for `{ schemaVersion: 1, items }`. Values are never shown.

  - `picky vault-set <name-or-id>... [--on|--off] [--for main|pickle|both] [--before direct|notify|ask] [--seconds <n>] [--deny-after <duration>] [--note "<text>"]` changes the named items; only the options passed change. `--seconds` goes with `--before notify`, `--deny-after` (such as `30s` or `5m`) with `--before ask`; `--before ask` alone waits without a limit. `--note "<text>"` (one item per call, at most 200 characters; `""` removes it) records what the item is for or when to use it, in the user's words: Picky and Pickles are shown the notes at every turn, so set it when the user says what an item is for. A note is not a secret: never put a token or a password in it.
  - Run these only when the user asks. They are the user's rules for agents: never change one to get past an approval or a refusal of your own use of an item.
  - `picky vault-remove <name-or-id>... --yes` removes items for good, with their stored values and one-time codes. Without `--yes` it removes nothing and names what it would remove. Pass `--yes` only when the user asked to remove those items; to stop an item being used, prefer `vault-set <item> --off`.
  - `picky vault-add "<name>" --kind login --host <site> [--username <name>]` or `--kind token [--host <api host>...] [--header <name>] [--prefix <text>] [--method <m>...] [--path <prefix>...]` adds an item (a token without `--host` is tied to no destination: agents may send it to any host and use it in commands); `--off`, `--for`, `--before`, and `--note` set it up as in `vault-set`. The password or token is read from standard input only: pipe it (`pbpaste | picky vault-add ...`) or run the command in a terminal, which asks without showing it. Never put a value in the command line and never ask the user to paste one into the chat. Picky.app must be running: it keeps the value in the Keychain.
  - Changing a stored value, a name, or the sites, and one-time codes, are on the Vault page in Picky's Hub.

- `picky meeting-*` works on Picky's meetings: recordings, transcripts, notes, action items, and planned meetings. `picky meeting-list` lists them (`--since 6h` for recent ones), `picky meeting-show <id|latest>` prints one with its notes, and `picky meeting-list --help` names the rest. Add `--json` to read results. A `picky://meeting/<id>` link works wherever a command takes an id.

  - `picky meeting-record-start`, `meeting-record-pause`, `meeting-record-resume`, and `meeting-record-stop` control the recording. They need the Picky app running on this Mac.
  - Pass `--yes` to `meeting-delete` or `meeting-audio-delete` only when the user asked to delete.

- `picky meeting-virtual-start "<agenda>"` starts a virtual meeting at once: a spoken one-on-one conversation in the Picky app with a persona (or with Picky as itself) about the agenda. Use it when the user wants to talk something through out loud, test a hypothesis against someone, or practice (a mock interview, a pitch, a negotiation). It asks nothing first: the meeting card opens and a persona that opens says its first line.

  - The conversation runs in a session of its own and sees nothing of yours. Write what it has to know into `--context "<text>"` (at most 4000 characters): the situation, who is who, what the user wants out of it, what is already decided. A link inside it is read as a material.
  - `--material <link or text>` adds a document or a note the other side reads before and during the talk. Repeat it for several.
  - `--persona <name or id>` picks a saved persona (`picky meeting-personas` lists them). `--persona-prompt "<who it is and how it talks>" --persona-name "<short name>"` makes one for this meeting only; always give the name, or the app calls it Picky. `--save-persona "<name>"` in place of `--persona-name` also keeps it in the list. With none of them, Picky talks as itself.
  - The notes carry feedback only when the persona says what to look at: a saved persona's own feedback instructions, or `--persona-feedback "<what to look at>"` with `--persona-prompt`. Add it for practice the user wants judged (a mock interview, a pitch); leave it out for thinking out loud.
  - `--mode ptt` (the default: the user holds the voice shortcut to speak) or `--mode handsfree` (the user just speaks; needs macOS 26). Pass `handsfree` only when the user asks for it.
  - Only the start is automatic: the user does the talking, by voice or by typing in the card. Starting is refused without the app and while another meeting records or talks.
  - `picky meeting-record-pause`, `meeting-record-resume`, and `meeting-record-stop` pause, resume, and end it. Ending writes notes (`picky meeting-show <id>`), and `picky meeting-virtual-continue <id> [--mode ptt|handsfree]` opens a finished one again.
  - `picky meeting-persona-save "<name>" --description "<text>" [--opens persona|me] [--feedback "<text>"]` adds a persona, with `--id <persona>` it changes one, and `picky meeting-persona-remove <persona>` removes one. Change the list only when the user asks.

  ```bash
  picky meeting-virtual-start "Pricing hypothesis for the Pro plan" \
    --persona "Devil's advocate" \
    --context "We plan to raise Pro from 10 to 15 dollars because ..." \
    --material https://example.com/pricing-doc
  ```

- `picky pickle-group-list` lists dock groups. Prefer `--json` for programmatic use. Main-agent calls hide archived member IDs by default; pass `--include-archived` only when archived Pickles are relevant.

- `picky pickle-followup <session-id> <text>` sends a follow-up to an existing Pickle.

- `picky pickle-abort <session-id>` aborts an in-flight Pickle.

- `picky ptt press` starts Picky push-to-talk.

- `picky ptt release` ends Picky push-to-talk.

## Safety rules

- Do not steer the current session by accident. Before sending `pickle-followup` or `pickle-abort`, inspect `picky pickle-list --json` and make sure the target session is the user's intended Pickle.
- Be especially careful with `picky submit`: it sends text to the main Picky session. If you are already acting inside the main Picky agent, this may cause self-steering or duplicated work.
- Push-to-talk is stateful. Every `picky ptt press` must be paired with a `picky ptt release` unless the user explicitly asks to keep PTT held.
- Prefer explicit text and explicit session IDs. Do not guess which Pickle to control when multiple sessions match; ask the user or show the candidates.
- Do not use this CLI for ordinary shell/file tasks. Use it only for Picky.app control or Picky session orchestration.
- The main Picky agent runs multi-step work as its own background Tasks and creates a Pickle only when the user asks for one or chooses it. Inside a Picky Task worker (`PICKY_TASK_WORKER=1`), Pickle and control commands are refused; do the work in the Task or report what you need.
