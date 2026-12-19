# vcc-ko compactor provenance

This folder holds the summarizer of the vcc-ko compactor, so Picky can compact the main agent's session and summarize
sessions the way vcc-ko would, whether or not the user installed the plugin. Two uses:

- `main-compaction.ts` (Picky's own) answers the main session's `session_before_compact` and summarizes a main session
  file for the memo a new main session starts with (restart teardown, built-in tool switch).
- `archive-summary.ts` (Picky's own) summarizes an archived Pickle for memory cleanup without compacting anything.
  Product decision: [`docs/memory-dreaming-archive-plan.md`](../../../../docs/memory-dreaming-archive-plan.md).

- Package: `@ryan_nookpi/pi-extension-vcc-ko@0.2.0`, a Korean-aware fork of [sting8k/pi-vcc](https://github.com/sting8k/pi-vcc)
- Source repository: https://github.com/Jonghakseo/pi-extension (`packages/vcc-ko`)
- npm integrity: `sha512-PDpHXiT66+Lt9wABeE9LG3Fk/wh87cjjENs8cN2e2dZArmYRH36+HdtTxljUn4LPxCuPAv+AEjCKO6EprixirQ==`
- License: MIT, see [`LICENSE`](LICENSE)

## What was copied

`core/` and `extract/` plus `types.ts` and `sections.ts` are the package's `src/` files that
`compileRankedWithState` (`core/summarize.ts`) needs, and `core/token-estimate.ts` that the hook's cut uses, byte for
byte except two changes. Relative imports end in `.js`
instead of `.ts`, because agentd compiles with `tsc` under NodeNext. `core/content.ts` leaves out `isContentBearing`
and `extractToolCallText`, which vcc-ko ported from [k0valik/pi-blackhole](https://github.com/k0valik/pi-blackhole)
for recall search and drill-down; nothing copied here calls them, so no pi-blackhole code is in this folder. Upstream formatting (tabs) is kept so the files
diff cleanly against a newer package. `.oxlintrc.json` turns off the complexity, function-length, and explicit-`any` rules for these two
folders only, for the same reason.

Not copied: the compaction hook file, commands, `session_recall`, recall search, and settings
(`~/.pi/agent/pi-vcc-ko-config.json` is never read or created). Both uses apply the built-in rules, so a user's custom
vcc rules do not change them.

`main-compaction.ts` ports the hook's cut (`collectLiveMessages`, `buildOwnCut`, `applyTailBudget`,
`resolveSmartKeepUserTurns` with smart keep on, the `RANKED_BRIEF_*` budget, token calibration) and keeps its compaction
details shape with `compactor: "pi-vcc-ko"`, so the plugin and Picky can each merge the other's file state. It differs in
the summarizer's input: user turns are reduced to the user's words (no captured screen context), Task results and Pickle
completions become notices, the bootstrap turn is dropped, and its carried memo is merged as the previous summary. It
emits no recall refs and replaces vcc's `session_recall` note with one for Picky's `conversation_history` tool. An
installed plugin still runs its own hook; Pi keeps the last handler's result, and Picky's inline extension loads after
the user's extensions. A `cancel` ends the run at once, but the plugin cancels only when its cut finds too few live
messages, the same rule `main-compaction.ts` applies.

`archive-summary.ts` is Picky's own: it reads the session file without changing it, picks the range, applies the
hook's "too few live messages" refusal, and calls the summarizer with the hook's brief budget at the default
4 characters per token.

## Updating

1. `npm pack @ryan_nookpi/pi-extension-vcc-ko@<version>` and unpack it.
2. Copy the same files over this folder, then rewrite imports:
   `find core extract types.ts sections.ts -name '*.ts' -exec sed -i '' -E 's#(from "\.[^"]*)\.ts"#\1.js"#g' {} +`
   Delete `isContentBearing` and `extractToolCallText` from `core/content.ts` again (and its `PATH_KEYS` import),
   unless something copied now calls them.
3. If `summarize.ts` gained imports, copy those files too. If the hook changed its cut rule (`buildOwnCut`,
   `applyTailBudget`, smart keep) or brief budget (`RANKED_BRIEF_*`), mirror it in `main-compaction.ts` and
   `archive-summary.ts`.
4. Update the version and integrity above, and run `archive-summary.test.ts` and `main-compaction.test.ts`.
