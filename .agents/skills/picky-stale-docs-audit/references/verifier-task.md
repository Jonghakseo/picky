# Re-verification of stale-content candidates

Repository: <repo root> (HEAD <short hash>). READ-ONLY: no edits, no builds/tests, do not touch the running app.

Parallel searchers produced the candidates in the file named in your task. Searchers can be wrong (wrong line, misread code, missed an intentional historical note, missed a newer decision). Independently re-check each assigned candidate from scratch:
1. Open the cited doc location and read surrounding context (is it explicitly dated/historical/archived? does the doc itself explain the legacy term?).
2. Find the code / git history that confirms or refutes. Use rg, git log, git log -S, git show.
3. Decide a verdict:
   - CONFIRMED: stale, should be fixed. Give the exact file:line(s) to change and the precise corrected wording/target (short).
   - PARTIAL: some of the claim is right; say exactly what part.
   - REJECTED: not stale (explain why, e.g. intentionally historical).
   - NEEDS-USER: correct fix depends on a decision only the user can make.
4. Also note any closely related stale spot you notice nearby (same root cause), but do not go hunting broadly.

Reply format per candidate:
### <ID> — <VERDICT>
- Evidence: ...
- Fix (file:line → new content/target): ...
- Priority: high (misleads agents/users or wrong behavior) | medium | low (cosmetic/date)
