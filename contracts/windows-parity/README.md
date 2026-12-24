# Windows parity ledger

The checklist the Windows client is measured against (`docs/multi-platform-plan.md`, section 10.6). `ledger.jsonl`
holds one JSON object per line: 5,762 behaviors a user can meet in the macOS app, read from the Swift sources under
`Picky/` at commit `800ad0bf4` (2026-12-24). The Windows port is finished when every row is tied to a passing test or
to a difference the owner approved.

## Row

| Field | Meaning |
|---|---|
| `id` | Stable id, `P<chunk>-<number>` (`P05-019`). Never reused or renumbered |
| `chunk`, `area` | Where the behavior was found: one of 26 slices of `Picky/`, and the screen or feature inside it |
| `behavior` | Trigger and what the user experiences, with the numbers that define it (sizes, durations, keys) |
| `swift` | Swift file and symbol that implement it on macOS |
| `macApis`, `hostLink`, `persisted`, `pinnedBy` | Apple APIs used, the Host command or setting behind it, where state is kept, tests or fixtures that pin it today |
| `class` | `W` web UI only, `W+S` web UI plus a small shell API, `N` native OS integration, `H` already in the Host, `X` macOS-only concept that needs a Windows decision |
| `windowsNotes` | What makes parity hard. A proposal, not a verified fact |

The rows describe macOS behavior; they were written by reading code, not by running it. A row that turns out wrong is
corrected in place, keeping its id. Rows are not added when the macOS app gains features: this file is the baseline of
the port, and new macOS work reaches Windows through the normal change that adds it.

## Citing a row

A test that proves a behavior on the Windows side names the rows in a comment directly above it:

```ts
// parity: P05-019, P05-020
it("passes clicks outside the drawn dock to the app underneath", ...)
```

`node scripts/check-windows-parity.mjs` reads the ledger and every `// parity:` comment under `web/` and `agentd/src/`.
It fails on an id that does not exist or a malformed ledger line, and prints how many rows of each chunk and class are
cited. `--uncited <chunk>` lists the rows of one chunk that no test cites yet.
