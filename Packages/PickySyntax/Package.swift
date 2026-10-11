// swift-tools-version: 5.9
//
// Syntax highlighting for Picky's review window. tree-sitter parses the code;
// the vendored highlight queries in Sources/PickySyntax/Queries map syntax
// nodes to a small set of Picky token kinds. Only Picky-owned types are
// public, so the app never sees tree-sitter or C grammar modules.
//
// JavaScript is parsed with the TSX grammar (a superset of JavaScript and
// JSX): the tree-sitter-javascript package only builds its external scanner
// when SwiftPM evaluates its manifest from the package directory, which
// Xcode does not do. Its highlight queries are vendored instead.

import PackageDescription

let package = Package(
    name: "PickySyntax",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "PickySyntax", targets: ["PickySyntax"]),
    ],
    dependencies: [
        .package(url: "https://github.com/tree-sitter/swift-tree-sitter", exact: "0.25.0"),
        .package(url: "https://github.com/alex-pinkus/tree-sitter-swift", exact: "0.7.4-with-generated-files"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-typescript", exact: "0.23.2"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-json", exact: "0.24.8"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-bash", exact: "0.25.1"),
    ],
    targets: [
        .target(
            name: "PickySyntax",
            dependencies: [
                .product(name: "SwiftTreeSitter", package: "swift-tree-sitter"),
                .product(name: "TreeSitterSwift", package: "tree-sitter-swift"),
                .product(name: "TreeSitterTypeScript", package: "tree-sitter-typescript"),
                .product(name: "TreeSitterJSON", package: "tree-sitter-json"),
                .product(name: "TreeSitterBash", package: "tree-sitter-bash"),
            ],
            resources: [.copy("Queries")]
        ),
    ]
)
