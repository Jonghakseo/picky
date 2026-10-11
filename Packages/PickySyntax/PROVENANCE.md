# PickySyntax provenance

`Sources/PickySyntax/Queries/` holds unmodified copies of upstream tree-sitter highlight queries. They are vendored so the queries always match the pinned grammar versions in `Package.swift`, and because the JavaScript package is not a dependency (its manifest only builds the external scanner when evaluated from the package directory).

| File | Source | Version (commit) | License |
| --- | --- | --- | --- |
| `swift/highlights.scm` | [alex-pinkus/tree-sitter-swift](https://github.com/alex-pinkus/tree-sitter-swift) `queries/highlights.scm` | `0.7.4-with-generated-files` (`82bb3a533e0801fd2bbaa11dc49676e10bf41948`) | MIT, Copyright (c) 2021 alex-pinkus |
| `javascript/highlights.scm` | [tree-sitter/tree-sitter-javascript](https://github.com/tree-sitter/tree-sitter-javascript) `queries/highlights.scm` | `0.25.0` (`44c892e0be055ac465d5eeddae6d3e194424e7de`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `javascript/highlights-jsx.scm` | same repository, `queries/highlights-jsx.scm` | `0.25.0` (`44c892e0be055ac465d5eeddae6d3e194424e7de`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `typescript/highlights.scm` | [tree-sitter/tree-sitter-typescript](https://github.com/tree-sitter/tree-sitter-typescript) `queries/highlights.scm` | `0.23.2` (`f975a621f4e7f532fe322e13c4f79495e0a7b2e7`) | MIT, Copyright (c) 2017 Max Brunsfeld |
| `json/highlights.scm` | [tree-sitter/tree-sitter-json](https://github.com/tree-sitter/tree-sitter-json) `queries/highlights.scm` | `0.24.8` (`ee35a6ebefcef0c5c416c0d1ccec7370cfca5a24`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `bash/highlights.scm` | [tree-sitter/tree-sitter-bash](https://github.com/tree-sitter/tree-sitter-bash) `queries/highlights.scm` | `0.25.1` (`a06c2e4415e9bc0346c6b86d401879ffb44058f7`) | MIT, Copyright (c) 2017 Max Brunsfeld |

`picky/json-keys.scm` is Picky-owned. It is appended after the upstream JSON query so object keys keep their own color: the upstream file lists `(string) @string` after the key pattern, and the later pattern wins.

Full license texts are in the repository's `licenses/` directory and listed in `THIRD_PARTY_NOTICES.md`.

When a grammar version in `Package.swift` changes, copy that version's query files here in the same commit. `PickyReviewSyntaxTests` compiles every query against its grammar, so a mismatch fails there.
