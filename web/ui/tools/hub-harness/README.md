# Hub harness

The Hub (`web/ui/src/hub/`) on fixture data, without a Host or a shell. `page.tsx` stands in for the hosting page, `scenes.tsx`
holds the pages and parts with fixtures of their own.

- `pnpm --dir web/ui run hub` serves it and prints the address. The first page lists the scenes. `theme=dark`, `lang=en` and
  `scale=1.3` go in the address too, and `platform=windows` for the Windows wording.
- `pnpm --dir web/ui run check:hub [part of a name]` works the Hub in headless Chrome like a user. Each package's checks are a file
  in `checks/`.
- `compare.mjs --refs DIR --out DIR [name ...]` draws the scenes of the Mac's render gallery and writes sheets with the difference.
  A page is compared whole once it is in `FINISHED`; before that only its sidebar is. A page with every row a Mac has goes
  into `WHOLE` and is measured point for point, without the sidebar.

## How to add a page

1. Write the page as a component of `HubPageProps` (`src/hub/shell/registry.ts`). It takes its data and actions as props; the
   hosting page closes over them. Work that repeats waits for `isActive`.
2. Put it in the registry the hosting page hands `HubWindow`, with `ownsScrolling` when it scrolls by itself.
3. Give it a scene in `scenes.tsx`, checks in `checks/`, and its name in `FINISHED`.

Every page draws into one document, and every scene file loads into the one harness page:

- Name the page's classes with a prefix no other folder uses, and start every rule from one of the page's own elements. The
  architecture guard checks both (`scripts/architecture-rules/hub-styles.js`).
- Put fixture controls on the page with `expose()` (`expose.ts`), which refuses a name that is taken.
- A real page takes what another page asked of it at once. A check that reads the request (`navigator.state.value.requests`)
  adds `plain: "<page>"` to its query, which keeps the stand-in for that page; `plain: "all"` does so for every page.
- Copy that the Mac keeps in code instead of the catalog goes into `web/ui/i18n/hub/`. `web/ui/i18n/lazy/` is the phone app's.

Build it from `src/hub/components/`; the scenes `gallery` and `parts` show all of it. `docs/hub-component-rules.md` holds for the web too. A number with no token goes into
`constants.ts` or beside its use in `hub.css`, with its Swift source.

## What a page that hosts the window does

- Imports `styles/tokens.css`, `desktop-tokens.css`, `desktop-fonts.css` and `src/hub/hub.css`, and sets `--hud-font-scale` and
  `data-theme` on the root element.
- Keeps one `createNavigator()` and one `createModalHost()` as long as the window lives, also while it is hidden, and sends
  `windowVisible` when it is shown, hidden or minimized.
- Passes `picky://` addresses through `parseHubLink` to the navigator. `isPickyLink` addresses never go to a browser.
- Asks `model/window.ts` where the window opens. `--hb-title-bar-inset` moves the wordmark when the window's buttons are elsewhere.
- Calls `usePlatformStrings()` (`src/desktop/platform-strings.ts`) before it draws: the Windows wording of `web/ui/i18n/windows/`.
