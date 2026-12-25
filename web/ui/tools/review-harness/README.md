# Review window harness

The review window (`web/ui/src/review/`) on fixture data, without a Host or a shell. `page.tsx` stands in for the hosting page:
it keeps the state and answers the window's questions from a scene of `scenes.ts`.

- `pnpm --dir web/ui run review` serves it and prints the address. The first page lists the scenes: the review of the Mac's
  reference pictures, every kind of row, 50,000 rows, 64 MiB, and each diff recorded in `contracts/repository/`. `theme=dark`,
  `layout=split`, `wrap`, `lang=en` and `scale=1.5` go in the address too.
- `pnpm --dir web/ui run check:review [part of a name]` works the window in headless Chrome like a reader.
  `changes-checks.mjs` goes through the Changes viewer row kind by row kind, `window-checks.mjs` through the bars and controls around it.
- `pnpm --dir web/ui run check:review-speed` is spike F1 (risk R-54): 50,000 rows and 60 MiB on a processor slowed down four
  times. It fails when a scroll's p95 frame takes more than 16 ms, when the top line moves, or when copied text differs.
- `compare.mjs --refs DIR --out DIR` draws the states of the Mac's reference pictures and writes sheets with the difference.

## What a page that hosts the window does

`web/desktop/src/review/` is that page.

`ReviewWindow` (`src/review/ReviewWindow.tsx`) asks for everything through `actions` and never loads by itself. The page:

- imports `styles/tokens.css`, `desktop-tokens.css`, `desktop-fonts.css` and `src/review/review.css`;
- asks the Host's repository questions, turns answers into models with `model/documents.ts`, and passes them through
  `receiveDiff` and `receiveNewSide`. Loading order, caches and dropped late answers are its own;
- runs `hasChanges` every `CHANGE_CHECK_MS` while the window is in front, with an `AnswerMemory` for the fingerprints;
- waits `TIMELINE_SETTLE_MS` before it loads a pick that `settles`, and saves unsent comments and the note;
- calls `buildSyntaxWorker` (`tools/syntax/build.mjs`) in its build and passes a `SyntaxService` on that worker;
- replaces copy that names the Mac (Finder, the Command key) in its own string table.
