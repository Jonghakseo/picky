//
//  PickySkillInstallerTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickySkillInstallerTests {
    @Test func statusReportsBundleMissingWithoutBundledSource() throws {
        let scratch = try SkillScratch()

        let status = PickySkillInstaller.status(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home
        )

        #expect(status == .bundleMissing)
    }

    @Test func statusReportsNotInstalledWhenTargetMissing() throws {
        let scratch = try SkillScratch()
        _ = try scratch.makeBundledSkill(named: "picky-cli")

        let status = PickySkillInstaller.status(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home
        )

        #expect(status == .notInstalled)
    }

    @Test func installCopiesSkillDirectoryAndWritesMetadata() throws {
        let scratch = try SkillScratch()
        _ = try scratch.makeBundledSkill(named: "picky-cli")

        var logs: [String] = []
        let result = PickySkillInstaller.install(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home,
            log: { logs.append($0) }
        )

        #expect(throws: Never.self) { try result.get() }
        let target = scratch.targetURL(for: "picky-cli")
        var isDir: ObjCBool = false
        #expect(FileManager.default.fileExists(atPath: target.path, isDirectory: &isDir))
        #expect(isDir.boolValue)
        #expect(FileManager.default.fileExists(atPath: target.appendingPathComponent("SKILL.md").path))

        let metadata = target.appendingPathComponent(".picky-skill-install.json")
        let data = try Data(contentsOf: metadata)
        let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        #expect(json?["managedBy"] as? String == "picky")
        #expect((json?["fingerprint"] as? String)?.isEmpty == false)
        #expect(logs.contains(where: { $0.contains("Installed pi-skill 'picky-cli'") }))

        let status = PickySkillInstaller.status(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home
        )
        #expect(status == .installed)
    }

    @Test func statusReportsOutdatedWhenBundleContentsChanged() throws {
        let scratch = try SkillScratch()
        _ = try scratch.makeBundledSkill(named: "picky-cli")
        _ = PickySkillInstaller.install(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home,
            log: { _ in }
        )

        let skillFile = scratch.bundleResources
            .appendingPathComponent("pi-skills/picky-cli/SKILL.md")
        try Data("# Updated\n".utf8).write(to: skillFile)

        let status = PickySkillInstaller.status(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home
        )
        #expect(status == .outdated)
    }

    @Test func installLeavesRealDirectoryAndReportsConflict() throws {
        let scratch = try SkillScratch()
        _ = try scratch.makeBundledSkill(named: "picky-cli")
        let target = scratch.targetURL(for: "picky-cli")
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
        let marker = target.appendingPathComponent("SKILL.md")
        try Data("# User skill\n".utf8).write(to: marker)

        let result = PickySkillInstaller.install(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home,
            log: { _ in }
        )

        #expect(throws: PickySkillInstaller.InstallError.self) { try result.get() }
        #expect(String(data: try Data(contentsOf: marker), encoding: .utf8) == "# User skill\n")
    }

    @Test func uninstallRemovesManagedDirectory() throws {
        let scratch = try SkillScratch()
        _ = try scratch.makeBundledSkill(named: "picky-cli")
        _ = PickySkillInstaller.install(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home,
            log: { _ in }
        )

        let result = PickySkillInstaller.uninstall(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home,
            log: { _ in }
        )

        #expect(throws: Never.self) { try result.get() }
        #expect(!FileManager.default.fileExists(atPath: scratch.targetURL(for: "picky-cli").path))
    }

    @Test func uninstallRefusesUnmanagedDirectory() throws {
        let scratch = try SkillScratch()
        _ = try scratch.makeBundledSkill(named: "picky-cli")
        let target = scratch.targetURL(for: "picky-cli")
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
        try Data("# User skill\n".utf8).write(to: target.appendingPathComponent("SKILL.md"))

        let result = PickySkillInstaller.uninstall(
            named: "picky-cli",
            bundleResourceURL: scratch.bundleResources,
            homeURL: scratch.home,
            log: { _ in }
        )

        #expect(throws: PickySkillInstaller.UninstallError.self) { try result.get() }
        #expect(FileManager.default.fileExists(atPath: target.appendingPathComponent("SKILL.md").path))
    }

    // MARK: - Subagent skills

    @Test func subagentSkillsAreNotCatalogCards() {
        #expect(PickySkillInstaller.subagentSkills == ["self-healing", "stress-interview", "dynamic-workflow"])
        #expect(Set(PickySkillInstaller.subagentSkills).isDisjoint(with: PickySkillInstaller.bundledSkills))
    }

    @Test func ensureInstalledInstallsMissingSkillsAndLeavesAUsersOwnFolderAlone() throws {
        let scratch = try SkillScratch()
        for name in PickySkillInstaller.subagentSkills { _ = try scratch.makeBundledSkill(named: name) }
        let own = scratch.targetURL(for: "stress-interview")
        try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
        try Data("# My own\n".utf8).write(to: own.appendingPathComponent("SKILL.md"))

        let changed = PickySkillInstaller.ensureInstalled(bundleResourceURL: scratch.bundleResources, homeURL: scratch.home, log: { _ in })

        #expect(Set(changed) == ["self-healing", "dynamic-workflow"])
        for name in changed {
            #expect(PickySkillInstaller.status(named: name, bundleResourceURL: scratch.bundleResources, homeURL: scratch.home) == .installed)
        }
        #expect(String(data: try Data(contentsOf: own.appendingPathComponent("SKILL.md")), encoding: .utf8) == "# My own\n")
        // Nothing is left to do the next time, so a second pass touches nothing.
        #expect(PickySkillInstaller.ensureInstalled(bundleResourceURL: scratch.bundleResources, homeURL: scratch.home, log: { _ in }) == [])
    }

    @Test func launchOnlyUpdatesUnmodifiedInstalledBundledSkillsOncePerBuild() throws {
        let scratch = try SkillScratch()
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: scratch.tmp) }
        func launch(_ build: String) -> [String] {
            PickySkillInstaller.updateInstalledSkills(build: build, bundleResourceURL: scratch.bundleResources,
                                                       homeURL: scratch.home, defaults: defaults)
        }
        for name in ["picky-cli", "picky-device", "picky-chrome", "external"] {
            let source = try scratch.makeBundledSkill(named: name)
            if name != "picky-chrome" {
                try PickySkillInstaller.install(named: name, bundleResourceURL: scratch.bundleResources, homeURL: scratch.home).get()
            }
            try Data("new".utf8).write(to: source.appendingPathComponent("SKILL.md"))
        }
        let custom = scratch.targetURL(for: "picky-device").appendingPathComponent("custom.txt")
        try Data("local".utf8).write(to: custom)
        let cliDir = scratch.targetURL(for: "picky-cli")
        try Data("finder".utf8).write(to: cliDir.appendingPathComponent(".DS_Store"))
        try Data([0, 5, 22, 7]).write(to: cliDir.appendingPathComponent("._SKILL.md"))
        #expect(launch("1") == ["picky-cli"])
        try PickySkillInstaller.install(named: "picky-cli", updateOnly: true, bundleResourceURL: scratch.bundleResources,
                                        homeURL: scratch.home).get()
        #expect(try Data(contentsOf: custom) == Data("local".utf8))
        #expect(!FileManager.default.fileExists(atPath: scratch.targetURL(for: "picky-chrome").path))
        #expect(try Data(contentsOf: scratch.targetURL(for: "external").appendingPathComponent("SKILL.md")) == Data("# Stub\n".utf8))
        let cli = scratch.targetURL(for: "picky-cli").appendingPathComponent("SKILL.md")
        try Data("next".utf8).write(to: scratch.bundleResources.appendingPathComponent("pi-skills/picky-cli/SKILL.md"))
        #expect(launch("1").isEmpty)
        #expect(try Data(contentsOf: cli) == Data("new".utf8))
        #expect(launch("2") == ["picky-cli"])
        #expect(try Data(contentsOf: cli) == Data("next".utf8))
    }

    @Test func unsupportedRenameFlagsFallBackAndRestoreOnFailure() throws {
        let scratch = try SkillScratch()
        let fm = FileManager.default
        defer { try? fm.removeItem(at: scratch.tmp) }
        let staged = scratch.tmp.appendingPathComponent("staged")
        let target = scratch.tmp.appendingPathComponent("target")
        func publish(_ replacing: Bool) throws {
            try PickySkillInstaller.publish(staged, to: target, replacing: replacing, fileManager: fm) { _, _, _ in
                replacing ? ENOTSUP : EINVAL
            }
        }
        try Data("original".utf8).write(to: staged)
        try publish(false)
        #expect(throws: (any Error).self) { try publish(true) }
        #expect(try Data(contentsOf: target) == Data("original".utf8))
        try Data("updated".utf8).write(to: staged)
        try publish(true)
        #expect(try Data(contentsOf: target) == Data("updated".utf8))
    }

    @Test func ensureInstalledKeepsModifiedSubagentCopyAndLogsSkip() throws {
        let scratch = try SkillScratch()
        defer { try? FileManager.default.removeItem(at: scratch.tmp) }
        let name = "self-healing"
        let source = try scratch.makeBundledSkill(named: name)
        var logs: [String] = []
        func ensure() -> [String] {
            PickySkillInstaller.ensureInstalled(bundleResourceURL: scratch.bundleResources, homeURL: scratch.home) { logs.append($0) }
        }
        #expect(ensure() == [name])
        logs.removeAll()
        let file = scratch.targetURL(for: name).appendingPathComponent("SKILL.md")
        try Data("mine".utf8).write(to: file)
        try Data("new".utf8).write(to: source.appendingPathComponent("SKILL.md"))
        #expect(ensure().isEmpty)
        #expect(logs.contains { $0.contains(name) })
        #expect(try Data(contentsOf: file) == Data("mine".utf8))
    }

    @Test func unsafeLocalEntryKeepsOriginalAndLaunchRetriesAfterRepair() throws {
        let scratch = try SkillScratch()
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: scratch.tmp) }
        let name = "picky-cli"
        let source = try scratch.makeBundledSkill(named: name)
        try PickySkillInstaller.install(named: name, bundleResourceURL: scratch.bundleResources, homeURL: scratch.home).get()
        let target = scratch.targetURL(for: name)
        let link = target.appendingPathComponent("local-link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: scratch.home)
        try Data("new".utf8).write(to: source.appendingPathComponent("SKILL.md"))
        func launch() -> [String] {
            PickySkillInstaller.updateInstalledSkills(build: "1", bundleResourceURL: scratch.bundleResources,
                                                       homeURL: scratch.home, defaults: defaults)
        }
        #expect(launch().isEmpty)
        #expect(try Data(contentsOf: target.appendingPathComponent("SKILL.md")) == Data("# Stub\n".utf8))
        try FileManager.default.removeItem(at: link)
        #expect(launch() == [name])
    }

    @Test func ensureInstalledUpdatesAnOutdatedCopyAndSkipsASkillThisBuildLacks() throws {
        let scratch = try SkillScratch()
        _ = try scratch.makeBundledSkill(named: "self-healing")
        PickySkillInstaller.ensureInstalled(bundleResourceURL: scratch.bundleResources, homeURL: scratch.home, log: { _ in })
        try Data("# New text\n".utf8).write(to: scratch.bundleResources.appendingPathComponent("pi-skills/self-healing/SKILL.md"))

        let changed = PickySkillInstaller.ensureInstalled(bundleResourceURL: scratch.bundleResources, homeURL: scratch.home, log: { _ in })

        #expect(changed == ["self-healing"])
        let installed = scratch.targetURL(for: "self-healing").appendingPathComponent("SKILL.md")
        #expect(String(data: try Data(contentsOf: installed), encoding: .utf8) == "# New text\n")
        // The two skills this bundle does not carry were never created.
        #expect(!FileManager.default.fileExists(atPath: scratch.targetURL(for: "dynamic-workflow").path))
    }
}

private struct SkillScratch {
    let tmp: URL
    let bundleResources: URL
    let home: URL

    init() throws {
        let base = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("picky-skill-installer-\(UUID().uuidString)", isDirectory: true)
        self.tmp = base
        self.bundleResources = base.appendingPathComponent("Resources", isDirectory: true)
        self.home = base.appendingPathComponent("home", isDirectory: true)
        try FileManager.default.createDirectory(at: bundleResources, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    }

    func makeBundledSkill(named name: String) throws -> URL {
        let url = bundleResources
            .appendingPathComponent("pi-skills", isDirectory: true)
            .appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        try Data("# Stub\n".utf8).write(to: url.appendingPathComponent("SKILL.md"))
        return url
    }

    func targetURL(for name: String) -> URL {
        home.appendingPathComponent(".pi/agent/skills/\(name)", isDirectory: true)
    }
}
