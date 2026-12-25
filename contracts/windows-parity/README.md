# Windows parity ledger

The checklist the Windows client is measured against (`docs/multi-platform-plan.md`, section 10.6). `ledger.jsonl`
holds one JSON object per line: 5,765 behaviors a user can meet in the macOS app, read from the Swift sources under
`Picky/` at commit `800ad0bf4` (2026-12-24). The Windows port is finished when every row is tied to a passing test that
proves it (see "The audit") or to a difference the owner approved.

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

## Recording a difference

`differences.jsonl` holds the rows Windows does not meet as they are written, one JSON object per line:

| Field | Meaning |
|---|---|
| `id` | The ledger row |
| `status` | `proposed`, or `approved` once the owner said yes. **Only the owner approves**; everyone else writes `proposed` |
| `windows` | What Windows does instead, or `nothing` |
| `reason` | Why: Windows has no such thing, or the macOS behavior would be wrong there. Saving work is not a reason |
| `package` | The work package that builds the Windows side. Left out when nothing is built |

A row Windows can meet with a counterpart of its own (the notification area for the menu bar) is not a difference: its test cites it.
A test of a difference's Windows side does not cite the row. A row leaves this file when a test proves it after all.

## The audit

A citation says that a test names a row, not that the test proves it. `audit.jsonl` holds what a reader other than the
test's author found for each cited row, with the row, its Swift source and the cited test side by side:

| Field | Meaning |
|---|---|
| `id` | The ledger row |
| `verdict` | `proves`: the test fails when any clause of the row is broken. `partial`: it asserts some of the clauses. `does-not-prove`: it runs the code and asserts nothing the row says. `wrong-layer`: it proves a function or a stand-in, not what the user meets |
| `inProduct` | `false` when the tested part is not reached by the pages, windows and commands that ship: a component only a harness mounts, a command nothing sends |
| `missing` | For a verdict other than `proves`: the clause that is not asserted |

Only an audit writes this file. Whoever repairs a row does not edit its finding: the row keeps the old one until it is read
again, so the counts err on the low side. A finding for a row that is no longer cited is ignored.

## Checking

`node scripts/check-windows-parity.mjs` reads both files and every `// parity:` comment under `web/` and `agentd/src/`. It fails
on an id that does not exist, a malformed line, and a row that is both cited and a difference. It prints how many rows of each
chunk are cited, approved, proposed and open, and how many of the cited ones the audit found proven on a path the product
takes. Its last line counts the rest: proven in part, not proven, tested outside the product, not read yet. `--uncited <chunk>`
lists the open rows of one chunk, `--differences` the differences, `--unproven <chunk>` the cited rows that are not proven,
with what is missing.
