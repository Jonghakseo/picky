# Private repo + picky.day distribution migration (work log)

Goal: make `Jonghakseo/picky` private and ship the dmg and Sparkle updates from `dl.picky.day` (Cloudflare R2) instead of GitHub Releases. This file is the running log; update it whenever a step changes state so the work can resume from any machine or session.

Status legend: `[x]` done and verified, `[~]` in progress or partly done, `[ ]` not started, `[?]` needs a decision.

Last updated: 2026-10-17

## Why the order matters

Every installed Picky reads `SUFeedURL` from its own `Info.plist`, currently `https://github.com/Jonghakseo/picky/releases/download/auto-update/appcast.xml`. Once the repo is private that URL returns 404 to anonymous clients, so any install still on an old build stops receiving updates forever. The feed URL change must therefore ship **through the old GitHub feed** first, and the repo goes private only after users have moved to a build that reads `dl.picky.day`.

```mermaid
flowchart LR
  A[R2 + dl.picky.day ready] --> B[Workflow publishes to GitHub AND R2]
  B --> C[R2 feed has the latest stable + beta items]
  C --> D[Release with SUFeedURL = dl.picky.day, shipped via both feeds]
  D --> E[Wait for adoption]
  E --> F[Stop GitHub publishing]
  F --> G[Repo private]
```

## Cloudflare (account `Unqocn@gmail.com's Account`, id `7232a7fd7726b6f888a5e2cfa5b87917`)

- [x] R2 subscription activated (free tier: 10 GB storage, zero egress).
- [x] Bucket `picky-releases` (location Automatic, placed in APAC).
- [x] R2 API token `picky-gha-release-upload`: Object Read & Write, scoped to `picky-releases` only, no expiry. Credentials live outside the repo at `~/.config/picky/r2-release-credentials.env` (mode 600; keys `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET`). Never commit or print these.
- [x] Domain `picky.day` bought; zone id `4e40123331682498234fc5f8f342d6e1`, Cloudflare nameservers.
- [x] Custom domain `dl.picky.day` attached to the bucket (min TLS 1.2; ownership + SSL active).
- [x] Zone cache rule (`http_request_cache_settings` entrypoint): `dl.picky.day/appcast.xml` is never edge-cached.
- [x] Verified with throwaway objects (deleted afterwards): appcast `200`, `cf-cache-status: DYNAMIC`, overwrite visible on the next request; zip `MISS` then `HIT`, body identical; unknown key and `/` return `404` (no listing); TLS 1.1 rejected.
- [?] Retention: R2 lifecycle rules are age-based only, which could delete the newest beta zip that the feed still points at. Prune old betas from the workflow instead (keep the newest N); not implemented yet.
- [x] Zone setting `browser_cache_ttl` = 0 (respect origin headers). The default 4 h override had turned `Picky.dmg`'s `max-age=300` into `max-age=14400`.
- [x] Temporary landing page: `picky.day` is a second custom domain of the same bucket, and a transform rule (`http_request_transform` entrypoint) rewrites `picky.day/` to `/index.html`. Source is `distribution/site/index.html`; upload it by hand (`aws s3 cp ... --content-type "text/html; charset=utf-8" --cache-control "public, max-age=300"`). It links to `/Picky.dmg` and reads `/latest.json` from the same origin, so no CORS is needed.
- [ ] Real download page. To replace the placeholder, detach `picky.day` from the bucket (`cf r2 buckets domains custom delete picky.day --bucket-name picky-releases`), delete the transform rule, and point the domain at the new site. Keep `https://picky.day` working: shipped builds open it from the reinstall and share buttons.

### Upload contract (enforced by `scripts/publish-r2-release.sh`)

| Key | Cache-Control | Content-Type |
| --- | --- | --- |
| `appcast.xml` | `no-cache` | `application/xml` |
| `releases/<tag>/<dmg>` | `public, max-age=31536000, immutable` | `application/x-apple-diskimage` |
| `releases/<tag>/<update zip>` | `public, max-age=31536000, immutable` | `application/zip` |
| `Picky.dmg` (newest stable) | `public, max-age=300` | `application/x-apple-diskimage` |
| `latest.json` (newest stable) | `no-cache` | `application/json` |
| `index.html` (placeholder page, manual) | `public, max-age=300` | `text/html; charset=utf-8` |

Public URLs are `https://dl.picky.day/<key>` (also reachable as `https://picky.day/<key>`). The script uploads the feed last and then checks that the public feed lists the new build. It bootstraps a feed only when `appcast.xml` is missing (HTTP 404); any other read error aborts without touching the feed. `PICKY_R2_KEY_PREFIX` puts every key under a throwaway prefix for local tests.

### CLI access

`cf` (Cloudflare CLI, `npm i -g cf`, 1.0.0-beta.18). The `picky` auth profile (unqocn@gmail.com) is bound to this repo directory with `cf auth activate picky`; the `default` profile is the company account (Orbitlab) and must not be used for this work. Pass `--profile picky` explicitly when running outside the repo.

The S3 API endpoint returned TLS handshake failures for roughly 15 minutes right after the R2 subscription was activated, then started working. Nothing needed to change.

## Release workflow (`.github/workflows/beta-notarized-release.yml`)

- [x] Step "Publish release to R2 (dl.picky.day)" in `publish-release`, right after the GitHub appcast update and before release notes/Slack. It runs `scripts/publish-r2-release.sh` and fails the release when the R2 secrets are missing, because builds reading the R2 feed would otherwise silently stop updating. The GitHub upload and `auto-update` appcast steps still run unchanged.
- [x] `scripts/update-sparkle-appcast.py --channel-link` (feed `<link>` for a new feed; R2 uses `https://picky.day`).
- [x] Script verified against the real bucket under `_smoke/` prefixes (deleted afterwards): beta bootstrap, stable publish, rerun of the same build replaces its item, enclosure URLs, cache headers, `latest.json`, and a forced `head-object` 403 aborts with the feed unchanged. `actionlint` clean.
- [x] GitHub secrets registered on 2026-10-17: `PICKY_R2_ACCESS_KEY_ID`, `PICKY_R2_SECRET_ACCESS_KEY`, `PICKY_R2_ENDPOINT`.
- [x] Seeded the R2 feed with the newest GitHub stable (0.15.0, build 2097) and beta (0.16.2-beta.1, build 2183) through `scripts/publish-r2-release.sh`, reusing their original EdDSA signatures. The R2 zips match the GitHub assets byte for byte (SHA-256), so the signatures stay valid; `Picky.dmg` and `latest.json` point at 0.15.0.
- [ ] First real release through the workflow: confirm the R2 step passed and `https://dl.picky.day/appcast.xml` lists the build.
- [ ] Prune old betas on R2 (keep newest N).
- [ ] Later, after adoption: drop the GitHub upload/appcast steps, switch release notes and Slack links to `dl.picky.day`.

## App changes (one intermediate release)

Do not ship before the R2 feed contains the latest stable and beta items, or upgraded users would land on an empty feed.

- [x] `Picky/Info.plist` `SUFeedURL` -> `https://dl.picky.day/appcast.xml`.
- [x] `Picky/App/DaemonHealth/PickyDaemonHealthPresentation.swift` `downloadPageURL` (reinstall link) -> `https://picky.day`.
- [x] `Picky/Hub/Pages/PickyHubDashboardPage.swift` `homepage` (share/copy link) -> `https://picky.day`.
- [ ] Ship it as a stable and a beta release (normal `runbook/release.md` flow). Both feeds get the item, so old installs pick it up from GitHub and then read R2 from then on.
- Keep unchanged: Sparkle EdDSA key, bundle identifier.

## GitHub Actions cost (decide before going private)

Last 30 days (2026-09-15 to 2026-10-15, wall time incl. queue): release workflow 81 runs about 2,450 min (macOS), isolated UI tests 186 runs about 1,460 min (macOS), agentd tests + lint about 310 min (Linux). Private repos bill macOS at 10x; the free 2,000 min covers about 200 macOS minutes.

- [?] Options: run UI tests only before releases, a self-hosted runner for the release job (`vars.PICKY_MACOS_RUNNER`), fewer notarized betas. `isolated-ui-tests.yml` forbids self-hosted runners in a comment; that policy would need to change.

## Going private (the switch itself)

Ready once the intermediate release is out and adopted. Then:

1. `gh repo edit Jonghakseo/picky --visibility private --accept-visibility-change-consequences`.
2. Leave the workflow's GitHub upload and `auto-update` steps in place for now; they still work on a private repo and keep a private archive. Removing them, switching release notes and Slack links to `dl.picky.day`, and cleaning up old GitHub releases are deferred follow-ups.
3. Installs that never took the intermediate release lose updates; they reinstall from `https://picky.day`.

## Repo settings and docs

- [?] Ruleset "main: owner-only updates" is not enforced on private repos under GitHub Free.
- [?] Bug reports: issues disappear for outsiders; in-app Slack feedback remains.
- [x] `runbook/release.md`, `runbook/rollback.md` (edit both feeds; R2 commands), `docs/auto-update.md` describe the two feeds.
- [ ] README download links (`README.md`, `README.ko.md`) and `docs/release-readiness-checklist.md`: switch to `https://picky.day` when going private (deferred; invisible once private anyway).

## Deferred decisions

- [?] License change (`LICENSE`, first line of `THIRD_PARTY_NOTICES.md`, EULA). Versions already published under Apache 2.0 stay Apache 2.0.
- [?] `Contents/Resources/agentd/dist` ships unminified JS; bundling/minifying is separate work if source protection matters.

## Log

- 2026-10-15: R2 activated, bucket + scoped token created (browser subagent), S3 access verified after the activation delay.
- 2026-10-16: `picky.day` bought; `cf` profile `picky` bound to the repo; `dl.picky.day` attached; appcast no-cache rule added; public download verified.
- 2026-10-16: Started the workflow R2 mirror step.
- 2026-10-17: Publish script + workflow step verified; browser cache TTL fixed; `picky.day` placeholder page live; GitHub R2 secrets registered; app URLs switched; runbooks updated; R2 feed seeded with 0.15.0 (stable) and 0.16.2-beta.1. Infra commit `f505be97d`.
