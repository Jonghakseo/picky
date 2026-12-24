# Icons: SF Symbol names, Fluent drawings

Swift code, theme files and web pages name icons by their SF Symbol name. Apple does not license SF Symbols for Windows, so
`map.json` gives each name a [Fluent System Icon](https://github.com/microsoft/fluentui-system-icons) (MIT) or a drawing in
`custom/`. After changing the map or a drawing, run `node web/ui/tools/icon/build-icons.mjs`.

| Key in `map.json` | Meaning |
| --- | --- |
| `symbols.<name>.fluent` | Icon name in `@fluentui/svg-icons`. The 12, 16 and 20 grids ship; 24 only when none of them exists |
| `symbols.<name>.custom` | A file in `custom/`: filled paths only, on the 20 grid. For what Fluent cannot say |
| `symbols.<name>.style` | `regular` or `filled` |
| `symbols.<name>.heavy` | A line icon that also ships Fluent's filled cut, for places where the Mac asks for a semibold weight |
| `symbols.<name>.note` | Why this icon, when it is not the obvious one |
| `notSymbols.<word>` | A string in Swift that is also a symbol name, and what it is there |
| `assets.<name>` | An image of `Picky/Assets.xcassets`: `template` takes the text color, `original` keeps its own, `skip` is not drawn by a page |

- `node web/ui/tools/icon/scan-symbols.mjs [--json]` lists every icon of the Mac app with its places, sizes and weights.
- `node web/ui/tools/icon/check-map.mjs` (pre-push) fails when the Mac app shows an icon the map lacks.
- `node web/ui/tools/icon/contact-sheet.mjs <folder>` writes a sheet of all of them, to compare with the Mac by eye.

In code: `Icon` draws by name and loads every icon, `Glyph` draws one imported from `glyphs.generated.ts` and loads only that,
`Mark` draws the asset images. `src/icons.tsx` and `src/room/icons.tsx` are the phone's own set and stay as they are.
