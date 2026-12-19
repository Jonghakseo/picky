# PickySyntax provenance

`Sources/PickySyntax/Queries/` holds unmodified copies of upstream tree-sitter highlight and injection queries. They are vendored so the queries always match the pinned grammar versions in `Package.swift`, and because some grammars are not package dependencies (see below).

## Vendored grammar sources

Most grammars are SwiftPM dependencies pinned in `Package.swift`. These are copied under `Grammars/<name>/` instead: the generated `src/parser.c`, the external scanner when the grammar has one, and the `src/tree_sitter/` headers, all unmodified. `include/<name>.h` is the upstream Swift binding header, except for Vue, whose header is Picky-owned because upstream ships none.

| Folder | Source | Version (commit) | Why vendored |
| --- | --- | --- | --- |
| `css` | [tree-sitter/tree-sitter-css](https://github.com/tree-sitter/tree-sitter-css) `src/` | `0.25.0` (`dda5cfc5722c429eaba1c910ca32c2c0c5bb1a3f`) | The manifest adds `src/scanner.c` only when it is evaluated from the package directory, which Xcode does not do. |
| `python` | [tree-sitter/tree-sitter-python](https://github.com/tree-sitter/tree-sitter-python) `src/` | `0.25.0` (`293fdc02038ee2bf0e2e206711b69c90ac0d413f`) | Same manifest problem as CSS. |
| `yaml` | [tree-sitter-grammars/tree-sitter-yaml](https://github.com/tree-sitter-grammars/tree-sitter-yaml) `src/`, including `schema.core.c` (included by the scanner, not compiled on its own) | `0.7.2` plus two later scanner fixes (main `a1c4812a73ec5e089de8e441fdea3a921e8d5079`, no release tag; see Commit pins) | Same manifest problem as CSS. |
| `sql` | [DerekStride/tree-sitter-sql](https://github.com/DerekStride/tree-sitter-sql), npm package `@derekstride/tree-sitter-sql@0.3.13` `src/` | `0.3.13` (tag `4cd7224bfcf1fee23227c4d626760341c9b26772`) | Release tags do not carry the generated parser; the npm package of the same version does. |
| `lua` | [tree-sitter-grammars/tree-sitter-lua](https://github.com/tree-sitter-grammars/tree-sitter-lua) `src/` | `0.5.0` (`10fe0054734eec83049514ea2e718b2a56acd0c9`) | Same manifest problem as CSS: it checks for `src/scanner.c` with a relative path. |
| `vue` | [tree-sitter-grammars/tree-sitter-vue](https://github.com/tree-sitter-grammars/tree-sitter-vue) `src/` | `ce8011a414fdf8091f4e4071752efc376f4afb08` (no release tag) | No Swift package and no release tags. |

## Commit pins

Two grammars are pinned to an untagged commit for fixes that have no release yet. Return each to its next release tag:

- tree-sitter-ruby `ad907a69da0c8a4f7a943a7fe012712208da6dee` (`Package.swift`, `revision:`): the scanner overflowed its state buffer when serializing heredocs, and truncated heredoc words over 255 characters. It is the only source change after 0.23.1.
- tree-sitter-yaml `a1c4812a73ec5e089de8e441fdea3a921e8d5079` (vendored above): two scanner fixes after 0.7.2: a double-quoted string continued on unindented lines no longer parses as an error, and a `-Wswitch-outside-range` warning is gone. Only `src/parser.c` and `src/scanner.c` changed.

## Queries

| File | Source | Version (commit) | License |
| --- | --- | --- | --- |
| `swift/highlights.scm` | [alex-pinkus/tree-sitter-swift](https://github.com/alex-pinkus/tree-sitter-swift) `queries/highlights.scm` | `0.7.4-with-generated-files` (`82bb3a533e0801fd2bbaa11dc49676e10bf41948`) | MIT, Copyright (c) 2021 alex-pinkus |
| `javascript/highlights.scm` | [tree-sitter/tree-sitter-javascript](https://github.com/tree-sitter/tree-sitter-javascript) `queries/highlights.scm` | `0.25.0` (`44c892e0be055ac465d5eeddae6d3e194424e7de`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `javascript/highlights-jsx.scm` | same repository, `queries/highlights-jsx.scm` | `0.25.0` (`44c892e0be055ac465d5eeddae6d3e194424e7de`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `typescript/highlights.scm` | [tree-sitter/tree-sitter-typescript](https://github.com/tree-sitter/tree-sitter-typescript) `queries/highlights.scm` | `0.23.2` (`f975a621f4e7f532fe322e13c4f79495e0a7b2e7`) | MIT, Copyright (c) 2017 Max Brunsfeld |
| `json/highlights.scm` | [tree-sitter/tree-sitter-json](https://github.com/tree-sitter/tree-sitter-json) `queries/highlights.scm` | `0.24.8` (`ee35a6ebefcef0c5c416c0d1ccec7370cfca5a24`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `bash/highlights.scm` | [tree-sitter/tree-sitter-bash](https://github.com/tree-sitter/tree-sitter-bash) `queries/highlights.scm` | `0.25.1` (`a06c2e4415e9bc0346c6b86d401879ffb44058f7`) | MIT, Copyright (c) 2017 Max Brunsfeld |
| `html/highlights.scm`, `html/injections.scm` | [tree-sitter/tree-sitter-html](https://github.com/tree-sitter/tree-sitter-html) `queries/` | `0.23.2` (`5a5ca8551a179998360b4a4ca2c0f366a35acc03`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `css/highlights.scm` | [tree-sitter/tree-sitter-css](https://github.com/tree-sitter/tree-sitter-css) `queries/highlights.scm` | `0.25.0` (`dda5cfc5722c429eaba1c910ca32c2c0c5bb1a3f`) | MIT, Copyright (c) 2018 Max Brunsfeld |
| `scss/highlights.scm` | [tree-sitter-grammars/tree-sitter-scss](https://github.com/tree-sitter-grammars/tree-sitter-scss) `queries/highlights.scm` | `1.0.0` (`eb69c8f55ecc17235f43358c65ec644578554f92`) | MIT, Copyright (c) 2024 Amaan Qureshi |
| `yaml/highlights.scm` | [tree-sitter-grammars/tree-sitter-yaml](https://github.com/tree-sitter-grammars/tree-sitter-yaml) `queries/highlights.scm` | main `a1c4812a73ec5e089de8e441fdea3a921e8d5079` (unchanged since `0.7.2`) | MIT, Copyright (c) 2024 tree-sitter-grammars contributors |
| `python/highlights.scm` | [tree-sitter/tree-sitter-python](https://github.com/tree-sitter/tree-sitter-python) `queries/highlights.scm` | `0.25.0` (`293fdc02038ee2bf0e2e206711b69c90ac0d413f`) | MIT, Copyright (c) 2016 Max Brunsfeld |
| `go/highlights.scm` | [tree-sitter/tree-sitter-go](https://github.com/tree-sitter/tree-sitter-go) `queries/highlights.scm` | `0.25.0` (`1547678a9da59885853f5f5cc8a99cc203fa2e2c`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `markdown/highlights.scm`, `markdown/injections.scm` | [tree-sitter-grammars/tree-sitter-markdown](https://github.com/tree-sitter-grammars/tree-sitter-markdown) `tree-sitter-markdown/queries/` | `0.5.4` (`41ff24a6c775492c543b09228aeb98d1cd2b3a0f`) | MIT, Copyright (c) 2021 Matthias Deiml |
| `markdown-inline/highlights.scm` | same repository, `tree-sitter-markdown-inline/queries/highlights.scm` | `0.5.4` (`41ff24a6c775492c543b09228aeb98d1cd2b3a0f`) | MIT, Copyright (c) 2021 Matthias Deiml |
| `toml/highlights.scm` | [tree-sitter-grammars/tree-sitter-toml](https://github.com/tree-sitter-grammars/tree-sitter-toml) `queries/highlights.scm` | `0.7.0` (`64b56832c2cffe41758f28e05c756a3a98d16f41`) | MIT, Copyright (c) Ika |
| `dockerfile/highlights.scm` | [camdencheek/tree-sitter-dockerfile](https://github.com/camdencheek/tree-sitter-dockerfile) `queries/highlights.scm` | `0.2.0` (`868e44ce378deb68aac902a9db68ff82d2299dd0`) | MIT, Copyright (c) 2021 Camden Cheek |
| `hcl/highlights.scm` | [nvim-treesitter/nvim-treesitter](https://github.com/nvim-treesitter/nvim-treesitter) `runtime/queries/hcl/highlights.scm` (the grammar repository ships no queries) | `d4a9b23a383266bdb0bfb42d565f31e83f27be5e` | Apache-2.0, nvim-treesitter contributors |
| `sql/highlights.scm` | [DerekStride/tree-sitter-sql](https://github.com/DerekStride/tree-sitter-sql) `queries/highlights.scm` (identical in the npm package) | `0.3.13` (`4cd7224bfcf1fee23227c4d626760341c9b26772`) | MIT, Copyright (c) 2021 Derek Stride |
| `rust/highlights.scm` | [tree-sitter/tree-sitter-rust](https://github.com/tree-sitter/tree-sitter-rust) `queries/highlights.scm` | `0.24.2` (`77a3747266f4d621d0757825e6b11edcbf991ca5`) | MIT, Copyright (c) 2017 Maxim Sokolov |
| `java/highlights.scm` | [tree-sitter/tree-sitter-java](https://github.com/tree-sitter/tree-sitter-java) `queries/highlights.scm` | `0.23.5` (`94703d5a6bed02b98e438d7cad1136c01a60ba2c`) | MIT, Copyright (c) 2017 Ayman Nadeem |
| `c/highlights.scm` | [tree-sitter/tree-sitter-c](https://github.com/tree-sitter/tree-sitter-c) `queries/highlights.scm` | `0.24.2` (`b780e47fc780ddc8da13afa35a3f4ed5c157823d`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `objc/highlights.scm` | [tree-sitter-grammars/tree-sitter-objc](https://github.com/tree-sitter-grammars/tree-sitter-objc) `queries/highlights.scm` | `3.0.2` (`18802acf31d0b5c1c1d50bdbc9eb0e1636cab9ed`) | MIT, Copyright (c) 2023 Amaan Qureshi |
| `vue/highlights.scm`, `vue/html-tags-highlights.scm` | [tree-sitter-grammars/tree-sitter-vue](https://github.com/tree-sitter-grammars/tree-sitter-vue) `queries/vue/highlights.scm` and `queries/html_tags/highlights.scm` | `ce8011a414fdf8091f4e4071752efc376f4afb08` | MIT, Copyright (c) 2024 Amaan Qureshi |
| `kotlin/highlights.scm` | [fwcd/tree-sitter-kotlin](https://github.com/fwcd/tree-sitter-kotlin) `queries/highlights.scm` (itself based on nvim-treesitter's Apache-2.0 query) | `0.3.8` (`e1a2d5ad1f61f5740677183cd4125bb071cd2f30`) | MIT, Copyright (c) 2019 fwcd |
| `ruby/highlights.scm` | [tree-sitter/tree-sitter-ruby](https://github.com/tree-sitter/tree-sitter-ruby) `queries/highlights.scm` | main `ad907a69da0c8a4f7a943a7fe012712208da6dee` (no release tag; unchanged since `0.23.1`) | MIT, Copyright (c) 2016 Rob Rix |
| `cpp/highlights.scm`, `cpp/injections.scm` | [tree-sitter/tree-sitter-cpp](https://github.com/tree-sitter/tree-sitter-cpp) `queries/` | `0.23.4` (`f41e1a044c8a84ea9fa8577fdd2eab92ec96de02`) | MIT, Copyright (c) 2014 Max Brunsfeld |
| `c-sharp/highlights.scm`, `c-sharp/injections.scm` | [tree-sitter/tree-sitter-c-sharp](https://github.com/tree-sitter/tree-sitter-c-sharp) `queries/` | `0.25.0` (`3db5b2b504ca9d7d2122d7b6867427960285e30b`) | MIT, Copyright (c) 2014-2023 Max Brunsfeld, Damien Guard, Amaan Qureshi, and contributors |
| `php/highlights.scm`, `php/injections.scm` | [tree-sitter/tree-sitter-php](https://github.com/tree-sitter/tree-sitter-php) `queries/` | `0.25.2` (`c1e13490bd656b8869cd47e6f74997ed46750a08`) | MIT, Copyright (c) 2017 Josh Vera, GitHub |
| `lua/highlights.scm`, `lua/injections.scm` | [tree-sitter-grammars/tree-sitter-lua](https://github.com/tree-sitter-grammars/tree-sitter-lua) `queries/` | `0.5.0` (`10fe0054734eec83049514ea2e718b2a56acd0c9`) | MIT, Copyright (c) 2021 Munif Tanjim |
| `xml/highlights.scm` | [tree-sitter-grammars/tree-sitter-xml](https://github.com/tree-sitter-grammars/tree-sitter-xml) `queries/xml/highlights.scm` | `0.7.0` (`4b64dd3a03ec002258d6268d712fd93716d6ab57`) | MIT, Copyright (c) 2023 ObserverOfTime |

Some upstream queries come from Neovim and carry an `; inherits:` header that the highlighter does not read. `PickySyntaxGrammar.highlightQueries` joins the inherited files explicitly (CSS before SCSS, C before Objective-C and C++, HTML tags before Vue). tree-sitter-cpp 0.23.4's query has no header yet but lists the C query first in its `tree-sitter.json`; Picky joins the pinned tree-sitter-c query, as the next tree-sitter-cpp release does with `; inherits: c`. Neovim-only predicates such as `#lua-match?` are ignored at run time, so a query that relies on them is either avoided or replaced by a Picky-owned file.

Injection queries are read the same way: an injection into a language Picky does not carry (tree-sitter-c-sharp's `regex` and `comment`, PHP's `phpdoc`) is skipped and the text keeps the host's colors.

Picky-owned files in `picky/`:

- `c-sharp-doc-injections.scm` is appended after the upstream C# injection query and replaces its XML doc comment pattern for the same range. Upstream leaves the `///` markers (the node's only children) out of the XML through tree-sitter's default, which Picky's highlighter does only when a pattern sets `picky.exclude-children`. The pattern also sets `picky.layered`, so the XML colors are drawn over the comment color and the prose keeps it.
- `json-keys.scm` is appended after the upstream JSON query so object keys keep their own color: the upstream file lists `(string) @string` after the key pattern, and the later pattern wins.
- `php-html-injections.scm` replaces the upstream PHP `injections-text.scm`, which marks the HTML around PHP blocks with a bare `(#set! injection.combined)`. SwiftTreeSitter drops a `#set!` without a value, so the Picky copy gives it one; the highlighter then parses all those HTML pieces as one document.
- `lua-fixes.scm` is appended after the upstream Lua query, which captures table braces as `@constructor`; Picky draws constructors in the type color, so the braces are cleared.
- `vue-injections.scm` replaces the upstream Vue injection query, which depends on Neovim-only predicates (`#lua-match?`, `#gsub!`, `#offset!`).

Full license texts are in the repository's `licenses/` directory and listed in `THIRD_PARTY_NOTICES.md`.

When a grammar version in `Package.swift` changes, copy that version's query files here in the same commit. When a vendored grammar changes, replace its whole `Grammars/<name>/src` folder from the new version. `PickyReviewSyntaxTests` compiles every query against its grammar, so a mismatch fails there.
