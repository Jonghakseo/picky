//
//  PickyHostRuntimeChoice.swift
//  Picky
//
//  Which Node and Host entry the LaunchAgent's `picky-host` runs (docs/host-version-handover.md): the runtime copy
//  `<app support>/Runtime/current` points at, when it is usable and of this bundle's build, otherwise the bundle's own.
//  Compiled into `Contents/Helpers/picky-host` together with main.swift (scripts/package-signed-app.sh), and into the app so
//  PickyTests check the rule. Darwin only: the helper links no Foundation.
//

import Darwin

struct PickyHostRuntimeChoice: Equatable {
    /// Written last into a finished copy (`PickyHostRuntimeInstaller.completeMarkerName`); it names the copy's build.
    static let completeMarkerName = ".picky-runtime-complete"

    enum Source: Equatable {
        /// The copy outside the bundle, by its real folder.
        case copy
        case bundle
    }

    var node: String
    var entryPoint: String
    var workingDirectory: String
    var source: Source

    /// What the files say, read through `effects` so a test can stand in for the disk and for Node.
    struct Effects {
        var readFile: (String) -> String?
        var isExecutableFile: (String) -> Bool
        var isReadable: (String) -> Bool
        /// Resolves symbolic links: `current` is a link, and a Host must keep running the copy it started from after `current` moves.
        var realPath: (String) -> String?
        /// `node --version` exits 0.
        var nodeStarts: (String) -> Bool
    }

    /// `resources` is the bundle's `Contents/Resources`; `bundleNode` the Node the bundle runs (`PICKY_NODE_PATH` or its own).
    /// `nil` when there is neither a usable copy nor a bundle Node.
    static func choose(resources: String, bundleNode: String?, supportDir: String, effects: Effects) -> PickyHostRuntimeChoice? {
        let bundleAgentd = "\(resources)/agentd"
        if let bundleBuild = buildId(inJSON: effects.readFile("\(bundleAgentd)/dist/build-info.json")),
           let copy = effects.realPath("\(supportDir)/Runtime/current"),
           buildId(inJSON: effects.readFile("\(copy)/\(completeMarkerName)")) == bundleBuild {
            let node = "\(copy)/agentd-runtime/bin/node"
            let entry = "\(copy)/agentd/dist/host/index.js"
            if effects.isExecutableFile(node), effects.isReadable(entry), effects.nodeStarts(node) {
                return PickyHostRuntimeChoice(node: node, entryPoint: entry, workingDirectory: "\(copy)/agentd", source: .copy)
            }
        }
        guard let bundleNode else { return nil }
        return PickyHostRuntimeChoice(node: bundleNode, entryPoint: "\(bundleAgentd)/dist/host/index.js", workingDirectory: bundleAgentd, source: .bundle)
    }

    /// The `"buildId"` string of a small JSON object (`build-info.json`, the copy's marker), without a JSON parser.
    static func buildId(inJSON text: String?) -> String? {
        guard let text, let key = text.firstRange(of: "\"buildId\"") else { return nil }
        var rest = text[key.upperBound...].drop { $0 == " " || $0 == "\t" || $0 == "\n" }
        guard rest.first == ":" else { return nil }
        rest = rest.dropFirst().drop { $0 == " " || $0 == "\t" || $0 == "\n" }
        guard rest.first == "\"" else { return nil }
        let value = rest.dropFirst().prefix { $0 != "\"" }
        return value.isEmpty ? nil : String(value)
    }
}
