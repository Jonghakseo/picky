# Stale-content hunt: common instructions

Repository: <repo root> (HEAD <short hash>, <date>). READ-ONLY. Do not edit, create, commit, or run builds/tests. Do not touch the running Picky app or its daemons.

Your area is given in the task text.

## Goal
Find statements in guidance/documentation (and code comments / user-facing help text) that no longer match the current code or repository state. "Stale" means one of:
1. A referenced path, file, symbol, function, type, script, CLI command, flag, setting key, or env var that does not exist anymore (or was renamed/moved).
2. A described behavior or default that the current code contradicts (e.g. doc says "off by default" but code defaults to on; doc says "not built yet" but it is built; doc says X lives in A but it moved to B).
3. A status/progress statement that git history shows is outdated ("step 3 in progress", "until U5", "not yet connected", dates/version pins that changed).
4. Internal contradictions between two current guidance documents about the same behavior.

NOT stale: plans/proposals that are clearly marked historical or archived (docs/archive/**, design/proposals/** unless they claim current status), intentionally retained legacy aliases that the doc itself explains, personal style choices.

## How
- Use `rg`, `ls`, `git log --oneline -- <path>`, `git log -S '<term>' --oneline` to verify. For each referenced path, check it exists. For each behavioral claim, find the code that implements it and read it.
- Prefer precision over volume. Every candidate MUST have concrete evidence (command + output summary, or file:line of the contradicting code). Drop anything you cannot ground.
- Budget: aim for the strongest 5-20 candidates in your area. Do not report trivial typos.

## Output format (reply text only, no files)
For each candidate:
```
### C<n>. <short title>
- Location: <doc file>:<line>
- Claim (quote, short):
- Reality: <what the code/repo actually shows>
- Evidence: <commands run + key output, or file:line>
- Kind: missing-ref | behavior-mismatch | outdated-status | contradiction
- Confidence: high | medium | low
- Suggested fix: <one line>
```
End with a list of things you checked that were fine (one line each, brief) so coverage is visible.
