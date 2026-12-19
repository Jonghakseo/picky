// swift-tools-version: 5.9
//
// Syntax highlighting for Picky's review window. tree-sitter parses the code;
// the vendored highlight queries in Sources/PickySyntax/Queries map syntax
// nodes to a small set of Picky token kinds. Only Picky-owned types are
// public, so the app never sees tree-sitter or C grammar modules.
//
// Most grammars come from their upstream Swift packages. A few are vendored
// under Grammars/ instead (see PROVENANCE.md):
// - CSS, Python, YAML, and Lua only add their external scanner when SwiftPM
//   evaluates the manifest from the package directory, which Xcode does not
//   do. JavaScript has the same problem and is parsed with the TSX grammar
//   (a superset of JavaScript and JSX); only its queries are vendored.
// - SQL's release tags do not carry the generated parser; it is copied from
//   the npm package of the same version.
// - Vue has neither a Swift package nor release tags.

import PackageDescription

/// A grammar vendored under Grammars/<folder>, built from its generated parser
/// and optional external scanner.
///
/// `quietScanner` silences -Wshorten-64-to-32, which Xcode turns on and some
/// upstream scanners trip when they return a buffer size. The vendored sources
/// stay unmodified (PROVENANCE.md), so the flag is set here, only for those
/// grammars. unsafeFlags is accepted because this is a local path package.
func vendoredGrammar(_ name: String, folder: String, scanner: Bool = true, quietScanner: Bool = false) -> Target {
    .target(
        name: name,
        path: "Grammars/\(folder)",
        sources: scanner ? ["src/parser.c", "src/scanner.c"] : ["src/parser.c"],
        publicHeadersPath: "include",
        cSettings: [.headerSearchPath("src")]
            + (quietScanner ? [.unsafeFlags(["-Wno-shorten-64-to-32"])] : [])
    )
}

let package = Package(
    name: "PickySyntax",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "PickySyntax", targets: ["PickySyntax"]),
    ],
    dependencies: [
        .package(url: "https://github.com/tree-sitter/swift-tree-sitter", exact: "0.10.0"),
        .package(url: "https://github.com/alex-pinkus/tree-sitter-swift", exact: "0.7.4-with-generated-files"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-typescript", exact: "0.23.2"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-json", exact: "0.24.8"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-bash", exact: "0.25.1"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-html", exact: "0.23.2"),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-scss", exact: "1.0.0"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-go", exact: "0.25.0"),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-markdown", exact: "0.5.4"),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-toml", exact: "0.7.0"),
        .package(url: "https://github.com/camdencheek/tree-sitter-dockerfile", exact: "0.2.0"),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-hcl", exact: "1.2.0"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-rust", exact: "0.24.2"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-java", exact: "0.23.5"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-c", exact: "0.24.2"),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-objc", exact: "3.0.2"),
        .package(url: "https://github.com/fwcd/tree-sitter-kotlin", exact: "0.3.8"),
        // Untagged main commit after 0.23.1: it fixes buffer overflows when the
        // scanner serializes heredocs, and is the only source change since
        // 0.23.1. Return to `exact:` with the next release tag.
        .package(url: "https://github.com/tree-sitter/tree-sitter-ruby", revision: "ad907a69da0c8a4f7a943a7fe012712208da6dee"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-cpp", exact: "0.23.4"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-c-sharp", exact: "0.25.0"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-php", exact: "0.25.2"),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-xml", exact: "0.7.0"),
    ],
    targets: [
        vendoredGrammar("PickyGrammarCSS", folder: "css"),
        vendoredGrammar("PickyGrammarPython", folder: "python", quietScanner: true),
        vendoredGrammar("PickyGrammarYAML", folder: "yaml", quietScanner: true),
        vendoredGrammar("PickyGrammarSQL", folder: "sql", quietScanner: true),
        vendoredGrammar("PickyGrammarVue", folder: "vue"),
        vendoredGrammar("PickyGrammarLua", folder: "lua"),
        .target(
            name: "PickySyntax",
            dependencies: [
                .product(name: "SwiftTreeSitter", package: "swift-tree-sitter"),
                .product(name: "TreeSitterSwift", package: "tree-sitter-swift"),
                .product(name: "TreeSitterTypeScript", package: "tree-sitter-typescript"),
                .product(name: "TreeSitterJSON", package: "tree-sitter-json"),
                .product(name: "TreeSitterBash", package: "tree-sitter-bash"),
                .product(name: "TreeSitterHTML", package: "tree-sitter-html"),
                .product(name: "TreeSitterSCSS", package: "tree-sitter-scss"),
                .product(name: "TreeSitterGo", package: "tree-sitter-go"),
                .product(name: "TreeSitterMarkdown", package: "tree-sitter-markdown"),
                .product(name: "TreeSitterTOML", package: "tree-sitter-toml"),
                .product(name: "TreeSitterDockerfile", package: "tree-sitter-dockerfile"),
                .product(name: "TreeSitterHCL", package: "tree-sitter-hcl"),
                .product(name: "TreeSitterRust", package: "tree-sitter-rust"),
                .product(name: "TreeSitterJava", package: "tree-sitter-java"),
                .product(name: "TreeSitterC", package: "tree-sitter-c"),
                .product(name: "TreeSitterObjc", package: "tree-sitter-objc"),
                .product(name: "TreeSitterKotlin", package: "tree-sitter-kotlin"),
                .product(name: "TreeSitterRuby", package: "tree-sitter-ruby"),
                .product(name: "TreeSitterCPP", package: "tree-sitter-cpp"),
                .product(name: "TreeSitterCSharp", package: "tree-sitter-c-sharp"),
                .product(name: "TreeSitterPHP", package: "tree-sitter-php"),
                .product(name: "TreeSitterXML", package: "tree-sitter-xml"),
                "PickyGrammarCSS",
                "PickyGrammarPython",
                "PickyGrammarYAML",
                "PickyGrammarSQL",
                "PickyGrammarVue",
                "PickyGrammarLua",
            ],
            resources: [.copy("Queries")],
            // Clients such as the swiftc render harnesses that import Picky
            // must not need the tree-sitter modules, so the highlighter keeps
            // its `@_implementationOnly` imports (`internal import` would make
            // clients load them, since the package has no library evolution).
            // This feature makes those imports safe: a tree-sitter type in the
            // package's layout or public interface is a compile error, so the
            // private type that stores them must stay `@_implementationOnly`.
            // An unknown feature name is accepted silently: if PickySyntax's
            // import warnings come back, look up this feature's replacement
            // in the toolchain's `ImplementationOnlyDeprecated` note.
            swiftSettings: [.enableExperimentalFeature("CheckImplementationOnly")]
        ),
    ]
)
