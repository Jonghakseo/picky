//
//  PickyHostRuntimeInstallerTests.swift
//  PickyTests
//
//  The runtime copy a background Host runs from, in a temporary support folder with a fake bundle: installed once per
//  build, switched in one step, removed once nothing runs from it, and an interrupted copy never used.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHostRuntimeInstallerTests {
    private let root: URL
    private let resources: URL
    private let support: URL

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-runtime-\(UUID().uuidString)", isDirectory: true)
        resources = root.appendingPathComponent("Picky.app/Contents/Resources", isDirectory: true)
        support = root.appendingPathComponent("support", isDirectory: true)
        try makeBundle(buildId: "0.21.0+aaa")
    }

    private func makeBundle(buildId: String?) throws {
        let fm = FileManager.default
        try? fm.removeItem(at: resources)
        let node = resources.appendingPathComponent("agentd-runtime/bin/node")
        try fm.createDirectory(at: node.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("#!/bin/sh\n".utf8).write(to: node)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: node.path)
        let dist = resources.appendingPathComponent("agentd/dist/host", isDirectory: true)
        try fm.createDirectory(at: dist, withIntermediateDirectories: true)
        try Data().write(to: dist.appendingPathComponent("index.js"))
        if let buildId {
            try Data(#"{"buildId":"\#(buildId)"}"#.utf8).write(to: resources.appendingPathComponent("agentd/dist/build-info.json"))
        }
        // pnpm's node_modules is made of relative symlinks; they must stay links.
        let pkg = resources.appendingPathComponent("agentd/node_modules/.pnpm/a@1/node_modules/a", isDirectory: true)
        try fm.createDirectory(at: pkg, withIntermediateDirectories: true)
        try fm.createSymbolicLink(atPath: resources.appendingPathComponent("agentd/node_modules/a").path, withDestinationPath: ".pnpm/a@1/node_modules/a")
    }

    private func installer(running: [String] = []) -> PickyHostRuntimeInstaller {
        var installer = PickyHostRuntimeInstaller(appSupportRoot: support)
        installer.runningExecutables = { running }
        return installer
    }

    @Test func copiesTheBundleOncePerBuildAndPointsCurrentAtIt() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let first = installer().prepare(bundleResourceURL: resources)
        let copy = support.appendingPathComponent("Runtime/0.21.0+aaa", isDirectory: true)
        #expect(first == .ready(buildId: "0.21.0+aaa", copy: copy, installed: true))
        #expect(installer().currentBuildId() == "0.21.0+aaa")
        #expect(installer().isUsableCopy(copy))
        #expect(FileManager.default.isExecutableFile(atPath: copy.appendingPathComponent("agentd-runtime/bin/node").path))
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: copy.appendingPathComponent("agentd/node_modules/a").path) == ".pnpm/a@1/node_modules/a")

        #expect(installer().prepare(bundleResourceURL: resources) == .ready(buildId: "0.21.0+aaa", copy: copy, installed: false))
        // Nothing but the copy and `current` is left behind (no staging folder, no spare link).
        #expect(Set(try FileManager.default.contentsOfDirectory(atPath: support.appendingPathComponent("Runtime").path)) == ["0.21.0+aaa", "current"])
    }

    @Test func anUpdateSwitchesCurrentAndKeepsTheOldCopyWhileAProcessRunsFromIt() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        _ = installer().prepare(bundleResourceURL: resources)
        let old = support.appendingPathComponent("Runtime/0.21.0+aaa", isDirectory: true)
        try makeBundle(buildId: "0.22.0+bbb")

        // The old Host still runs from its copy.
        let oldNode = old.appendingPathComponent("agentd-runtime/bin/node").path
        _ = installer(running: ["/usr/bin/true", oldNode]).prepare(bundleResourceURL: resources)
        #expect(installer().currentBuildId() == "0.22.0+bbb")
        #expect(FileManager.default.fileExists(atPath: old.path))

        // It exited: the next clean-up removes the copy.
        #expect(installer(running: ["/usr/bin/true"]).removeUnusedCopies() == ["0.21.0+aaa"])
        #expect(!FileManager.default.fileExists(atPath: old.path))
        #expect(installer().isUsableCopy(support.appendingPathComponent("Runtime/0.22.0+bbb")))
    }

    /// The Cron LaunchAgent and Pickle shells run `<app support>/bin/picky-pi` and `picky`, which name the Node of the daemon
    /// that wrote them. A copy they still name stays until the new primary rewrote them.
    @Test func aCopyTheWrappersStillNameIsKept() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        _ = installer().prepare(bundleResourceURL: resources)
        let old = support.appendingPathComponent("Runtime/0.21.0+aaa", isDirectory: true)
        try makeBundle(buildId: "0.22.0+bbb")
        let bin = support.appendingPathComponent("bin", isDirectory: true)
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        let wrapper = bin.appendingPathComponent("picky-pi")
        try Data("#!/bin/sh\nexec '\(old.path)/agentd-runtime/bin/node' cli.js \"$@\"\n".utf8).write(to: wrapper)

        _ = installer().prepare(bundleResourceURL: resources)
        #expect(FileManager.default.fileExists(atPath: old.path))

        let new = support.appendingPathComponent("Runtime/0.22.0+bbb", isDirectory: true)
        try Data("#!/bin/sh\nexec '\(new.path)/agentd-runtime/bin/node' cli.js \"$@\"\n".utf8).write(to: wrapper)
        #expect(installer().removeUnusedCopies() == ["0.21.0+aaa"])
    }

    /// A copy of this build that fails must not leave `current` on the previous build: the entry would start that build again.
    @Test func aFailedCopyLeavesNoCurrentSoTheBundleRuns() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        _ = installer().prepare(bundleResourceURL: resources)
        try makeBundle(buildId: "0.22.0+bbb")
        // The bundle loses a part it must copy.
        try FileManager.default.removeItem(at: resources.appendingPathComponent("agentd-runtime"))
        guard case .skipped = installer().prepare(bundleResourceURL: resources) else {
            Issue.record("a copy without its Node should fail")
            return
        }
        #expect(installer().currentBuildId() == nil)
    }

    @Test func anInterruptedCopyIsNeverUsedAndIsReplaced() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let copy = support.appendingPathComponent("Runtime/0.21.0+aaa", isDirectory: true)
        // A crash before the marker: the files are there, the marker is not.
        try FileManager.default.createDirectory(at: copy.appendingPathComponent("agentd/dist/host"), withIntermediateDirectories: true)
        let staging = support.appendingPathComponent("Runtime/.staging-left-behind", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        #expect(!installer().isUsableCopy(copy))

        #expect(installer().prepare(bundleResourceURL: resources) == .ready(buildId: "0.21.0+aaa", copy: copy, installed: true))
        #expect(installer().isUsableCopy(copy))
        #expect(!FileManager.default.fileExists(atPath: staging.path))
    }

    @Test func aBundleWithoutABuildIdCopiesNothing() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        try makeBundle(buildId: nil)
        #expect(installer().prepare(bundleResourceURL: resources) == .skipped("the bundle has no build id"))
        #expect(!FileManager.default.fileExists(atPath: support.appendingPathComponent("Runtime").path))
        #expect(!PickyHostRuntimeInstaller.isUsableFolderName("../escape"))
        #expect(!PickyHostRuntimeInstaller.isUsableFolderName("current"))
    }
}
