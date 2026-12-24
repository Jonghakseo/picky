# HUD panels harness

The panels beside the conversation (`web/ui/src/hud-panels/`) on fixture data, without a Host or a shell. `page.tsx` stands in for
the hosting page, `scenes.ts` has the data.

- `pnpm --dir web/ui run hud-panels` serves it and prints the address, whose first page lists the scenes: work process, every kind
  of tool call, tool history, reports, toasts and cards, files and links, archived Pickles, each phase of the meeting card, the
  hand-off sheet. `theme=dark`, `lang=en` and `scale=1.5` go in the address.
- `pnpm --dir web/ui run check:hud-panels [part of a name]` works them in headless Chrome.
- `compare.mjs --refs RENDER_GALLERY --out DIR` measures the work process against the Mac's pictures. No other panel has one: their
  sizes come from the Swift layout code and the design tokens.

## What a page that hosts the panels does

- It imports `styles/tokens.css`, `desktop-tokens.css`, `desktop-fonts.css`, `room/styles/room.css` (reports and summaries are the
  room's Markdown) and `hud-panels/hud-panels.css`, in that order.
- It marks what is under the pointer with `data-hover`, as `web/desktop/src/page/hover.ts` does. The panels never say `:hover`.
- It gives `place` (home and session folder); paths come back absolute, in the system's own form.
- It places windows with the frame functions of `model/` and keeps `ToolDetails`, `ToastSlot`, `ArchiveQueue` and the panel's path.
- Rows marked `data-window-drag` move the window. `--hp-caption-left` and `--hp-caption-right` keep the title rows clear of the
  window's own buttons.
- It replaces copy that names the Mac: `hud.artifactTray.revealPath`, `hud.artifacts.action.reveal`, `hud.report.revealInFinder`,
  `hud.report.outline.help`, `hud.report.search.help`, `hud.report.sidePanel.backHelp`, `hud.report.sidePanel.backToHelp`,
  `hud.toolCall.panel.nextHelp`, `hud.toolCall.panel.previousHelp`, `meeting.card.shortcut.all.detail`,
  `meeting.card.shortcut.rest.detail`, `meeting.card.unavailable.note`.
