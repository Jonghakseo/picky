# Third-party watchlist

`watchlist.json` lists every outside project Picky depends on, copies, ports, bundles, or studied for a design, with what Picky uses it for and what kind of upstream change would matter to us. It is the input for following upstream security fixes and new features. Licenses and shipped versions for users stay in `THIRD_PARTY_NOTICES.md`; how each copy was made stays in the `PROVENANCE` file next to it.

`node scripts/check-third-party-watchlist.js` (also `pnpm run check:third-party` and a pre-push step) fails when:

- an entry is malformed or a path it names is gone,
- a pinned file no longer contains the recorded version (`pins[].contains`),
- a runtime dependency in `agentd/package.json`, `web/phone/package.json`, `web/ui/package.json`, `picky-backend/package.json`, or the app's `Package.resolved` belongs to no entry,
- a tracked `PROVENANCE*` file belongs to no entry,
- a listed or ignored package left every manifest.

Development-only npm packages (`devDependencies`, the website, the backend's tooling) are left to Renovate and need no entry, unless they ship inside the app the way the phone web app's libraries do.

## Following upstream

- Security: Dependabot alerts are on for the repository, and `renovate.json` opens a `security` PR for each fix right away (`vulnerabilityAlerts`, plus OSV). Versions recorded in `PROVENANCE` files and fetch scripts are tracked by Renovate custom managers; they wait for approval on the Dependency Dashboard (label `third-party-manual`) because a bump means re-copying files.
- Features: a project-scoped Pi cron job runs `weekly-review.md` every Sunday at 14:00 KST. `scripts/third-party-upstream-report.mjs` lists upstream releases, npm versions, and commits since the last review (an upstream's optional `tagPrefix` filters releases of monorepos, whose release pages the script reads back to the last review), and the agent files a `third-party-review` issue plus a Picky inbox item with what Picky could adopt.

## Kinds

| `kind` | Meaning | What following upstream looks like |
| --- | --- | --- |
| `package` | Installed by a package manager at a pinned version | Bump the pin; Renovate usually finds it |
| `vendored` | Upstream files copied into the repository, kept close to upstream | Re-copy per the `PROVENANCE` steps, re-apply local patches |
| `port` | Rewritten or forked; Picky's copy is the source of truth | Read upstream changes and port the useful ones by hand |
| `binary` | Prebuilt artifact fetched and bundled | Update the fetch script's version and checksum |
| `reference` | Code or design studied, nothing copied | Read upstream changes for ideas; nothing to update |

## Fields

| Field | Notes |
| --- | --- |
| `id`, `name` | Kebab-case id, readable name |
| `owner` | `first-party` for Jonghak Seo's own `pi-extension` packages, otherwise `third-party` |
| `surface` | Where it runs: `app`, `pwa`, `backend`, `dev`, or `reference` |
| `upstreams` | GitHub `repo` (owner/name), optional `npm` name, and optional release `tagPrefix` per upstream; grouped entries list several |
| `version` | Pinned version or commit; `null` when an entry groups several versions or none was recorded |
| `pins` | Files that record the version, each with the exact text it must still contain (omit `contains` to check only that the file exists) |
| `packages` | Manifest names this entry covers: `npm:<name>` or `swiftpm:<identity>` |
| `provenance` | The `PROVENANCE` file for vendored and ported code |
| `usedFor`, `usedIn` | What Picky uses it for, and where. Write these so a reader can judge whether a new upstream feature applies to Picky |
| `watchFor` | Upstream changes that would matter: features to adopt, patches that could be dropped, formats that must move together |
| `security` | `level` (`high`, `normal`, `low`) and `why`, judged by what the code touches |
| `detectedBy` | `renovate` if Renovate already sees new versions, `manual` if nothing does yet |
| `notes` | Anything else |

## When you change a dependency

Adding, vendoring, porting, or bundling something: add an entry, or extend an existing entry's `packages`. Bumping a version: update the entry's `version` and `pins` in the same change, then run the check. When the shipped npm tree changes, also run `node scripts/generate-npm-notices.mjs`, which rewrites section 6 of `THIRD_PARTY_NOTICES.md` and `licenses/npm-packages.txt` (`--check` reports drift without writing). A shipped package without a license file needs an entry in `npm-license-fallbacks.json`. A design document that relies on an outside project's code also gets a `reference` entry with the commit it studied.
