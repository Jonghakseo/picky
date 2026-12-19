# Weekly upstream review

A project-scoped Pi cron job runs this every Sunday at 14:00 KST. It looks for upstream features and fixes Picky could adopt from the projects in `watchlist.json`. Security fixes are not its job: Renovate opens those PRs as soon as GitHub reports them (`vulnerabilityAlerts` in `renovate.json`, Dependabot alerts on the repository).

The job's guard runs `scripts/third-party-upstream-report.mjs`, which writes `build/third-party-review/report.json` and skips the run when no upstream changed since the last review. The last review is the newest issue labelled `third-party-review`; its hidden state comment holds the time each upstream was last checked.

## Steps

1. Read `build/third-party-review/report.json`. If it is missing or older than an hour, run `node scripts/third-party-upstream-report.mjs --out build/third-party-review/report.json`.
2. For every upstream with items, read what changed: `gh release view <tag> --repo <repo>` for releases, the package changelog or `gh api repos/<repo>/compare/<old>...<new>` for npm versions, and commit messages for commit items. Skip pre-releases unless they announce something Picky waits for. Exception: cua-driver (`trycua/cua`, tag prefix `cua-driver-rs-v`) marks every `cua-driver-rs-v*` release as a pre-release, including the ones Picky pins; read them as normal releases. An upstream marked `Incomplete` hit the report's page cap (`truncated` in report.json) and its review state was not advanced: list the missing older releases by hand (`gh release list --repo <repo> --limit 2000 --json tagName,publishedAt`), cover them in the issue, then set that upstream's `since` in the state comment you post to the report's `generatedAt`.
3. Judge each change against the watchlist entry's `usedFor` and `watchFor`, and open the `usedIn` code when needed. Sort each upstream into one of:
   - **적용 추천**: a feature, fix, or removable workaround that touches how Picky uses this project. Say what to change and where.
   - **참고**: worth knowing (behavior change, new direction, an idea for a reference project), no action now.
   - **무관**: everything else. Count these; do not describe them.
   Version bumps with no relevant change are 무관 even when Renovate will open a PR for them. Mention a security fix only when it changes a recommendation.
4. Create one GitHub issue in Korean:
   - `gh issue create --repo Jonghakseo/picky --label third-party-review --title "서드파티 업스트림 주간 검토 YYYY-MM-DD" --body-file <file>`
   - Body: a one-line summary (counts per category), `## 적용 추천` (per item: upstream and version with link, what changed, why it matters for Picky, files to touch, rough size), `## 참고`, `## 무관` (one line with the count and upstream names), and failed lookups if any.
   - End the body with the report's `nextStateComment` exactly as written. Without it the next run re-reports the same changes.
   - Create the issue even when nothing is recommended, so the state moves forward.
5. Leave a Picky inbox item that points to the issue:
   `picky inbox-add "서드파티 주간 검토: 적용 추천 N건" --key third-party-weekly-review --source third-party-review --body-file <file>`
   The body lists the 적용 추천 titles and the issue URL. If Picky is not running and the command fails, add a line saying so at the end of the issue (`gh issue comment`).
6. Do not change code, open PRs, or edit the watchlist. Adoption happens in a separate, user-approved change.
