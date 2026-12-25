# Private repo + picky.day distribution migration (work log)

Goal: make `Jonghakseo/picky` private and ship the dmg and Sparkle updates from `dl.picky.day` (Cloudflare R2) instead of GitHub Releases. This file is the running log; update it whenever a step changes state so the work can resume from any machine or session.

Status legend: `[x]` done and verified, `[~]` in progress or partly done, `[ ]` not started, `[?]` needs a decision.

Last updated: 2026-12-25

**Current state:** the migration is complete. The repository was private from 2026-10-17 to 2026-12-25 and is public again; installs still read `https://dl.picky.day/appcast.xml`, R2 keeps only the newest 3 betas, and releases run from `scripts/release-local.sh`. The rollout instructions below are historical records, not steps to repeat. Since 2026-12-16 the release script writes nothing to GitHub Releases: no release, asset, notes, or `auto-update` appcast. Slack and the script's last line link the `dl.picky.day` DMG. Nothing in this migration remains open.

## Why the order matters

Every installed Picky reads `SUFeedURL` from its own `Info.plist`; before 0.17.0 that was `https://github.com/Jonghakseo/picky/releases/download/auto-update/appcast.xml`. Once the repo is private that URL returns 404 to anonymous clients, so any install still on an old build stops receiving updates forever. The feed URL change must therefore ship **through the old GitHub feed** first, and the repo goes private only after users have moved to a build that reads `dl.picky.day`.

```mermaid
flowchart LR
  A[R2 + dl.picky.day ready] --> B[Release script publishes to GitHub AND R2]
  B --> C[R2 feed has the latest stable + beta items]
  C --> D[Release with SUFeedURL = dl.picky.day, shipped via both feeds]
  D --> E[Wait for adoption]
  E --> G[Repo private]
  G --> F[GitHub publishing dropped 2026-12-16]
```

## Cloudflare (account `<maintainer-email>'s Account`, id `<cloudflare-account-id>`)

- [x] R2 subscription activated (free tier: 10 GB storage, zero egress).
- [x] Bucket `picky-releases` (location Automatic, placed in APAC).
- [x] R2 API token `picky-gha-release-upload`: Object Read & Write, scoped to `picky-releases` only, no expiry. Credentials live outside the repo at `~/.config/picky/r2-release-credentials.env` (mode 600; keys `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET`). Never commit or print these.
- [x] Domain `picky.day` bought; zone id `4e40123331682498234fc5f8f342d6e1`, Cloudflare nameservers.
- [x] Custom domain `dl.picky.day` attached to the bucket (min TLS 1.2; ownership + SSL active).
- [x] Zone cache rule (`http_request_cache_settings` entrypoint): `dl.picky.day/appcast.xml` is never edge-cached.
- [x] Verified with throwaway objects (deleted afterwards): appcast `200`, `cf-cache-status: DYNAMIC`, overwrite visible on the next request; zip `MISS` then `HIT`, body identical; unknown key and `/` return `404` (no listing); TLS 1.1 rejected.
- [x] Retention: R2 lifecycle rules are age-based only, which could delete the newest beta zip that the feed still points at. Old betas are pruned from the release script instead (`scripts/prune-r2-betas.sh`, newest 3 kept; see "Decisions before going private").
- [x] Zone setting `browser_cache_ttl` = 0 (respect origin headers). The default 4 h override had turned `Picky.dmg`'s `max-age=300` into `max-age=14400`.
- [x] Landing page: `picky.day` is served by the `picky-day` Worker (static assets, source in `picky-day/`, deploy with `cf deploy` there; see `picky-day/README.md`). It replaced the earlier placeholder (R2 custom domain + `http_request_transform` rewrite to an R2 `index.html`), both removed on 2026-10-17. `picky.day/Picky.dmg`, `/latest.json`, and `/appcast.xml` redirect (302) to `dl.picky.day`. Shipped builds open `https://picky.day` from the reinstall and share buttons, so the root must keep working.
- [x] Bucket CORS rule `picky-day-site`: `GET`/`HEAD` from `https://picky.day` and local dev origins, so the page can read `dl.picky.day/latest.json`.

### Upload contract (enforced by `scripts/publish-r2-release.sh`)

| Key | Cache-Control | Content-Type |
| --- | --- | --- |
| `appcast.xml` | `no-cache` | `application/xml` |
| `releases/<tag>/<dmg>` | `public, max-age=31536000, immutable` | `application/x-apple-diskimage` |
| `releases/<tag>/<update zip>` | `public, max-age=31536000, immutable` | `application/zip` |
| `Picky.dmg` (newest stable) | `public, max-age=300` | `application/x-apple-diskimage` |
| `latest.json` (newest stable) | `no-cache` | `application/json` |

Public URLs are `https://dl.picky.day/<key>` . The script uploads the feed last and then checks that the public feed lists the new build. It bootstraps a feed only when `appcast.xml` is missing (HTTP 404); any other read error aborts without touching the feed. `PICKY_R2_KEY_PREFIX` puts every key under a throwaway prefix for local tests.

### CLI access

`cf` (Cloudflare CLI, `npm i -g cf`, 1.0.0-beta.18). The `picky` auth profile (`<maintainer-email>`) is bound to this repo directory with `cf auth activate picky`; the `default` profile is the employer's account and must not be used for this work. Pass `--profile picky` explicitly when running outside the repo.

The S3 API endpoint returned TLS handshake failures for roughly 15 minutes right after the R2 subscription was activated, then started working. Nothing needed to change.

## Release pipeline

History: the R2 step was first added to the GitHub Actions release workflow (`f505be97d`), then the whole pipeline moved to `scripts/release-local.sh` on this Mac (see "CI moved to local" below).

- [x] `scripts/publish-r2-release.sh`: dmg + update zip under `releases/<tag>/`, R2 appcast, stable `Picky.dmg` + `latest.json`, public feed re-read. Called by `scripts/release-local.sh` after the gates; it is the only publish step.
- [x] `scripts/update-sparkle-appcast.py --channel-link` (feed `<link>` for a new feed; R2 uses `https://picky.day`).
- [x] Publish script verified against the real bucket under `_smoke/` prefixes (deleted afterwards): beta bootstrap, stable publish, rerun of the same build replaces its item, enclosure URLs, cache headers, `latest.json`, and a forced `head-object` 403 aborts with the feed unchanged.
- [x] GitHub secrets `PICKY_R2_*` registered on 2026-10-17. No workflow reads them since the move to local; kept as a backup.
- [x] Seeded the R2 feed with the newest GitHub stable (0.15.0, build 2097) and beta (0.16.2-beta.1, build 2183) through `scripts/publish-r2-release.sh`, reusing their original EdDSA signatures. The R2 zips match the GitHub assets byte for byte (SHA-256), so the signatures stay valid; `Picky.dmg` and `latest.json` point at 0.15.0.
- [x] First real release with `scripts/release-local.sh`: `0.17.0-beta.1` (build 2188). UI gate succeeded, GitHub Release has the dmg, zip, and notes block, both appcasts list 2188 first, the R2 zip matches the locally signed zip.
- [x] Prune old betas on R2 (keep the newest 3): `scripts/prune-r2-betas.sh`, called at the end of `scripts/publish-r2-release.sh`.
- [x] Dropped the GitHub upload, `auto-update` appcast, and release-notes steps from `scripts/release-local.sh` (2026-12-16). Slack and the final log line link the `dl.picky.day` DMG, the notary submission ID moved into the Slack notice, and `scripts/check-distribution-health.py` lost `--github-feed`.

## App changes (one intermediate release)

Do not ship before the R2 feed contains the latest stable and beta items, or upgraded users would land on an empty feed.

- [x] `Picky/Info.plist` `SUFeedURL` -> `https://dl.picky.day/appcast.xml`.
- [x] `Picky/App/DaemonHealth/PickyDaemonHealthPresentation.swift` `downloadPageURL` (reinstall link) -> `https://picky.day`.
- [x] `Picky/Hub/Pages/PickyHubDashboardPage.swift` `homepage` (share/copy link) -> `https://picky.day`.
- [x] Shipped as beta `0.17.0-beta.1` and stable `0.17.0` (same commit `88fd5076a`, build 2188; stable UI gate run 39008566731). Both feeds list 2188 on both channels, GitHub Latest is `0.17.0`, and `latest.json` says 0.17.0. Old installs pick it up from GitHub and read R2 from then on.
- [x] Before going private, wait until most installs had moved (done: all installs reported 0.17.1 or later, see "Decisions before going private"; the repo went private on 2026-10-17). Method, kept for reference: compare GitHub update-zip download counts for `0.17.0`/`0.17.0-beta.1` with the previous releases' counts (see the chat on 2026-10-17) and track with `scripts/dl-stats.sh [HOURS]`: distinct IPs fetching `dl.picky.day/appcast.xml` with Sparkle's `Picky/<version> Sparkle/<version>` User-Agent (active installs per version; IPs are not people) plus per-release download counts. It reads Cloudflare GraphQL analytics (Free plan: client IP, path, and User-Agent available, 31-day retention, 30 days per query, unsampled at this volume) with the zone-scoped token `picky-dl-analytics-read` stored in `~/.config/picky/cf-analytics.env`. This was the adoption gate for the completed switch, not a pending visibility change.
- Keep unchanged: Sparkle EdDSA key, bundle identifier.

## CI moved to local (2026-10-17)

Last 30 days before the move (2026-09-15 to 2026-10-15, wall time incl. queue): release workflow 81 runs about 2,450 min (macOS), isolated UI tests 186 runs about 1,460 min (macOS), agentd tests + lint about 310 min (Linux). Private repos bill macOS at 10x; the free 2,000 min covers about 200 macOS minutes.

Decisions (user, 2026-10-17):

- [x] Release: local script `scripts/release-local.sh` (not a self-hosted runner; a self-hosted runner on a public repo would run outside PR code on this Mac). It builds the tag in `~/Library/Caches/Picky/release-worktree`, signs with the keychain Developer ID (team `84KNP3KS9U`, same as shipped builds), notarizes with keychain profile `picky-notary`, signs the update zip with the keychain Sparkle key, and reads `~/.config/picky/release.env` (Slack values copied from the shipped 0.16.2-beta.1 bundle).
- [x] WindowServer UI gate: stays on GitHub-hosted `macos-15` (policy in `docs/test-desktop-isolation.md`), now `workflow_dispatch` only. The release script dispatches it for the tag and waits before publishing. Push/PR no longer run it.
- [x] `agentd-lint.yml`, `agentd-tests.yml`, `beta-notarized-release.yml` deleted. `scripts/pre-push-checks.sh` already ran the same checks; it now also runs `test:lint-rules`, the one check only the lint workflow had. The release script reruns agentd typecheck/tests on the tag source.
- [x] `scripts/release-local.sh 0.16.2-beta.1 --build-only` (34 min): agentd tests 2158 + 472 passed, helper tests 92 OK, Release build, DMG notarization `Accepted` (submission `22281ce3-68c5-4e7b-9a2e-8b4f45387a3c`), DMG and app stapled, Gatekeeper `Notarized Developer ID`, team `84KNP3KS9U`, channel beta, build 2183 (same as the CI build), feedback Slack values baked in, and the update zip's EdDSA signature verifies with the keychain key whose public half equals `SUPublicEDKey`. The publish half (gate wait, GitHub Release, appcasts, notes, Slack) has not run yet.

## Decisions before going private (2026-10-17)

All installs reported 0.17.1 or later, so the GitHub feed is no longer needed by any client.

- [x] UI gate runs for stable releases only (`scripts/release-local.sh`); beta and alpha skip it to save billed macOS minutes. Same-commit stable promotion still has to pass it.
- [x] Ruleset "main: owner-only updates" (id 24834552: branch `refs/heads/main`, rules `update` and `pull_request`) deleted; GitHub Free does not enforce rulesets on private repos and the user chose not to subscribe to Pro.
- [x] GitHub Releases and the `auto-update` appcast stayed as a private archive until 2026-12-16, when the release script stopped writing them (see "Release pipeline").
- [x] R2 keeps only the newest 3 betas (`scripts/prune-r2-betas.sh`, run at the end of every `publish-r2-release.sh`; `PICKY_R2_KEEP_BETAS`). It drops the old items from the R2 appcast, re-reads the public feed, then deletes `releases/<tag>/`. Stable releases are never pruned. Three because the install gate installs over the previous beta. Verified on the real bucket under a `_smoke/` prefix.
- [x] Bug reports: in-app Slack feedback only.
- [x] License: proprietary (`LICENSE`, "All rights reserved", with a use grant for official builds); `THIRD_PARTY_NOTICES.md`, READMEs, and `package.json` (`UNLICENSED`) updated. Sources published under Apache-2.0 before 2026-10-17 stay Apache for those who received them. The text was drafted without legal review.
- [x] Obfuscation: `scripts/package-agentd-runtime.sh` now drops `build/`, `lint/`, `scratch/`, `scripts/`, `vendor/` from the bundled agentd and minifies `dist` with esbuild (`scripts/minify-agentd-dist.mjs`; per file, `keepNames`, no comments or source maps; `dist/web` is already minified). About 2.2 MB to 1.2 MB of JS. `PICKY_SKIP_AGENTD_MINIFY=1` keeps readable output for debugging. Verified with `scripts/verify-packaged-async-runtime.mjs` (real Pi runtime, both async providers): PASS. This is minification, not strong obfuscation: module structure, strings, and prompts stay readable.
- [x] Pre-switch audit (four parallel searchers over docs, site and guides, app and runtime, tooling): no runtime fetches from the repo; the distribution check's anonymous GitHub feed fetch was the one blocker and is now opt-in (`12429e2bb`); public-repo copy removed and picky.day redeployed (`36c815bba`).
- [x] Repo made private on 2026-10-17 (`gh repo edit --visibility private`). Anonymous requests to the repo and the old feed return 404; the authenticated archive feed still reads; `check-distribution-health.py` passes. Stars (10) were erased as GitHub documents.

## Going private (the switch itself, done 2026-10-17)

Record of the steps. They ran after the intermediate release was out and adopted; do not run step 1 again.

1. `gh repo edit Jonghakseo/picky --visibility private --accept-visibility-change-consequences`.
2. Leave the release script's GitHub upload and `auto-update` steps in place for now; they still work on a private repo and keep a private archive. (Removed on 2026-12-16, see "Release pipeline".)
3. Installs that never took the intermediate release lose updates; they reinstall from `https://picky.day`.

## Repo settings and docs

- [x] Ruleset "main: owner-only updates" was not enforced on private repos under GitHub Free, so it was deleted (see "Decisions before going private").
- [x] Bug reports: issues disappear for outsiders; in-app Slack feedback remains (decided: in-app Slack feedback only).
- [x] `runbook/release.md`, `runbook/rollback.md` (R2 commands), and `docs/auto-update.md` describe the R2 feed as the only one written; the GitHub `auto-update` feed is described as a fixed bridge.
- [x] README download links: `README.md` and `README.ko.md` point to `https://picky.day`. `docs/release-readiness-checklist.md` has no GitHub download link left to switch.

## GitHub release cleanup (2026-12-16)

Before going public, the old GitHub release files were removed (user decision: delete the DMG and zip assets, keep the releases, notes, and tags). Backup outside the repo: `~/Documents/picky-release-backup/` (`releases-full.json` with every release, note, and asset download count; `releases-assets.csv`; the old `auto-update` `appcast.xml`; the R2 feed of that day; `delete-log.txt`). Files that existed only on GitHub (about 90 GB: 324 old betas and 20 stables before 0.15.0) were not kept.

- [x] `auto-update` now holds only a bridge `appcast.xml`: one stable and one beta item, both 0.23.23 (3824). Since 2026-12-17 both enclosures point at the stable `dl.picky.day` zip (`releases/0.23.23/`) with its EdDSA signature and length. Stable releases are never pruned from R2, so the bridge keeps working; old beta installs (allowed channel `beta` only) take that stable build and stay on the stable channel from then on. The earlier beta item pointed at the `0.23.23-beta.2` zip, which R2 prunes after three more betas.
- [x] Release notes edited (bodies only; tags, titles, prerelease, Latest, and assets unchanged): in the notarized-build block the `Apple notary submission ID` and `UI gate:` lines were removed; download links of every beta and of every stable that no longer answers became `Download: no longer available. Get the current version at https://picky.day`, without the `Install:` steps (stable `dl.picky.day` links that answer stay); notes with Korean were translated to English, and version-bump memos in them were dropped. `auto-update` was renamed "Update feed for Picky builds before 0.17.0" with a short body. Original bodies: `releases-before-notes-edit.json` in the backup; the one-off scripts, new bodies, diffs, and `apply-log.txt` are in its `notes-edit/`. To undo one release, `gh release edit <tag> --notes-file` with its `body` from that JSON.
- [x] Second pass: the `Version:` / `Version note:` paragraphs (version-bump reasoning) were removed from the English notes too. Where one carried something a user needs, it became a plain sentence: a downgrade warning (`Compatibility: ...`), a promotion (`Same commit as ...`), a tag that was never published, or a known limit. Failed UI gate remarks were cut from the 0.20.4 and 0.19.20 notes. Bodies before this pass: `releases-before-memo-edit.json`; script, diffs, and log in `notes-edit/memo/`.
- [x] After the repository went public (2026-12-25), checked from a signed-out client; every line gave the expected result:

  ```bash
  curl -sI https://github.com/Jonghakseo/picky/releases/download/auto-update/appcast.xml | head -1   # 302, then 200
  curl -sL https://github.com/Jonghakseo/picky/releases/download/auto-update/appcast.xml | grep -c '<item>'   # 2
  curl -sI -L https://github.com/Jonghakseo/picky/releases/download/0.23.23/Picky-0.23.23-stable.3824-c3f8c10c-20261216T060730Z-update.zip | grep HTTP   # ends in 404
  gh api 'repos/Jonghakseo/picky/releases?per_page=100' --paginate --jq '.[].assets[].name' | sort | uniq -c   # only appcast.xml
  python3 scripts/check-distribution-health.py
  ```

## Formerly deferred decisions (resolved)

- [x] License change (`LICENSE`, first line of `THIRD_PARTY_NOTICES.md`): decided and applied as proprietary on 2026-10-17, drafted without legal review (see "Decisions before going private"). Versions already published under Apache 2.0 stay Apache 2.0. An EULA is not part of this record.
- [x] `Contents/Resources/agentd/dist` is now minified by `scripts/minify-agentd-dist.mjs` (see "Decisions before going private"). That is minification, not strong obfuscation.

## Log

- 2026-10-15: R2 activated, bucket + scoped token created (browser subagent), S3 access verified after the activation delay.
- 2026-10-16: `picky.day` bought; `cf` profile `picky` bound to the repo; `dl.picky.day` attached; appcast no-cache rule added; public download verified.
- 2026-10-16: Started the R2 mirror step in the release workflow.
- 2026-10-17: Publish script + workflow step verified; browser cache TTL fixed; `picky.day` placeholder page live; GitHub R2 secrets registered; app URLs switched; runbooks updated; R2 feed seeded with 0.15.0 (stable) and 0.16.2-beta.1. Infra commit `f505be97d`.
- 2026-10-17: CI moved to local: `scripts/release-local.sh`, UI gate dispatch-only, agentd and release workflows deleted, runbooks/docs/AGENTS.md updated.
- 2026-10-17: Local build-only release run of 0.16.2-beta.1 passed (details under "CI moved to local").
- 2026-10-17: `0.17.0-beta.1` released with `scripts/release-local.sh` (first local release; UI gate run 39007078061; both feeds list build 2188). `picky.day` moved from the R2 placeholder to the `picky-day` Worker; bucket CORS added.
- 2026-10-17: Stable `0.17.0` released locally (build 2188).
- 2026-10-17: Added `scripts/dl-stats.sh` and the read-only analytics token for install/download tracking.
- 2026-10-17: Sparkle updates to 0.17.0 (build 2188) fail on every install ("Couldn't prepare the Picky update"). The locally built update zip was made with `ditto --sequesterRsrc` from files carrying `com.apple.provenance`, so it holds a `__MACOSX/Picky.app` AppleDouble tree; Sparkle 2.9.1's deep walk reaches that empty bundle before the real one. Fixed for future releases: `scripts/sparkle-update-zip.py` zips without xattrs/AppleDouble and rejects any zip that is not a single `Picky.app/` (called from `scripts/release-local.sh`, tested in `scripts/tests/test_sparkle_update_zip.py`). The published 0.17.0 zips stay broken; a hotfix release with a new build number is still needed.
- 2026-10-17: `dl.picky.day` returned 404 for every key (`x-preview-user-error: true`) after the `picky-day` Worker enabled Cloudflare Previews; the Worker-owned `*.picky.day` wildcard captured the R2 custom domain. Fixed by setting `previews: false` in `picky-day/cloudflare.config.ts` and applying it with `cf workers triggers deploy --prebuilt`; the wildcard record is gone and `appcast.xml`, `latest.json`, `Picky.dmg`, and the update zips return 200 again. Previews stay disabled (see `picky-day/README.md`).
- 2026-10-17: Hotfix `0.17.1-beta.1` and `0.17.1` (build 2198, commit `8900fd312`) released with the clean update zip. A real Sparkle install (sparkle CLI) succeeded from 0.16.2 (2183) and 0.17.0 (2188) through both feeds.
- 2026-10-17: Release guards added after the two outages. `scripts/release-local.sh` now installs the signed update zip over the previous published build of the channel with Sparkle's own updater before anything is published (`scripts/sparkle-install-smoke.py`; it reproduces the 0.17.0 failure as error 4005), and reads back every public endpoint after publishing (`scripts/check-distribution-health.py`, also run by `pnpm run deploy` in `picky-day/`). `scripts/tests/test_picky_day_domains.py` fails pre-push if Cloudflare Previews are turned back on for picky.day.
- 2026-10-17: Scheduled monitoring: LaunchAgent `com.picky.distribution-health` on the maintainer Mac runs the distribution check every 10 minutes and alerts the release Slack channel after two failed runs in a row (`scripts/distribution-health-monitor.py`, installed by `scripts/install-distribution-health-monitor.sh`). This covers Cloudflare/R2/DNS changes made outside the release script and `pnpm run deploy`.
- 2026-10-17: Pre-private decisions applied: stable-only UI gate, ruleset deleted, R2 beta pruning, proprietary license, agentd minification.
- 2026-10-17: Repository switched to private after the audit.
- 2026-12-16: `scripts/release-local.sh` stopped writing GitHub Releases (release, DMG and zip assets, notes block, `--latest`, `auto-update` appcast); `--notes-file` removed, Slack links the `dl.picky.day` DMG. Old releases and the `auto-update` feed backed up to `~/Documents/picky-release-backup/` (outside the repo).
- 2026-12-16: GitHub release cleanup: 786 DMG and zip assets deleted from 392 releases (0 failures, see `delete-log.txt` in the backup); 411 releases, notes, and tags kept; `auto-update` holds only the bridge `appcast.xml`. `check-distribution-health.py` passed afterwards.
- 2026-12-16: GitHub release notes edited before going public: 394 bodies (348 dead or beta download links replaced, 44 live stable links kept, 392 notary ID and 108 UI gate lines removed, 57 notes translated from Korean) plus the `auto-update` title and body, 0 failures. Afterwards no note has Korean, a notary ID, or a dead download link; tags, prerelease, Latest (0.23.23), and assets matched the backup; `check-distribution-health.py` passed.
- 2026-12-16: Second notes pass: 83 bodies (64 version memos removed, 17 rewritten as user-facing sentences, 2 UI gate remarks cut), 0 failures. Afterwards no note has a version memo or a UI gate paragraph, the first pass's checks still hold, and `check-distribution-health.py` passed.
- 2026-12-17: Bridge beta item repointed at the stable 0.23.23 zip (user decision, so pruning `0.23.23-beta.2` cannot break it). The new `appcast.xml` matches `bridge-appcast-beta-to-stable.xml` in the backup; the previous feed and release list are saved there as `*-before-bridge-edit-20261217T101234Z.*`. Releases, notes, and tags stay (user decision).
- 2026-12-25: Repository switched back to public. The old `auto-update` feed answers signed-out clients again with its two bridge items, the deleted GitHub zip returns 404, and `check-distribution-health.py` passed.
