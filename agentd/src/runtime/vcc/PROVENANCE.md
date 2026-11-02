# vcc-ko compactor provenance

This folder holds the summarizer of the vcc-ko compactor, so memory cleanup can summarize an archived Pickle the way
vcc-ko would compact it, whether or not the user installed the plugin. It never compacts a session: it reads the Pi
session file and returns text. Product decision: [`docs/memory-dreaming-archive-plan.md`](../../../../docs/memory-dreaming-archive-plan.md).

- Package: `@ryan_nookpi/pi-extension-vcc-ko@0.2.0`, a Korean-aware fork of [sting8k/pi-vcc](https://github.com/sting8k/pi-vcc)
- Source repository: https://github.com/Jonghakseo/pi-extension (`packages/vcc-ko`)
- npm integrity: `sha512-PDpHXiT66+Lt9wABeE9LG3Fk/wh87cjjENs8cN2e2dZArmYRH36+HdtTxljUn4LPxCuPAv+AEjCKO6EprixirQ==`
- License: MIT, see [`LICENSE`](LICENSE)

## What was copied

`core/` and `extract/` plus `types.ts` and `sections.ts` are the package's `src/` files that
`compileRankedWithState` (`core/summarize.ts`) needs, byte for byte except one change: relative imports end in `.js`
instead of `.ts`, because agentd compiles with `tsc` under NodeNext. Upstream formatting (tabs) is kept so the files
diff cleanly against a newer package. `.oxlintrc.json` turns off the complexity and function-length rules for these
two folders only, for the same reason.

Not copied: the compaction hook, commands, `session_recall`, recall search, settings
(`~/.pi/agent/pi-vcc-ko-config.json` is never read or created), and token calibration. Cleanup always uses the
built-in rules, so a user's custom vcc rules do not change what cleanup reads.

`archive-summary.ts` is Picky's own: it reads the session file without changing it, picks the range, applies the
hook's "too few live messages" refusal, and calls the summarizer with the hook's brief budget at the default
4 characters per token.

## Updating

1. `npm pack @ryan_nookpi/pi-extension-vcc-ko@<version>` and unpack it.
2. Copy the same files over this folder, then rewrite imports:
   `find core extract types.ts sections.ts -name '*.ts' -exec sed -i '' -E 's#(from "\.[^"]*)\.ts"#\1.js"#g' {} +`
3. If `summarize.ts` gained imports, copy those files too. If the hook changed its cancel rule (`buildOwnCut`) or
   brief budget (`RANKED_BRIEF_*`), mirror it in `archive-summary.ts`.
4. Update the version and integrity above, and run `archive-summary.test.ts`.
