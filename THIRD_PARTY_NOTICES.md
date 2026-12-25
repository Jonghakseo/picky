# Third-Party Notices

Picky itself is proprietary software; see `LICENSE` (versions published before 2026-10-17 were Apache License 2.0). The packaged Picky.app also contains the third-party software below. Each entry names the component, its version, its license, and where the full text lives.

A packaged app carries this file and the full texts at `Contents/Resources/THIRD_PARTY_NOTICES.md` and `Contents/Resources/licenses/` (copied by `scripts/package-signed-app.sh`). In the repository they are at the top level and in `licenses/`.

Versions and licenses were taken from the pinned inputs: `agentd/package.json`, `Package.resolved`, `pnpm-lock.yaml`, `agentd/async-task-provider-deps/pnpm-lock.yaml`, and each package's own `package.json`. The npm table in section 6 comes from the production dependency trees that `scripts/package-agentd-runtime.sh` packages; regenerate it and `licenses/npm-packages.txt` with `node scripts/generate-npm-notices.mjs` when a dependency changes.

## 1. App components (Swift)

| Component | Version | License | Copyright | Full text |
| --- | --- | --- | --- | --- |
| [Sparkle](https://github.com/sparkle-project/Sparkle) (embedded as `Sparkle.framework`) | 2.10.1 | MIT, plus the external licenses Sparkle lists (bsdiff, sais-lite, ed25519, SUSignatureVerifier) | Andy Matuschak, Elgato Systems GmbH, Kornel Lesiński, Mayur Pawashe, C.W. Betts, Petroules Corporation, Big Nerd Ranch, and the authors named in the file | `licenses/sparkle-LICENSE.txt` |
| [SwiftTerm](https://github.com/migueldeicaza/SwiftTerm) (statically linked, plus `SwiftTerm_SwiftTerm.bundle`) | 1.21.0 | MIT | Miguel de Icaza; xterm.js authors; SourceLair Private Company; Christopher Jeffrey | `licenses/swiftterm-LICENSE.txt` |
| [argmax-oss-swift](https://github.com/argmaxinc/argmax-oss-swift) (`SpeakerKit` with the `ArgmaxCore` and `WhisperKit` modules it needs, statically linked) | 1.2.0 | MIT | argmax, inc. | `licenses/argmax-oss-swift-LICENSE.txt` |

Meeting speaker diarization downloads the [SpeakerKit Core ML models](https://huggingface.co/argmaxinc/speakerkit-coreml) (commit `556fc52a13327837688f02289457cded017802e9`) from Hugging Face the first time it runs and keeps them under `~/Library/Application Support/Picky/Models/SpeakerKit`; they are not inside the app. They are Argmax's Core ML conversion of [pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) by pyannoteAI, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Syntax highlighting in the review window (local package `Packages/PickySyntax`, statically linked; each grammar also ships a `TreeSitter*.bundle` of query files):

| Component | Version | License | Copyright | Full text |
| --- | --- | --- | --- | --- |
| [tree-sitter](https://github.com/tree-sitter/tree-sitter) (C runtime) | 0.25.10 | MIT | Max Brunsfeld and contributors | `licenses/tree-sitter-LICENSE.txt` |
| [SwiftTreeSitter](https://github.com/tree-sitter/swift-tree-sitter) | 0.10.0 | BSD-3-Clause | Chime | `licenses/swift-tree-sitter-LICENSE.txt` |
| [tree-sitter-swift](https://github.com/alex-pinkus/tree-sitter-swift) (grammar and highlight query) | `0.7.4-with-generated-files` | MIT | alex-pinkus | `licenses/tree-sitter-swift-LICENSE.txt` |
| [tree-sitter-typescript](https://github.com/tree-sitter/tree-sitter-typescript) (TypeScript and TSX grammars, highlight query) | 0.23.2 | MIT | Max Brunsfeld | `licenses/tree-sitter-typescript-LICENSE.txt` |
| [tree-sitter-json](https://github.com/tree-sitter/tree-sitter-json) (grammar and highlight query) | 0.24.8 | MIT | Max Brunsfeld | `licenses/tree-sitter-json-LICENSE.txt` |
| [tree-sitter-bash](https://github.com/tree-sitter/tree-sitter-bash) (grammar and highlight query) | 0.25.1 | MIT | Max Brunsfeld | `licenses/tree-sitter-bash-LICENSE.txt` |
| [tree-sitter-javascript](https://github.com/tree-sitter/tree-sitter-javascript) (highlight queries only, vendored) | 0.25.0 | MIT | Max Brunsfeld | `licenses/tree-sitter-javascript-LICENSE.txt` |
| [tree-sitter-html](https://github.com/tree-sitter/tree-sitter-html) (grammar, highlight and injection queries) | 0.23.2 | MIT | Max Brunsfeld | `licenses/tree-sitter-html-LICENSE.txt` |
| [tree-sitter-css](https://github.com/tree-sitter/tree-sitter-css) (grammar and highlight query, vendored) | 0.25.0 | MIT | Max Brunsfeld | `licenses/tree-sitter-css-LICENSE.txt` |
| [tree-sitter-scss](https://github.com/tree-sitter-grammars/tree-sitter-scss) (grammar and highlight query) | 1.0.0 | MIT | Amaan Qureshi | `licenses/tree-sitter-scss-LICENSE.txt` |
| [tree-sitter-yaml](https://github.com/tree-sitter-grammars/tree-sitter-yaml) (grammar and highlight query, vendored) | commit `a1c4812a73ec5e089de8e441fdea3a921e8d5079` (after 0.7.2, no release tag) | MIT | tree-sitter-grammars contributors; Ika | `licenses/tree-sitter-yaml-LICENSE.txt` |
| [tree-sitter-python](https://github.com/tree-sitter/tree-sitter-python) (grammar and highlight query, vendored) | 0.25.0 | MIT | Max Brunsfeld | `licenses/tree-sitter-python-LICENSE.txt` |
| [tree-sitter-go](https://github.com/tree-sitter/tree-sitter-go) (grammar and highlight query) | 0.25.0 | MIT | Max Brunsfeld | `licenses/tree-sitter-go-LICENSE.txt` |
| [tree-sitter-markdown](https://github.com/tree-sitter-grammars/tree-sitter-markdown) (block and inline grammars, highlight and injection queries) | 0.5.4 | MIT | Matthias Deiml | `licenses/tree-sitter-markdown-LICENSE.txt` |
| [tree-sitter-toml](https://github.com/tree-sitter-grammars/tree-sitter-toml) (grammar and highlight query) | 0.7.0 | MIT | Ika | `licenses/tree-sitter-toml-LICENSE.txt` |
| [tree-sitter-dockerfile](https://github.com/camdencheek/tree-sitter-dockerfile) (grammar and highlight query) | 0.2.0 | MIT | Camden Cheek | `licenses/tree-sitter-dockerfile-LICENSE.txt` |
| [tree-sitter-hcl](https://github.com/tree-sitter-grammars/tree-sitter-hcl) (grammar) | 1.2.0 | Apache-2.0 | tree-sitter-hcl contributors | `licenses/tree-sitter-hcl-LICENSE.txt` |
| [nvim-treesitter](https://github.com/nvim-treesitter/nvim-treesitter) (HCL highlight query only, vendored) | commit `d4a9b23a383266bdb0bfb42d565f31e83f27be5e` | Apache-2.0 | nvim-treesitter contributors | `licenses/nvim-treesitter-LICENSE.txt` |
| [tree-sitter-sql](https://github.com/DerekStride/tree-sitter-sql) (grammar and highlight query, vendored from the npm package) | 0.3.13 | MIT | Derek Stride | `licenses/tree-sitter-sql-LICENSE.txt` |
| [tree-sitter-rust](https://github.com/tree-sitter/tree-sitter-rust) (grammar and highlight query) | 0.24.2 | MIT | Maxim Sokolov | `licenses/tree-sitter-rust-LICENSE.txt` |
| [tree-sitter-java](https://github.com/tree-sitter/tree-sitter-java) (grammar and highlight query) | 0.23.5 | MIT | Ayman Nadeem | `licenses/tree-sitter-java-LICENSE.txt` |
| [tree-sitter-c](https://github.com/tree-sitter/tree-sitter-c) (grammar and highlight query) | 0.24.2 | MIT | Max Brunsfeld | `licenses/tree-sitter-c-LICENSE.txt` |
| [tree-sitter-objc](https://github.com/tree-sitter-grammars/tree-sitter-objc) (grammar and highlight query) | 3.0.2 | MIT | Amaan Qureshi | `licenses/tree-sitter-objc-LICENSE.txt` |
| [tree-sitter-vue](https://github.com/tree-sitter-grammars/tree-sitter-vue) (grammar and highlight queries, vendored) | commit `ce8011a414fdf8091f4e4071752efc376f4afb08` (no release tag) | MIT | Amaan Qureshi | `licenses/tree-sitter-vue-LICENSE.txt` |
| [tree-sitter-kotlin](https://github.com/fwcd/tree-sitter-kotlin) (grammar and highlight query) | 0.3.8 | MIT | fwcd | `licenses/tree-sitter-kotlin-LICENSE.txt` |
| [tree-sitter-ruby](https://github.com/tree-sitter/tree-sitter-ruby) (grammar and highlight query) | commit `ad907a69da0c8a4f7a943a7fe012712208da6dee` (after 0.23.1, no release tag) | MIT | Rob Rix | `licenses/tree-sitter-ruby-LICENSE.txt` |
| [tree-sitter-cpp](https://github.com/tree-sitter/tree-sitter-cpp) (grammar, highlight and injection queries) | 0.23.4 | MIT | Max Brunsfeld | `licenses/tree-sitter-cpp-LICENSE.txt` |
| [tree-sitter-c-sharp](https://github.com/tree-sitter/tree-sitter-c-sharp) (grammar, highlight and injection queries) | 0.25.0 | MIT | Max Brunsfeld, Damien Guard, Amaan Qureshi, and contributors | `licenses/tree-sitter-c-sharp-LICENSE.txt` |
| [tree-sitter-php](https://github.com/tree-sitter/tree-sitter-php) (grammar, highlight and injection queries) | 0.25.2 | MIT | Josh Vera, GitHub | `licenses/tree-sitter-php-LICENSE.txt` |
| [tree-sitter-lua](https://github.com/tree-sitter-grammars/tree-sitter-lua) (grammar, highlight and injection queries, vendored) | 0.5.0 | MIT | Munif Tanjim | `licenses/tree-sitter-lua-LICENSE.txt` |
| [tree-sitter-xml](https://github.com/tree-sitter-grammars/tree-sitter-xml) (XML and DTD grammars, XML highlight query) | 0.7.0 | MIT | ObserverOfTime | `licenses/tree-sitter-xml-LICENSE.txt` |

The vendored grammar sources, query files, and their commits are listed in `Packages/PickySyntax/PROVENANCE.md`.

Mermaid diagrams in conversation bubbles and the report viewer (bundled as `Contents/Resources/picky-mermaid.js`, run in JavaScriptCore; built by `agentd/scripts/build-mermaid-bundle.mjs`):

| Component | Version | License | Copyright | Full text |
| --- | --- | --- | --- | --- |
| [lovely-mermaid](https://github.com/xl0/lovely-mermaid) (formerly grok-mermaid) | 0.3.3 | Apache-2.0 | SpaceXAI; Alexey Zaytsev | `licenses/lovely-mermaid-LICENSE.txt` |

`swift-argument-parser` 1.7.1 (Apache-2.0) appears in `Package.resolved` only because SwiftTerm's `Termcast` executable and argmax-oss-swift's `argmax-cli` use it. Picky links neither executable nor the library, so it is not distributed.

## 2. Bundled font

### Symbols Nerd Font Mono (`SymbolsNerdFontMono-Regular.ttf`)

[Nerd Fonts](https://github.com/ryanoasis/nerd-fonts) "Symbols Only" font, release 3.4.0, copyright (c) 2016 Ryan McIntyre. Nerd Fonts lists this font as MIT. The font file is a patched collection of icon sets with their own licenses:

| Glyph set | License |
| --- | --- |
| Codicons | CC BY 4.0 |
| Devicons | MIT |
| Font Awesome (the CC 4.0 icons) | CC BY 4.0 |
| Font Awesome Extension | MIT |
| Font Logos | Unlicensed |
| IEC Power Symbols | MIT |
| Material Design Icons | Apache-2.0 |
| Seti-UI (modified, "Original Source") | MIT |
| Octicons | MIT |
| Pomicons | SIL OFL 1.1 |
| Powerline Extra Symbols | MIT |
| Powerline Symbols | Free License |
| Weather Icons | SIL OFL 1.1 |

Source: Nerd Fonts `license-audit.md` at tag v3.4.0. CC BY 4.0 glyphs (Codicons, Font Awesome) are shared here under <https://creativecommons.org/licenses/by/4.0/>, and the font was changed by the Nerd Fonts patcher. Full texts: `licenses/nerd-fonts-LICENSE.md` (MIT and SIL OFL 1.1), `licenses/nerd-fonts-license-audit.md`, and `Picky/Resources/Fonts/NerdFontsSymbolsOnly-LICENSE.txt` (the copy shipped next to the font).

### Fonts of the desktop web pages

The Windows client's pages (`web/ui/src/styles/desktop-fonts.css`) bundle two fonts, unmodified. Picky.app and the phone web app do not contain them.

| Font | Version | License | Full text |
| --- | --- | --- | --- |
| [Pretendard Variable](https://github.com/orioncactus/pretendard) (npm `pretendard`) | 1.3.9 | SIL OFL 1.1, copyright (c) 2021 Kil Hyung-jin, with Reserved Font Name Pretendard | `licenses/pretendard-LICENSE.txt` |
| [D2Coding](https://github.com/naver/d2codingfont) (npm `@fontsource/d2coding`) | 5.2.1 | SIL OFL 1.1, copyright (c) 2015 NAVER Corporation, with Reserved Font Names D2Coding and D2Coding-Bold | `licenses/d2coding-LICENSE.txt` |

### Syntax colors of the desktop web pages

The review window of the Windows client's pages colors code with the tree-sitter runtime and grammars compiled to WebAssembly. Picky.app contains the same grammars as native code (the tables above name their licenses); the phone web app contains neither.

| Component | Version | License | Full text |
| --- | --- | --- | --- |
| [web-tree-sitter](https://github.com/tree-sitter/tree-sitter) (npm `web-tree-sitter`) | 0.25.10 | MIT, copyright (c) 2018-2024 Max Brunsfeld | `licenses/tree-sitter-LICENSE.txt` |
| Grammars for Bash, CSS, HTML, JSON, Markdown, Python, Swift, TypeScript, TSX and YAML (`web/ui/syntax/grammars/`) | `web/ui/syntax/versions.json` | MIT, as listed for each above | `licenses/tree-sitter-*-LICENSE.txt` |

## 3. Bundled runtime

| Component | Version | License | Full text |
| --- | --- | --- | --- |
| [Node.js](https://nodejs.org) (`Contents/Resources/agentd-runtime/bin/node`, darwin-arm64 build from nodejs.org) | 24.24.0 (pinned by `agentd/package.json#engines.node`) | MIT. Node's license file also lists the licenses of the components compiled into the binary (V8, OpenSSL, ICU, zlib, and others). | `licenses/node-LICENSE.txt` |
| [npm](https://github.com/npm/cli) CLI (`Contents/Resources/agentd-runtime/lib/node_modules/npm`) | 11.21.3 (the version inside Node 24.24.0) | Artistic-2.0 | `licenses/npm-LICENSE.txt` |

npm ships its own bundled dependencies under `agentd-runtime/lib/node_modules/npm/node_modules/`. Each keeps its license file in its own folder.

| Component | Version | License | Full text |
| --- | --- | --- | --- |
| [Cua Driver](https://github.com/trycua/cua) (`Contents/Helpers/cua-driver`, the darwin-arm64 CLI binary from release `cua-driver-rs-v0.84.0`; device control engine, see `docs/device-control-design.md`) | 0.84.0 (pinned by `scripts/fetch-cua-driver.sh`) | MIT, copyright (c) 2025 Cua AI, Inc. The binary also embeds MIT-licensed code from trope-cua, Interface-Agent, yabai, QuickJS-ng, rquickjs and others, the Inter typeface (SIL Open Font License 1.1), and statically links the unmodified MPL-2.0 crates `uniffi`, `uniffi_core` and `uniffi_pipeline` 0.31.0 (source on crates.io), all listed in its own notices. | `licenses/cua-driver-LICENSE.txt`, `licenses/cua-driver-THIRD_PARTY_NOTICES.md` |

## 4. Pi runtime and Picky-owned ports

- The Pi SDK and CLI (`@earendil-works/pi-ai`, `pi-coding-agent`, `pi-tui` and their `@earendil-works` dependencies) are MIT, copyright (c) 2025 Mario Zechner (<https://github.com/earendil-works/pi>). The published packages carry no license file, so the text in `licenses/npm-packages.txt` is the upstream repository's `LICENSE`.
- Picky applies `patches/pi-coding-agent@1.5.2.patch` to `@earendil-works/pi-coding-agent` 1.5.2. It makes an abort that arrives while the working-directory check is pending stop the bash tool instead of running the command.
- `@ryan_nookpi/pi-extension-enhanced-bash` 0.1.0 and `@ryan_nookpi/pi-extension-subagent` 0.7.2 are vendored under `agentd/vendor/async-task-providers/` with a local timing patch (see `PROVENANCE.txt` there). Both are MIT, copyright (c) 2026 Jonghak Seo.
- The built-in Task engine under `agentd/src/runtime/task/` is a port of `@ryan_nookpi/pi-extension-task` 0.0.1, MIT, copyright (c) 2026 Jonghak Seo. The license text is in `agentd/src/runtime/task/PROVENANCE.md`.

## 5. msedge-tts 2.1.1

Picky's optional Edge TTS adapter uses [msedge-tts](https://github.com/Migushthe2nd/MsEdgeTTS), copyright Migushthe2nd and contributors.

Licensed under the MIT License. The package's complete license text is in `licenses/npm-packages.txt` and ships with the dependency at `agentd/node_modules/msedge-tts/LICENSE`.

## 6. npm packages inside the app

Full license and notice texts for every package below are in `licenses/npm-packages.txt`. Both this section and that file are generated by `scripts/generate-npm-notices.mjs`; run it after a dependency changes.

### Other notes

- `standardwebhooks` 1.1.1: MIT per package.json; upstream repository LICENSE is Apache-2.0. The upstream text is in `licenses/npm-packages.txt`.
- Some published packages ship no license file: `@aws-sdk/credential-provider-http` 3.972.73, `@aws-sdk/credential-provider-login` 3.972.78, `@aws-sdk/nested-clients` 3.997.45, the `@earendil-works/*` packages, `@resvg/resvg-wasm` 2.6.2, `agent-base` 6.0.2, `data-uri-to-buffer` 4.0.1, `https-proxy-agent` 5.0.1, `proxy-agent-negotiate` 1.1.0, `standardwebhooks` 1.1.1. `licenses/npm-packages.txt` states for each which source the text came from (`third-party/npm-license-fallbacks.json`).
- Packages that appear in more than one place (the main runtime, the provider capsule, the phone web app) are listed once, with every place named.

### Package list

| Package | Version | License | Shipped in |
| --- | --- | --- | --- |
| @anthropic-ai/sdk | 0.129.0 | MIT | agentd runtime |
| @aws-sdk/client-bedrock-runtime | 3.1127.0 | Apache-2.0 | agentd runtime |
| @aws-sdk/core | 3.978.0 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-env | 3.972.71 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-http | 3.972.73 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-ini | 3.973.16 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-login | 3.972.78 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-node | 3.972.82 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-node | 3.972.83 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-process | 3.972.71 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-sso | 3.973.15 | Apache-2.0 | agentd runtime |
| @aws-sdk/credential-provider-web-identity | 3.972.77 | Apache-2.0 | agentd runtime |
| @aws-sdk/eventstream-handler-node | 3.972.34 | Apache-2.0 | agentd runtime |
| @aws-sdk/middleware-eventstream | 3.972.29 | Apache-2.0 | agentd runtime |
| @aws-sdk/middleware-websocket | 3.972.53 | Apache-2.0 | agentd runtime |
| @aws-sdk/nested-clients | 3.997.45 | Apache-2.0 | agentd runtime |
| @aws-sdk/signature-v4-multi-region | 3.996.46 | Apache-2.0 | agentd runtime |
| @aws-sdk/token-providers | 3.1127.0 | Apache-2.0 | agentd runtime |
| @aws-sdk/token-providers | 3.1129.0 | Apache-2.0 | agentd runtime |
| @aws-sdk/types | 3.974.5 | Apache-2.0 | agentd runtime |
| @aws-sdk/xml-builder | 3.972.40 | Apache-2.0 | agentd runtime |
| @aws/lambda-invoke-store | 0.3.0 | Apache-2.0 | agentd runtime |
| @babel/runtime | 7.29.7 | MIT | agentd runtime |
| @earendil-works/pi-agent-core | 1.11.0 | MIT | agentd runtime |
| @earendil-works/pi-ai | 1.11.0 | MIT | agentd runtime |
| @earendil-works/pi-codemode | 1.11.0 | MIT | agentd runtime |
| @earendil-works/pi-coding-agent | 1.11.0 | MIT | agentd runtime |
| @earendil-works/pi-mcp | 1.11.0 | MIT | agentd runtime |
| @earendil-works/pi-schema | 1.11.0 | MIT | agentd runtime |
| @earendil-works/pi-telemetry | 1.11.0 | MIT | agentd runtime |
| @earendil-works/pi-tui | 1.11.0 | MIT | agentd runtime |
| @google/genai | 3.6.1 | Apache-2.0 | agentd runtime |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 | agentd runtime |
| @preact/signals-core | 1.15.0 | MIT | phone web app bundle |
| @preact/signals | 2.12.0 | MIT | phone web app bundle |
| @protobufjs/aspromise | 1.1.2 | BSD-3-Clause | agentd runtime |
| @protobufjs/base64 | 1.1.2 | BSD-3-Clause | agentd runtime |
| @protobufjs/codegen | 2.0.5 | BSD-3-Clause | agentd runtime |
| @protobufjs/eventemitter | 1.1.1 | BSD-3-Clause | agentd runtime |
| @protobufjs/fetch | 1.1.1 | BSD-3-Clause | agentd runtime |
| @protobufjs/float | 1.0.2 | BSD-3-Clause | agentd runtime |
| @protobufjs/path | 1.1.2 | BSD-3-Clause | agentd runtime |
| @protobufjs/pool | 1.1.0 | BSD-3-Clause | agentd runtime |
| @protobufjs/utf8 | 1.1.2 | BSD-3-Clause | agentd runtime |
| @resvg/resvg-wasm | 2.6.2 | MPL-2.0 | agentd runtime |
| @ryan_nookpi/pi-extension-enhanced-bash | 0.1.0 | MIT | async provider capsule (vendored source) |
| @ryan_nookpi/pi-extension-subagent | 0.7.2 | MIT | async provider capsule (vendored source) |
| @silvia-odwyer/photon-node | 0.3.4 | Apache-2.0 | agentd runtime |
| @smithy/core | 3.34.1 | Apache-2.0 | agentd runtime |
| @smithy/credential-provider-imds | 4.5.2 | Apache-2.0 | agentd runtime |
| @smithy/fetch-http-handler | 5.8.0 | Apache-2.0 | agentd runtime |
| @smithy/node-http-handler | 4.12.1 | Apache-2.0 | agentd runtime |
| @smithy/signature-v4 | 5.7.3 | Apache-2.0 | agentd runtime |
| @smithy/types | 4.18.0 | Apache-2.0 | agentd runtime |
| @stablelib/base64 | 1.0.1 | MIT | agentd runtime |
| @types/node | 24.13.3 | MIT | agentd runtime |
| @types/retry | 0.12.0 | MIT | agentd runtime |
| agent-base | 6.0.2 | MIT | agentd runtime |
| agent-base | 7.1.4 | MIT | agentd runtime |
| agent-base | 9.0.0 | MIT | agentd runtime |
| asynckit | 0.4.0 | MIT | agentd runtime |
| axios | 1.21.0 | MIT | agentd runtime |
| balanced-match | 4.0.4 | MIT | agentd runtime |
| base64-js | 1.5.1 | MIT | agentd runtime |
| bignumber.js | 9.3.1 | MIT | agentd runtime |
| bowser | 2.14.1 | MIT | agentd runtime |
| brace-expansion | 5.0.12 | MIT | agentd runtime |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause | agentd runtime |
| buffer | 6.0.3 | MIT | agentd runtime |
| call-bind-apply-helpers | 1.0.2 | MIT | agentd runtime |
| chalk | 6.0.0 | MIT | agentd runtime |
| chrome-devtools-mcp | 1.17.0 | BSD-3-Clause | agentd runtime |
| combined-stream | 1.0.8 | MIT | agentd runtime |
| commander | 14.0.3 | MIT | agentd runtime |
| cross-spawn | 7.1.2 | MIT | agentd runtime |
| data-uri-to-buffer | 4.0.1 | MIT | agentd runtime |
| debug | 4.4.3 | MIT | agentd runtime |
| delayed-stream | 1.0.0 | MIT | agentd runtime |
| diff | 8.0.4 | BSD-3-Clause | agentd runtime |
| dunder-proto | 1.0.1 | MIT | agentd runtime |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 | agentd runtime |
| es-define-property | 1.0.1 | MIT | agentd runtime |
| es-errors | 1.3.0 | MIT | agentd runtime |
| es-object-atoms | 1.1.2 | MIT | agentd runtime |
| es-set-tostringtag | 2.1.0 | MIT | agentd runtime |
| extend | 3.0.2 | MIT | agentd runtime |
| fast-sha256 | 1.3.0 | Unlicense | agentd runtime |
| fetch-blob | 3.2.0 | MIT | agentd runtime |
| follow-redirects | 1.16.2 | MIT | agentd runtime |
| form-data | 4.0.6 | MIT | agentd runtime |
| formdata-polyfill | 4.0.10 | MIT | agentd runtime |
| function-bind | 1.1.2 | MIT | agentd runtime |
| gaxios | 7.3.0 | Apache-2.0 | agentd runtime |
| gcp-metadata | 8.1.2 | Apache-2.0 | agentd runtime |
| get-east-asian-width | 1.6.0 | MIT | agentd runtime |
| get-intrinsic | 1.3.0 | MIT | agentd runtime |
| get-proto | 1.0.1 | MIT | agentd runtime |
| google-auth-library | 10.9.1 | Apache-2.0 | agentd runtime |
| google-logging-utils | 1.1.3 | Apache-2.0 | agentd runtime |
| gopd | 1.2.0 | MIT | agentd runtime |
| graceful-fs | 4.2.11 | ISC | agentd runtime |
| has-symbols | 1.1.0 | MIT | agentd runtime |
| has-tostringtag | 1.0.2 | MIT | agentd runtime |
| hasown | 2.0.4 | MIT | agentd runtime |
| highlight.js | 10.7.3 | BSD-3-Clause | agentd runtime |
| hosted-git-info | 9.0.3 | ISC | agentd runtime |
| http-proxy-agent | 9.1.0 | MIT | agentd runtime |
| https-proxy-agent | 5.0.1 | MIT | agentd runtime |
| https-proxy-agent | 7.0.6 | MIT | agentd runtime |
| https-proxy-agent | 9.1.0 | MIT | agentd runtime |
| ieee754 | 1.2.1 | BSD-3-Clause | agentd runtime |
| ignore | 7.0.8 | MIT | agentd runtime |
| inherits | 2.0.4 | ISC | agentd runtime |
| isexe | 2.0.0 | ISC | agentd runtime |
| isomorphic-ws | 5.0.0 | MIT | agentd runtime |
| jiti | 2.7.0 | MIT | agentd runtime |
| json-bigint | 1.0.0 | MIT | agentd runtime |
| json-schema-to-ts | 3.1.1 | MIT | agentd runtime |
| jsonrepair | 3.15.0 | ISC | agentd runtime |
| jsqr | 1.4.0 | Apache-2.0 | agentd runtime, phone web app bundle |
| jwa | 2.0.1 | MIT | agentd runtime |
| jws | 4.0.1 | MIT | agentd runtime |
| long | 5.3.2 | Apache-2.0 | agentd runtime |
| lovely-mermaid | 0.3.3 | Apache-2.0 | agentd runtime, phone web app bundle |
| lru-cache | 11.5.2 | BlueOak-1.0.0 | agentd runtime |
| marked-cjk-friendly | 0.1.2 | MIT | agentd runtime |
| marked | 18.0.11 | MIT | agentd runtime |
| marked | 18.4.2 | MIT | phone web app bundle |
| math-intrinsics | 1.1.0 | MIT | agentd runtime |
| mime-db | 1.52.0 | MIT | agentd runtime |
| mime-types | 2.1.35 | MIT | agentd runtime |
| minimatch | 11.0.13 | BlueOak-1.0.0 | agentd runtime |
| ms | 2.1.3 | MIT | agentd runtime |
| msedge-tts | 2.1.1 | MIT | agentd runtime |
| node-domexception | 1.0.0 | MIT | agentd runtime |
| node-fetch | 3.3.2 | MIT | agentd runtime |
| openai | 7.59.0 | Apache-2.0 | agentd runtime |
| p-retry | 4.6.2 | MIT | agentd runtime |
| partial-json | 0.1.7 | MIT | agentd runtime |
| path-key | 3.1.1 | MIT | agentd runtime |
| preact | 11.3.0 | MIT | phone web app bundle |
| proper-lockfile | 4.1.2 | MIT | agentd runtime |
| protobufjs | 7.6.6 | BSD-3-Clause | agentd runtime |
| proxy-agent-negotiate | 1.1.0 | MIT | agentd runtime |
| proxy-from-env | 2.1.0 | MIT | agentd runtime |
| quickjs-wasi | 3.6.2 | MIT | agentd runtime |
| readable-stream | 3.6.2 | MIT | agentd runtime |
| retry | 0.12.0 | MIT | agentd runtime |
| retry | 0.13.1 | MIT | agentd runtime |
| safe-buffer | 5.2.1 | MIT | agentd runtime |
| semver | 7.8.6 | ISC | agentd runtime |
| shebang-command | 2.0.0 | MIT | agentd runtime |
| shebang-regex | 3.0.0 | MIT | agentd runtime |
| signal-exit | 3.0.7 | ISC | agentd runtime |
| standardwebhooks | 1.1.1 | MIT per package.json; upstream repository LICENSE is Apache-2.0 | agentd runtime |
| stream-browserify | 3.0.0 | MIT | agentd runtime |
| string_decoder | 1.3.0 | MIT | agentd runtime |
| ts-algebra | 2.0.0 | MIT | agentd runtime |
| tslib | 2.8.1 | 0BSD | agentd runtime |
| typebox | 1.3.27 | MIT | agentd runtime |
| undici-types | 7.18.2 | MIT | agentd runtime |
| undici | 8.12.4 | MIT | agentd runtime |
| util-deprecate | 1.0.2 | MIT | agentd runtime |
| web-streams-polyfill | 3.3.3 | MIT | agentd runtime |
| which | 2.0.2 | ISC | agentd runtime |
| ws | 8.23.4 | MIT | agentd runtime |
| yaml | 2.9.0 | ISC | agentd runtime, async provider capsule |
| zod | 4.6.7 | MIT | agentd runtime |

## 7. Names and logos of other companies

The service logos in the app's asset catalog (Figma, GitHub, Gmail, Google Docs, Drive, Sheets and Slides, Jira, Linear, Notion, Sentry, Slack, Claude and OpenAI) identify those products in the UI. They are trademarks of their owners. Picky is not affiliated with or endorsed by them. Their use is covered by each owner's brand guidelines, not by the licenses above.

## 8. Icons of the Windows client

The Windows client draws its icons from [Fluent System Icons](https://github.com/microsoft/fluentui-system-icons) 1.1.348 (`@fluentui/svg-icons`), copyright Microsoft Corporation, MIT License. Picky ships the path data of the icons listed in `web/ui/icon/map.json`, copied into `web/ui/src/icon/glyphs.generated.ts`; the macOS app and the phone web app do not contain them. The full text is in `licenses/fluentui-system-icons-LICENSE.txt`.
