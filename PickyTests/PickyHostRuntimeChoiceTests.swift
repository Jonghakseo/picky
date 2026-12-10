//
//  PickyHostRuntimeChoiceTests.swift
//  PickyTests
//
//  What the LaunchAgent's `picky-host` runs (docs/host-version-handover.md): the runtime copy `Runtime/current` names, when it is
//  finished, of this bundle's build, and its Node starts; otherwise the bundle. Checked over a fake disk.
//

import Testing
@testable import Picky

struct PickyHostRuntimeChoiceTests {
    private let resources = "/Applications/Picky.app/Contents/Resources"
    private let support = "/Users/u/Library/Application Support/Picky"
    private let copy = "/Users/u/Library/Application Support/Picky/Runtime/0.21.0+b"

    private func effects(
        files: [String: String],
        current: String?,
        executables: Set<String>,
        nodeStarts: Bool = true
    ) -> PickyHostRuntimeChoice.Effects {
        PickyHostRuntimeChoice.Effects(
            readFile: { files[$0] },
            isExecutableFile: { executables.contains($0) },
            isReadable: { files[$0] != nil },
            realPath: { $0 == "\(support)/Runtime/current" ? current : $0 },
            nodeStarts: { _ in nodeStarts }
        )
    }

    private var bundleNode: String { "\(resources)/agentd-runtime/bin/node" }

    private func files(marker: String?) -> [String: String] {
        var files = [
            "\(resources)/agentd/dist/build-info.json": #"{"buildId":"0.21.0+b","appVersion":"0.21.0"}"#,
            "\(copy)/agentd/dist/host/index.js": "",
        ]
        if let marker { files["\(copy)/.picky-runtime-complete"] = marker }
        return files
    }

    @Test func runsTheCopyOfThisBuildByItsRealFolder() {
        let choice = PickyHostRuntimeChoice.choose(
            resources: resources, bundleNode: bundleNode, supportDir: support,
            effects: effects(files: files(marker: #"{"copiedAt":"x", "buildId" : "0.21.0+b"}"#), current: copy, executables: ["\(copy)/agentd-runtime/bin/node"])
        )
        #expect(choice == PickyHostRuntimeChoice(
            node: "\(copy)/agentd-runtime/bin/node", entryPoint: "\(copy)/agentd/dist/host/index.js",
            workingDirectory: "\(copy)/agentd", source: .copy
        ))
    }

    @Test func runsTheBundleWhenTheCopyIsMissingUnfinishedOfAnotherBuildOrItsNodeWillNotStart() {
        let node = "\(copy)/agentd-runtime/bin/node"
        let cases: [PickyHostRuntimeChoice.Effects] = [
            effects(files: files(marker: #"{"buildId":"0.21.0+b"}"#), current: nil, executables: [node]),
            effects(files: files(marker: nil), current: copy, executables: [node]),
            effects(files: files(marker: #"{"buildId":"0.20.0+a"}"#), current: copy, executables: [node]),
            effects(files: files(marker: #"{"buildId":"0.21.0+b"}"#), current: copy, executables: []),
            effects(files: files(marker: #"{"buildId":"0.21.0+b"}"#), current: copy, executables: [node], nodeStarts: false),
        ]
        for effects in cases {
            let choice = PickyHostRuntimeChoice.choose(resources: resources, bundleNode: bundleNode, supportDir: support, effects: effects)
            #expect(choice?.source == .bundle)
            #expect(choice?.entryPoint == "\(resources)/agentd/dist/host/index.js")
        }
        #expect(PickyHostRuntimeChoice.choose(
            resources: resources, bundleNode: nil, supportDir: support, effects: effects(files: [:], current: nil, executables: [])
        ) == nil)
    }
}
