// swift-tools-version: 5.9
//
// Prints the colors the Mac's highlighter gives a file, so the web engine can be compared with it (../README.md).
// It builds Packages/PickySyntax as it is; nothing here ships.

import PackageDescription

let package = Package(
    name: "oracle",
    platforms: [.macOS(.v14)],
    dependencies: [.package(path: "../../../../../Packages/PickySyntax")],
    targets: [.executableTarget(name: "oracle", dependencies: ["PickySyntax"])]
)
