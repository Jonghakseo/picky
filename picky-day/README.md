# picky.day

Landing page for <https://picky.day>. It is an assets-only Cloudflare Worker (`picky-day`) built with Vite and deployed with the Cloudflare CLI (`cf`). The downloads themselves are not here: dmg, Sparkle update zips, `appcast.xml`, and `latest.json` live in the R2 bucket behind `https://dl.picky.day`, written by `scripts/release-local.sh` (see `docs/private-distribution-migration.md`).

This directory is its own pnpm root (`pnpm-workspace.yaml`), so its dependencies stay out of the repository's root workspace and lockfile.

## Layout

| Path | Purpose |
| --- | --- |
| `index.html` | The page. Vite entry. |
| `404.html` | Served for unknown paths (`assets.notFoundHandling: "404-page"`). |
| `src/style.css`, `src/main.ts` | Styles and the small script that shows the current stable version from `https://dl.picky.day/latest.json`. |
| `src/analytics.ts` | Google Tag Manager for this site only (container `GTM-TKJ46NGF` in the maintainer's personal Google account, GA4 stream `G-SPEQCCSYWP`; an empty `GTM_ID` disables it) and the `download_click` dataLayer event with `download_location` (`hero` or `footer`). |
| `public/` | Copied as-is: `images/` and `_redirects`. |
| `public/_redirects` | Keeps old paths working: `/Picky.dmg`, `/latest.json`, `/appcast.xml` redirect to `dl.picky.day`. |
| `cloudflare.config.ts` | Worker name, account, custom domain `picky.day`, asset handling. |

Screenshots in `public/images/` are copies of `assets/screenshots/en/`. Refresh them when those change.

## Develop and deploy

```bash
cd picky-day
pnpm install
cf dev            # local dev server
cf build          # writes .cloudflare/output/v0/
cf deploy         # builds and deploys to picky.day
```

`cf` uses the `picky` auth profile (personal account `7232a7fd…`), which `cf auth activate picky` bound to the repository directory. `cloudflare.config.ts` also pins `accountId`, so a deploy cannot land on another account. Never use the `default` profile here; it is the company account.

There is no workers.dev subdomain on the account, so there is no staging URL. Check changes with `cf dev` or `pnpm exec vite preview` before `cf deploy`.

## Rules

- `https://picky.day` must keep returning the page. Shipped app builds open it from the reinstall link and the Hub share button.
- The download button points at `https://dl.picky.day/Picky.dmg`, the newest stable dmg that the release script refreshes. Do not hard-code versioned file names.
- Reading anything else from `dl.picky.day` in the browser needs the origin in the bucket's CORS rule (`cf r2 buckets cors get picky-releases`).
