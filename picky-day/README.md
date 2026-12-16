# picky.day

The official Picky website at <https://picky.day> helps people see how they can hand off work from the Mac app they are already using and keep going while AI works. The landing page explains that experience; getting started, guides, and the user manual help them try it and stay in control of their work.

The site also includes downloads, updates, and a privacy notice. It is a static [Astro](https://astro.build) site with [Starlight](https://starlight.astro.build) for everything except the landing page, served from the static assets of a Cloudflare Worker (`picky-day`) and deployed with the Cloudflare CLI (`cf`). The Worker's only code answers byte ranges for the films (`src/worker/film-ranges.mjs`); no other request runs code.

The downloads themselves are not here: dmg, Sparkle update zips, `appcast.xml`, and `latest.json` live in the R2 bucket behind `https://dl.picky.day`, written by `scripts/release-local.sh` (see `docs/private-distribution-migration.md`).

Procedures for editing content, deploying, and keeping SEO intact are in [runbook/picky-day.md](../runbook/picky-day.md).

This directory is its own pnpm root (`pnpm-workspace.yaml`), so its dependencies stay out of the repository's root workspace and lockfile.

## Site map

| URL | Source | Languages |
| --- | --- | --- |
| `/`, `/ko/` | `src/components/Landing.astro` (own layout, not Starlight), mounted by `src/pages/index.astro` and `src/pages/ko/index.astro` | en, ko |
| `/download/` | `src/content/docs/download.mdx`, `ko/download.mdx` | en, ko |
| `/docs/getting-started/` | `src/content/docs/docs/getting-started.md`, `ko/...` | en, ko |
| `/guides/...` | Generated from `Picky/Resources/hub-guides.json` | en, ko |
| `/docs/manual/...` | Generated from `docs/user-manual.md` | en (ko shows the English page with a notice) |
| `/changelog/` | `src/content/docs/changelog/<version>.md`, listed by `src/components/ReleaseList.astro` | en notes, ko index |
| `/privacy/` | `src/content/docs/privacy.md`, `ko/privacy.md` | en, ko |
| `/blog/...` | `src/content/docs/blog/<slug>.mdx`, `ko/blog/<slug>.mdx`, listed by `src/components/BlogList.astro` | en, ko |
| `/404.html` | Starlight | en, ko |

Korean pages live under `/ko/`. When a Korean page is missing, Starlight serves the English page at the `/ko/` URL with a "not translated yet" notice, so links never break.

## Languages

Each language has its own URL (`/path` and `/ko/path`), and every page lists both in `hreflang` links. Language handling never hides a page behind the browser setting:

- **Landing redirect**: only `/` redirects. An inline script at the top of its `<head>` sends a visitor to `/ko/` when the browser prefers Korean (the first of `navigator.languages` that is `ko*` or `en*`), the visitor has not chosen a language, and they did not arrive from another picky.day page. Search crawlers do not prefer Korean, so they index `/`. `/ko/` never redirects.
- **Suggestion banner** (`src/language-suggestion.ts`): on Starlight pages, a small banner offers the same page in the other language when the browser prefers it. It never redirects.
- **Remembered choice**: the landing language link (`data-lang-switch`), the banner's link or close button, and Starlight's language picker store `en` or `ko` in `localStorage["picky-day:language"]` (`src/language.ts`). Once set, the landing does not redirect and the banner stays hidden.

### The landing film

The landing page's first screen plays the launch film (`tools/launch-video/`). Three things are on it:

- **The backdrop**: a wordless, silent loop of the film's screens fills the first screen behind the headline (`public/film/backdrop-<lang>.mp4`, a 540p copy, and a WebP still for each layout). It plays only while the first screen is in view, has a pause button, and does not start for people who ask for reduced motion. On screens up to 760px wide it sits under the words as a 16:9 band instead of behind them.
- **The caption** under it names the scene playing: the chapter's verb and what the person says. Its text is `copy.film.scenes` in `Landing.astro`; its timing is `LENGTHS` in `src/landing-film.ts`, which must match the loop (see the comment there).
- **The film**: "Watch the 60-second film" opens `public/film/film-<lang>.mp4` in a dialog. It starts muted; the Sound on button and the player's own volume control turn sound on.

**Loading order.** The first screen must not wait for video. The page's CSS is inlined (`landing.css?inline` in `Landing.astro`), the still is the video element's CSS background and the only preloaded file (about 40 KB, 18 KB on narrow screens), and `src/landing-film.ts` attaches the loop only after the page's `load` event. A narrow screen, Save-Data, a connection the browser rates below 4g, or a page request that took over 450 ms gets the 540p loop, which plays at about 50 KB/s; the 1080p one needs about 130 KB/s. The 60-second film and its poster load when the dialog opens. Keep it this way when editing: a `poster`, `preload`, or `<source>` on either video puts megabytes back in front of the first paint.

**Byte ranges.** Cloudflare serves static assets without byte ranges: a `Range` request gets `200` and the whole file ([Workers static assets limitations](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)). Films still play that way, in Safari too, but a jump to a later point waits for everything before it: 20 s to reach 0:40 of the 60-second film in iOS Safari at 300 KB/s, 4 s with ranges. So `cloudflare.config.ts` sends `/film/*.mp4` (`runWorkerFirst`) to `src/worker/film-ranges.mjs`, which cuts the range out of the asset. The assets give a Worker no `Content-Length`, so the build writes each film's size next to the Worker (`film-sizes.mjs` in the bundle). Stills, pages, and everything else never reach the Worker; do not widen the pattern, because each matching request is a Worker invocation.

The files in `public/film/` are written by `tools/launch-video/studio/web.sh` and committed, because the site deploys from git and the film's source shots are not in the repository. They keep their names, so `_headers` caches them for a day.

### The feature films

Near the bottom of the landing page, a section of four cards plays the feature films, 50 seconds each (`tools/launch-video/docs/feature-films.md`): proof of employment from a company portal, a quote comparison, meeting notes, a pull request.

- **A card is a button** that opens its film in the dialog the launch film plays in. Every button with `data-film-open` names its film (`data-film-src`, `-poster`, `-captions`, `-captions-label`, `-label`), and `src/landing-film.ts` puts it in the dialog when pressed. The dialog's video has no source of its own.
- **Nothing of a film loads before its card is pressed.** The card's picture is a 1280px WebP of the film's title card (5 to 13 KB), loaded lazily.
- **A film opens silent, like the launch film, with its narration as captions.** The captions are WebVTT made from the film's cue sheet (`tools/launch-video/audio/captions.py`), so a sentence shows while it is spoken.
- **The section shows for a language only when its four films are in `public/film/`** (`feature-<a|b|c|d>-<lang>.mp4`, checked by `Landing.astro` at build time). `tools/launch-video/studio/web.sh features` writes each film, its WebP, and its VTT from the masters. Titles and the line under each card are `copy.films` in `Landing.astro`.

Korean landing screenshots in `public/images/ko/` are copies of `assets/screenshots/ko/`. Embedded image titles and captions come from [`assets/screenshots/copy.json`](../assets/screenshots/copy.json); see the [screenshot refresh notes](../assets/screenshots/README.md) when changing product wording.

## Where content comes from

Content that already exists in the repository is generated at build time instead of copied, so the site cannot drift from the app. `src/integrations/picky-content.mjs` runs at the start of every `astro dev` and `astro build`:

- **User manual**: `docs/user-manual.md` is split at each `## N. Title` into `src/content/docs/docs/manual/<slug>.md`. Section numbers are dropped from headings, and `#anchor` links are rewritten to the page that now holds the target. Links to internal design docs are reduced to plain text, because `docs/` is not published.
- **Guides**: each `kind: "guide"` entry in `Picky/Resources/hub-guides.json` becomes one page per language under `guides/<level>/<id>.md`, with the same GIFs and PNGs from `Picky/Resources/HubGuides/` written to `public/guides-media/` as WebP. Level names match the Hub (`hub.guides.level.*`).

All generated paths are git-ignored. **Edit the source files, not the generated pages.** Only the manual and the guide catalog are published; nothing else under `docs/` reaches the site.

Hand-written pages (download, getting started, privacy, changelog entries) live in `src/content/docs/`. Keep user-facing wording consistent with the app's labels in `Picky/Resources/Localizable.xcstrings` and `design/UX_WRITING.md`.

### Product positioning

Use the bilingual positioning and claim boundaries in [the UX Writing Guide](../design/UX_WRITING.md). Lead with what people can do, then explain the interaction and its conditions. Keep Pi/runtime details in setup or technical explanations; users should not need to understand sessions to see why Picky is useful.

The landing page keeps `headline` and `summary` separate from `title` and `description` in its language-specific `copy` objects. The latter supply search, sharing, and structured metadata. When the site-wide English description changes, update `astro.config.mjs` and the matching default-description guard in `scripts/check-site.mjs` as well. Keep page-specific descriptions useful and distinct. Historical release notes are not rewritten to match new positioning.

### Adding a release to the changelog

Create `src/content/docs/changelog/<version>.md`:

```markdown
---
title: "0.18.0"
slug: changelog/0.18.0
description: Picky 0.18.0 release notes.
releaseDate: 2026-11-01
sidebar:
  hidden: true
---

### Highlights

- ...

### Changes

- ...
```

Use `###` headings so they nest under the version heading on `/changelog/`. The `slug` keeps the dots in the URL (`/changelog/0.18.0/`). Only stable releases are listed. Copy Highlights and Changes from the release notes draft (`runbook/release.md` section 3); GitHub Releases are no longer published. Automating this from `scripts/release-local.sh` is a planned follow-up.

### Writing a blog post

Each post is a pair of MDX files with the same name, `src/content/docs/blog/<slug>.mdx` and `src/content/docs/ko/blog/<slug>.mdx`. Write both before publishing: a post in one language only leaves the language switcher and the `hreflang` link pointing at a missing page.

```mdx
---
title: "Picky vs ..."
description: One or two sentences that answer the search on their own.
publishedDate: 2026-10-28
lastUpdated: 2026-10-28
author: hyodol
cover: 03-annotate.jpg
draft: true
sidebar:
  label: Picky vs ...
---

import { Aside, Card, CardGrid } from "@astrojs/starlight/components";
import Figure from "../../../components/blog/Figure.astro"; // one more ../ under ko/
```

- `publishedDate` puts the post on `/blog/` (newest first) and gives it `BlogPosting` JSON-LD (`src/route-middleware.ts`). `lastUpdated` is the day the facts were last checked; it shows at the bottom of the page and becomes `dateModified`.
- `author` names the writer from `AUTHORS` in `src/blog.ts`. The post header shows the name, the post ends with the writer's note (`blog/AuthorNote.astro`, added automatically), and JSON-LD names the writer as a Person on the Picky team. Persona, voice, and claim rules are in [the picky-blog skill](../.agents/skills/picky-blog/SKILL.md).
- `cover` names the landing screenshot (`public/images/` and `public/images/ko/`, 1920x1200) used as the post's `og:image`. Without it the hero is used. A name that does not exist fails the build.
- `draft: true` keeps a post out of production builds while it is reviewed; `pnpm dev` still shows it at its URL. To publish a post, remove `draft` from its en and ko files. The blog itself went public on 2026-10-28, so leave both `blog/index.mdx` files alone: `src/blog-status.mjs` reads the index's `draft` line, and setting it again makes production builds leave the Blog link out of the landing navigation and the sidebar (`astro dev` always shows them).
- Write as the post's author, in the first person, from experience that the current app reproduces. Structure, tone, and what may be claimed follow the picky-blog skill. Claims about other products come from their official documentation (listed under Sources) or from our own captures.
- Picky claims follow [the UX Writing Guide](../design/UX_WRITING.md) and the user manual. Use the app's labels from `Picky/Resources/Localizable.xcstrings`.

Components for posts, besides Starlight's own (`Aside`, `Card`, `CardGrid`, `Tabs`, `Steps`, `LinkCard`):

| Component | Use |
| --- | --- |
| `blog/Figure.astro` | One image with an optional caption (the children). `guide="native-guide-voice-2"` takes Hub guide media, `screenshot="03-annotate.jpg"` a landing screenshot, both in the page's language; `src="/images/blog/<slug>/x.gif"` any other file. Captures of another product add `capturedFrom` and `capturedOn` (YYYY-MM-DD), kept as a record for re-checks and not shown on the page. Size comes from the file. A missing file fails the build; `astro dev` shows a "shot needed" box instead, so drafts can reserve a capture. |
| `blog/FigureRow.astro` | Two or three `Figure`s side by side, stacked on narrow screens. |
| `blog/FlowCompare.astro` | The same job in two or more products, one column of steps each. Steps marked `elsewhere: true` are labeled as happening in another window. |
| `blog/TryPicky.astro` | The download call to action, under the post's own "Try it" heading. Its button records `download_click` with location `blog`; children add a line under it. |

Search and sharing metadata comes from `src/blog-seo.ts` through `src/route-middleware.ts`; authoring rules (lengths, `coverAlt`, `mentions`, FAQ format, slugs) are in the picky-blog skill.

| Page | Open Graph and meta | JSON-LD |
| --- | --- | --- |
| Post | `og:type=article`, `og:locale` (`ko_KR`/`en_US`) with the other language as `og:locale:alternate`, `og:image:alt` and `twitter:image:alt` from `coverAlt`, `article:published_time`/`modified_time`/`section`/`author` | `BlogPosting` (author Person who works for the Picky Organization, publisher, image, `isPartOf` the Blog, `about` Picky, `mentions` from frontmatter), `BreadcrumbList`, and `FAQPage` built from the visible FAQ section |
| Index | `og:type=website`, `og:locale` | `Blog` listing its posts, `BreadcrumbList` |

The Organization (`https://picky.day/#organization`) and SoftwareApplication (`#software`) ids are shared with the landing page's JSON-LD. Each language has an RSS feed (`/blog/rss.xml`, `/ko/blog/rss.xml`, `src/blog-feed.ts`) linked from every blog page; like the nav links it is built only once the blog is published (always in `astro dev`). The sitemap gives each post a `lastmod` from its `lastUpdated`.

`pnpm check` fails when JSON-LD does not parse anywhere on the site, or when a blog page misses its `og:locale`, `BreadcrumbList`, RSS link or feed entry, `BlogPosting` fields, article tags, a `coverAlt`, or the `FAQPage` for its FAQ section, or when the index's `Blog` list differs from its cards. It warns when a title or description is outside the lengths in the skill.

Typesetting: blog pages get their own article header (section link, title, standfirst from `description`, author, date, reading time; the index gets title and standfirst only, on Starlight's splash template) and typography from `src/components/starlight/PageTitle.astro`, `src/components/starlight/MarkdownContent.astro`, and `src/styles/blog.css`; other pages keep Starlight's. Pretendard (OFL) is copied from `node_modules/pretendard` to `public/fonts/pretendard/` at build time and linked only on blog pages, so no font request leaves picky.day.

- A title with `": "` breaks after the colon (`Picky vs X: what differs`).
- Comparison tables put row labels in the first column and Picky in the last one, which gets an accent tint. On narrow screens each row's label goes on its own line above the product cells; this works for two or three product columns.

Images:

- Prefer media that already exists: Hub guide stills and GIFs (`Picky/Resources/HubGuides/`) and landing screenshots. Both are rendered from production Picky components with sample data (`tools/product-content/README.md`).
- Images made only for one post go in `public/images/blog/<slug>/` as JPG, PNG, or GIF. Stills of Picky with a post's own sample data come from the guide renderer (`tools/hub-guides/README.md` "Blog stills"), one file per language (`<scene>-ko.png`, `<scene>-en.png`). The build writes a WebP copy next to each (animated for GIFs, git-ignored) and `Figure` serves it.
- Screens of other products are captures we took ourselves of the current version, cropped and with personal data hidden, never their marketing images or videos and never redrawn. The full rules are in the picky-blog skill.
- Alt text says what the image shows. Captions say what the reader can do, not how the image was made.

## Search (SEO)

- **Search Console**: domain property `picky.day` in the maintainer's personal Google account, verified by a `google-site-verification=...` TXT record on the zone apex (comment "Google Search Console domain verification"). Deleting that record unverifies the property. It is linked to the GA4 property, so search queries appear in GA4 too.
- **Sitemap**: `@astrojs/sitemap` writes `/sitemap-index.xml` with en/ko alternates; it is submitted in Search Console and listed in `public/robots.txt`. It is configured in `astro.config.mjs` instead of Starlight's built-in copy so `/ko/` fallback pages can be filtered out.
- **Untranslated Korean pages**: Starlight serves English text at `/ko/...` when no Korean file exists. `src/route-middleware.ts` marks those `noindex, follow` and removes hreflang links between untranslated pairs, and the sitemap leaves them out, so each text is indexed once at its English URL. Adding a Korean file brings the page back automatically.
- **Metadata**: every page has a description (manual pages use their first paragraph, generated in `picky-content.mjs`), a canonical URL, and a language-specific `og:image`. The landing page adds `WebSite` and `SoftwareApplication` JSON-LD. Pricing (`offers`) is left out until it is stated on the site.
- **robots.txt**: `public/robots.txt` allows everything and points to the sitemap. Cloudflare's managed robots.txt prepends its content-signal comments on production.
- **Previews** are disabled (see Previews); the `_headers` noindex rule stays in case they come back on a separate host.

## Analytics and privacy

`src/analytics.ts` loads Google Tag Manager container `GTM-TKJ46NGF` (GA4 stream `G-SPEQCCSYWP`, in the maintainer's personal Google account) on every page: the landing page imports it directly, and Starlight pages get it through the `Head` override in `src/components/Head.astro`. Download links carry `data-download="<location>"` and push a `download_click` event with `download_location`.

Analytics runs only when `location.hostname` is exactly `picky.day`. Previews, `astro dev`, and local previews send nothing. Team and test browsers opt out once by opening `https://picky.day/?picky_internal=1` (undo with `?picky_internal=0`); the flag stays in that browser's localStorage and the parameter is removed from the URL.

### Referrers through the landing redirect

The `/` -> `/ko/` redirect would make `picky.day` the referrer of every redirected visit, turning search and external traffic into internal navigation. Before redirecting, the inline script saves `document.referrer` in `sessionStorage["picky-day:redirect-referrer"]`; on `/ko/`, `src/analytics.ts` reads it once (only when `/ko/` was reached from picky.day within 30 seconds) and queues `gtag("set", "page_referrer", ...)` before GTM loads. UTM parameters survive the redirect on their own.

### UTM links

Every link shared outside the site should carry UTM parameters. Build them with the generator, which also records each link in `~/Documents/picky-metrics/utm-links.csv`:

```bash
pnpm run utm -- --medium shorts --source youtube --campaign shorts-01
pnpm run utm -- --medium community --source geeknews --campaign community-2026-10-launch --lang ko
pnpm run utm -- --list
```

`--medium` is one of `shorts`, `community`, `social`, `chat`, `email`, `referral`; the naming rules are in `scripts/utm-link.mjs` and `runbook/picky-day.md`. In GA4, see Reports > Acquisition > Traffic acquisition with the "Session campaign" dimension.

### Download counts

`download_click` in GA4 is intent: it misses visitors with content blockers and anyone who opens a dmg link directly. The download count of record comes from the server:

```bash
pnpm run downloads            # update ~/Documents/picky-metrics and print totals
pnpm run downloads -- --dry   # print only
```

`scripts/download-stats.mjs` counts successful `GET` requests for any `*.dmg` on `dl.picky.day` per UTC day from Cloudflare's GraphQL Analytics API, excluding scripted clients, crawlers, link previewers, and the IPs in `~/Documents/picky-metrics/config.json` (`excludeIps`). It adds a fixed GitHub release dmg total (the `download_count` sum backed up on 2026-12-16, when GitHub stopped hosting release files), which covers downloads from before `dl.picky.day`. Cloudflare keeps about 30 days of this data; each run rewrites the last 28 days, so a weekly run keeps the record complete. The record holds counts only, never IP addresses. Authentication uses `CLOUDFLARE_API_TOKEN` when set, otherwise the `picky` cf profile token (refreshed through `cf auth whoami` when it is about to expire).

`/privacy/` describes what the site and the app collect. Update it in both languages, and its `lastUpdated` date, whenever analytics, hosting, or any app network call changes.

## Develop

```bash
cd picky-day
pnpm install
pnpm dev          # astro dev on http://localhost:4321
pnpm typecheck    # astro sync && tsc
pnpm build        # cf build -> dist/ and .cloudflare/output/v0/
pnpm check        # after a build: links, descriptions, sitemap/noindex, hreflang
```

`cf build` runs `astro build`. Astro does not produce Cloudflare's Build Output by itself, so `src/integrations/cloudflare-build-output.mjs` writes `.cloudflare/output/v0/` from `dist/` in `astro:build:done`, using `@cloudflare/build-output-utils` and the parsed `cloudflare.config.ts`. It records `isPreview` from the `CLOUDFLARE_PREVIEW_BUILD` variable that `cf previews deploy` sets. It also writes the Worker bundle: `src/worker/film-ranges.mjs` copied as it is, and the generated `film-sizes.mjs`. `pnpm check:ranges` runs that build output on the local Workers runtime (the Miniflare `cf` installs) and compares range answers with the files; run it after a build whenever the Worker, `cloudflare.config.ts`, the films, or the `cf` version changed. Keep `@cloudflare/build-output-utils` and `@cloudflare/config` pinned to the versions bundled with `cf`; they are not yet stable APIs.

## Previews (disabled)

Cloudflare Preview hosting on `picky.day` is off. `cloudflare.config.ts` sets `domains: [{ hostname: "picky.day", production: true, previews: false }]` and **must not turn `previews` back on**. With previews enabled the Worker claims a `*.picky.day` wildcard (a Worker-owned `AAAA 100::` record plus routing), which also captured `dl.picky.day`: on 2026-10-17 every R2 download and the Sparkle feed returned 404 (`x-preview-user-error: true`) until `previews` was turned off and applied with `cf workers triggers deploy --prebuilt`. The `domains` setting is applied only by `cf deploy` or `cf workers triggers deploy`.

Check changes locally before deploying: `pnpm build` then `pnpm exec astro preview` (or `pnpm dev`). If hosted previews are needed again, put them on a host that cannot overlap `dl.picky.day` (for example a separate zone) and confirm `curl -sI https://dl.picky.day/appcast.xml` still returns `200 application/xml` afterwards.

## Deploy to production

```bash
pnpm run deploy   # cf deploy to https://picky.day, then the distribution check
                  # (`pnpm deploy` without `run` is a pnpm built-in, not this script)
```

`cf` uses the `picky` auth profile (the personal account whose id `cloudflare.config.ts` pins), which `cf auth activate picky` bound to the repository directory. `cloudflare.config.ts` also pins `accountId`, so a deploy cannot land on another account. Never use the `default` profile here; it is the company account.

Before deploying, check the build locally. After `cf deploy`, `pnpm run deploy` runs `pnpm run check:distribution` (`scripts/check-distribution-health.py`): the R2 Sparkle feed, the newest update zips (including their layout), `latest.json`, `Picky.dmg`, the site root, and the `/Picky.dmg` redirect. A failing check fails the deploy command; fix or roll back right away, because installed apps cannot update while it fails. It then runs `pnpm run check:ranges --live`: the films on `https://picky.day` must answer byte ranges. If only that fails, the site and updates still work and films play; jumping ahead in a film is slow until it is fixed. After any other change to Cloudflare (`cf workers triggers deploy`, DNS, R2 custom domain), run `pnpm run check:distribution` yourself. The maintainer Mac also runs the check every 10 minutes and alerts Slack (`runbook/rollback.md` section 0).

## Rules

- `https://picky.day` must keep returning the page. Shipped app builds open it from the reinstall link and the Hub share button.
- URLs are a contract. Shipped apps and external posts link to them. When a page moves, add the old path to `public/_redirects` in the same change.
- The download button points at `https://dl.picky.day/Picky.dmg`, the newest stable dmg that the release script refreshes. Do not hard-code versioned file names.
- Reading anything else from `dl.picky.day` in the browser needs the origin in the bucket's CORS rule (`cf r2 buckets cors get picky-releases`).
- Screenshots in `public/images/` and `public/images/ko/` are copies of `assets/screenshots/en/` and `assets/screenshots/ko/`. Refresh them when those change.
- Images are served as WebP. Each build encodes the guide media and a `.webp` next to every landing JPG with `sharp`, caching results in `node_modules/.cache/picky-webp/` so only changed files are re-encoded. Pages link the WebP; the JPGs remain for `og:image`. `public/_headers` caches images for a day and fingerprinted `/_astro/*` files for a year.
