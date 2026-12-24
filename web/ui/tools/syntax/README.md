# Colors for the review window

The Mac colors code with tree-sitter (`Packages/PickySyntax`). The web uses the same runtime version, the same grammar sources
and the same query files, compiled to WebAssembly and run in a worker (`web/ui/src/review/syntax/`).

- `build.mjs` writes the folder a page serves: worker, runtime, grammars, `manifest.json` with the queries. A page's build calls it.
- `build-grammars.mjs` compiles `web/ui/syntax/grammars/*.wasm` from the sources SwiftPM checked out, at the versions
  `Packages/PickySyntax/Package.swift` pins. Run it when a grammar version there changes.
- `oracle/` is a Swift program that prints the Mac's colors. `swift build` is enough, no Xcode project.
- `compare-mac.mjs` colors files with both and lists every difference. `--update` rewrites
  `web/ui/src/review/syntax/samples/mac-colors.json`, which the unit tests compare with.
