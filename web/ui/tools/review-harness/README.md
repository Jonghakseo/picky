# Review window harness

The review window (`web/ui/src/review/`) on fixture data, without a Host or a shell. `page.tsx` stands in for the hosting page:
it keeps the state and answers the window's questions from a scene of `scenes.ts`.

- `pnpm --dir web/ui run review` serves it and prints the address. The first page lists the scenes: the review of the Mac's
  reference pictures, every kind of row, 50,000 rows, 64 MiB, and each diff recorded in `contracts/repository/`. `theme=dark`,
  `layout=split`, `wrap`, `lang=en` and `scale=1.5` go in the address too.
- `pnpm --dir web/ui run check:review [part of a name]` works the window in headless Chrome like a reader.
- `pnpm --dir web/ui run check:review-speed` is spike F1 (risk R-54): 50,000 rows and 60 MiB on a processor slowed down four
  times. It fails when a scroll's p95 frame takes more than 16 ms, when the top line moves, or when copied text differs.
