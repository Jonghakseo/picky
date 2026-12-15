//
//  PickySkillInstaller.swift
//  Picky
//
//  Bridges the skills Picky bundles in `Contents/Resources/pi-skills/` into
//  the user's global Pi skills directory (`PI_CODING_AGENT_DIR/skills`, auto-discovered
//  with a legacy `~/.pi/agent/skills` fallback). Like bundled
//  extensions, installs are opt-in and protected by a small metadata file so
//  Picky only updates/removes copies it owns.
//

import CryptoKit
import Darwin
import Foundation

/// Optional file skills installed independently from the app bundle.
enum PickyFileSkill: String, CaseIterable {
    case pdf = "picky-pdf"
    case spreadsheets = "picky-spreadsheets"
    case presentations = "picky-presentations"
    case documents = "picky-documents"
    case templateCreator = "picky-template-creator"
    case visualize = "picky-visualize"
}

enum PickySkillInstaller {
    /// The bundled skills Picky can install into the user's Pi skill catalog.
    static let bundledSkills: [String] = ["picky-cli", "picky-device", "picky-chrome", "picky-ui-customise"]
        + PickyFileSkill.allCases.map(\.rawValue)

    /// The skills that come with subagents. They are installed without being asked and are not catalog cards: the
    /// subagent feature owns them, and `status`, `install`, and `uninstall` work on any bundled skill by name.
    static let subagentSkills: [String] = ["self-healing", "stress-interview", "dynamic-workflow"]

    /// Filename written inside an installed skill directory to mark it as a
    /// Picky-managed copy and record which bundle version produced it.
    nonisolated fileprivate static let metadataFilename = ".picky-skill-install.json"

    /// Sentinel string in the metadata's `managedBy` field. Used to refuse
    /// uninstalling user-owned skill directories that happen to share the name.
    fileprivate static let managedByMarker = "picky"

    enum Status: Equatable {
        case bundleMissing
        case notInstalled
        case installed
        case outdated
        case legacySymlink
        case developerOverride(target: String)
        case conflict(reason: String)
    }

    enum InstallError: LocalizedError {
        case bundleMissing(name: String)
        case conflict(name: String, reason: String)
        case ioFailure(name: String, underlying: Error)

        var errorDescription: String? {
            switch self {
            case .bundleMissing(let name):
                return "Bundled pi-skill '\(name)' is not present in this Picky build."
            case .conflict(let name, let reason):
                return "Cannot install '\(name)': \(reason)"
            case .ioFailure(let name, let underlying):
                return "Failed to install '\(name)': \(underlying.localizedDescription)"
            }
        }
    }

    enum UninstallError: LocalizedError {
        case notInstalled(name: String)
        case notManaged(name: String, reason: String)
        case ioFailure(name: String, underlying: Error)

        var errorDescription: String? {
            switch self {
            case .notInstalled(let name):
                return "'\(name)' is not currently installed."
            case .notManaged(let name, let reason):
                return "Refusing to remove '\(name)': \(reason)"
            case .ioFailure(let name, let underlying):
                return "Failed to remove '\(name)': \(underlying.localizedDescription)"
            }
        }
    }

    struct Revision: Equatable, Sendable {
        let installed: URL
        let bundled: URL
        let fingerprint: String
    }

    static func modifiedRevision(named name: String, bundleResourceURL: URL?, homeURL: URL) -> Revision? {
        guard let source = bundledSource(named: name, bundleResourceURL: bundleResourceURL, fileManager: .default) else { return nil }
        let target = targetURL(for: name, homeURL: homeURL)
        guard let original = readMetadataFingerprint(at: target.appendingPathComponent(metadataFilename)),
              let current = fingerprint(of: target, fileManager: .default), original != current else { return nil }
        return Revision(installed: target, bundled: source, fingerprint: current)
    }

    // MARK: - Public API

    static func status(
        named name: String,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        homeURL: URL = FileManager.default.homeDirectoryForCurrentUser,
        fileManager: FileManager = .default
    ) -> Status {
        guard let source = bundledSource(named: name, bundleResourceURL: bundleResourceURL, fileManager: fileManager) else {
            return .bundleMissing
        }
        let target = targetURL(for: name, homeURL: homeURL)
        let bundleFingerprint = fingerprint(of: source, fileManager: fileManager)
        return classify(
            target: target,
            source: source,
            bundleFingerprint: bundleFingerprint,
            fileManager: fileManager
        )
    }

    @discardableResult
    static func install(
        named name: String,
        replacing revision: Revision? = nil,
        updateOnly: Bool = false,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        homeURL: URL = FileManager.default.homeDirectoryForCurrentUser,
        fileManager: FileManager = .default,
        appBuildLabel: String = AppBundleConfiguration.buildLabel ?? "",
        log: (String) -> Void = { print($0) }
    ) -> Result<Void, InstallError> {
        guard let source = bundledSource(named: name, bundleResourceURL: bundleResourceURL, fileManager: fileManager) else {
            log("🧩 Picky: Bundled pi-skill '\(name)' not found in Resources; cannot install (dev build).")
            return .failure(.bundleMissing(name: name))
        }
        let target = targetURL(for: name, homeURL: homeURL)
        guard let bundleFingerprint = fingerprint(of: source, fileManager: fileManager) else {
            return .failure(.ioFailure(name: name, underlying: NSError(
                domain: "PickySkillInstaller",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: "Failed to read bundled skill at \(source.path)"]
            )))
        }
        do {
            try fileManager.createDirectory(
                at: target.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
        } catch {
            log("⚠️ Picky: Failed to ensure \(target.deletingLastPathComponent().path): \(error.localizedDescription)")
            return .failure(.ioFailure(name: name, underlying: error))
        }

        let currentStatus = classify(
            target: target,
            source: source,
            bundleFingerprint: bundleFingerprint,
            fileManager: fileManager
        )
        if (updateOnly || revision != nil) && currentStatus != .outdated {
            return .failure(.conflict(name: name, reason: L10n.t("hub.skills.changed")))
        }
        switch currentStatus {
        case .installed:
            return .success(())
        case .notInstalled, .outdated, .legacySymlink:
            return atomicInstall(
                previous: currentStatus, revision: revision,
                source: source,
                target: target,
                bundleFingerprint: bundleFingerprint,
                appBuildLabel: appBuildLabel,
                fileManager: fileManager,
                name: name,
                log: log
            )
        case .developerOverride(let dest):
            let reason = "Symlink already points to \(dest); leaving developer override in place."
            log("⚠️ Picky: \(reason)")
            return .failure(.conflict(name: name, reason: reason))
        case .conflict(let reason):
            log("⚠️ Picky: \(reason); leaving as-is.")
            return .failure(.conflict(name: name, reason: reason))
        case .bundleMissing:
            return .failure(.bundleMissing(name: name))
        }
    }

    /// Brings the named skills up to date with this build: a missing one is installed and an outdated Picky copy is
    /// replaced. A folder the user owns, a developer symlink, and a skill this build does not bundle are left alone.
    /// Returns the names that were installed or updated; failures are logged, not thrown.
    @discardableResult
    static func ensureInstalled(
        names: [String] = subagentSkills,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        homeURL: URL = FileManager.default.homeDirectoryForCurrentUser,
        fileManager: FileManager = .default,
        appBuildLabel: String = AppBundleConfiguration.buildLabel ?? "",
        log: (String) -> Void = { print($0) }
    ) -> [String] {
        var changed: [String] = []
        for name in names {
            switch status(named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL, fileManager: fileManager) {
            case .notInstalled, .outdated:
                let result = install(
                    named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL, fileManager: fileManager,
                    appBuildLabel: appBuildLabel, log: log
                )
                if case .success = result { changed.append(name) }
            case .installed, .legacySymlink, .developerOverride, .conflict, .bundleMissing:
                continue
            }
        }
        return changed
    }

    @discardableResult
    static func uninstall(
        named name: String,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        homeURL: URL = FileManager.default.homeDirectoryForCurrentUser,
        fileManager: FileManager = .default,
        log: (String) -> Void = { print($0) }
    ) -> Result<Void, UninstallError> {
        let target = targetURL(for: name, homeURL: homeURL)
        let source = bundledSource(named: name, bundleResourceURL: bundleResourceURL, fileManager: fileManager)
        let bundleFingerprint = source.flatMap { fingerprint(of: $0, fileManager: fileManager) }

        let currentStatus = classify(
            target: target,
            source: source,
            bundleFingerprint: bundleFingerprint,
            fileManager: fileManager
        )
        switch currentStatus {
        case .installed, .outdated, .legacySymlink:
            do {
                try fileManager.removeItem(at: target)
                log("🧩 Picky: Removed pi-skill '\(name)' at \(target.path)")
                return .success(())
            } catch {
                log("⚠️ Picky: Failed to remove pi-skill '\(name)': \(error.localizedDescription)")
                return .failure(.ioFailure(name: name, underlying: error))
            }
        case .notInstalled, .bundleMissing:
            return .failure(.notInstalled(name: name))
        case .developerOverride(let dest):
            return .failure(.notManaged(name: name, reason: "Symlink points to \(dest); not a Picky-managed install."))
        case .conflict(let reason):
            return .failure(.notManaged(name: name, reason: reason))
        }
    }

    // MARK: - Classification

    fileprivate static func classify(
        target: URL,
        source: URL?,
        bundleFingerprint: String?,
        fileManager: FileManager
    ) -> Status {
        if let raw = try? fileManager.destinationOfSymbolicLink(atPath: target.path) {
            let resolved = resolveSymlinkDestination(raw, relativeTo: target)
            if let source, resolved == (source.path as NSString).standardizingPath {
                return .legacySymlink
            }
            if fileManager.fileExists(atPath: resolved) {
                return .developerOverride(target: raw)
            }
            return .conflict(reason: "Dangling symlink to \(raw).")
        }

        guard let attributes = try? fileManager.attributesOfItem(atPath: target.path),
              let type = attributes[.type] as? FileAttributeType else {
            return .notInstalled
        }
        switch type {
        case .typeDirectory:
            let metadataURL = target.appendingPathComponent(metadataFilename)
            guard let installedFingerprint = readMetadataFingerprint(at: metadataURL) else {
                return .conflict(reason: "Custom directory at \(target.path).")
            }
            if let bundleFingerprint, installedFingerprint == bundleFingerprint {
                return .installed
            }
            return .outdated
        default:
            return .conflict(reason: "Non-directory file at \(target.path).")
        }
    }

    // MARK: - Atomic install

    private static func atomicInstall(
        previous: Status, revision: Revision?,
        source: URL,
        target: URL,
        bundleFingerprint: String,
        appBuildLabel: String,
        fileManager: FileManager,
        name: String,
        log: (String) -> Void
    ) -> Result<Void, InstallError> {
        let parent = target.deletingLastPathComponent()
        let stagingName = ".\(target.lastPathComponent).installing-\(UUID().uuidString)"
        let staging = parent.appendingPathComponent(stagingName, isDirectory: true)

        defer { try? fileManager.removeItem(at: staging) }
        do {
            try fileManager.copyItem(at: source, to: staging)
        } catch {
            log("⚠️ Picky: Failed to stage pi-skill '\(name)': \(error.localizedDescription)")
            return .failure(.ioFailure(name: name, underlying: error))
        }

        let metadata: [String: Any] = [
            "managedBy": managedByMarker,
            "fingerprint": bundleFingerprint,
            "installedAt": Self.iso8601Formatter.string(from: Date()),
            "appBuildLabel": appBuildLabel
        ]
        do {
            let data = try JSONSerialization.data(
                withJSONObject: metadata,
                options: [.sortedKeys, .prettyPrinted]
            )
            try data.write(to: staging.appendingPathComponent(metadataFilename))
        } catch {
            log("⚠️ Picky: Failed to write install metadata for '\(name)': \(error.localizedDescription)")
            return .failure(.ioFailure(name: name, underlying: error))
        }

        // Swap in one filesystem operation. A failed replacement must leave the old copy intact.
        guard classify(target: target, source: source, bundleFingerprint: bundleFingerprint, fileManager: fileManager) == previous else {
            return .failure(.conflict(name: name, reason: L10n.t("hub.skills.changed")))
        }
        if previous == .outdated {
            guard let original = readMetadataFingerprint(at: target.appendingPathComponent(metadataFilename)),
                  let current = fingerprint(of: target, fileManager: fileManager),
                  revision.map({ $0 == Revision(installed: target, bundled: source, fingerprint: current) }) ?? (current == original) else {
                return .failure(.conflict(name: name, reason: L10n.t("hub.skills.changed")))
            }
        }
        let flags = previous == .notInstalled ? RENAME_EXCL : RENAME_SWAP
        guard renamex_np(staging.path, target.path, UInt32(flags)) == 0 else {
            let error = NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            return .failure(.ioFailure(name: name, underlying: error))
        }

        log("🧩 Picky: Installed pi-skill '\(name)' at \(target.path)")
        return .success(())
    }

    // MARK: - Fingerprint

    nonisolated static func files(in root: URL, fileManager: FileManager) -> [(relPath: String, data: Data)]? {
        guard (try? fileManager.attributesOfItem(atPath: root.path)[.type] as? FileAttributeType) == .typeDirectory else { return nil }
        var failed = false
        guard let enumerator = fileManager.enumerator(
            at: root,
            includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey],
            options: [], errorHandler: { _, _ in failed = true; return false }
        ) else {
            return nil
        }
        let rootPath = (root.path as NSString).standardizingPath
        var entries: [(relPath: String, data: Data)] = []
        // Bundled skills are small. Fail closed rather than loading arbitrary user assets into memory.
        var remaining = 16 * 1024 * 1024
        while let item = enumerator.nextObject() {
            guard let url = item as? URL else { continue }
            guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]),
                  values.isSymbolicLink != true else { return nil }
            if values.isDirectory == true { continue }
            guard values.isRegularFile == true else { return nil }
            let resolved = (url.path as NSString).standardizingPath
            let relPath: String
            if resolved.hasPrefix(rootPath + "/") {
                relPath = String(resolved.dropFirst(rootPath.count + 1))
            } else {
                return nil
            }
            if relPath == metadataFilename { continue }
            guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= remaining,
                  let data = try? Data(contentsOf: url), data.count <= remaining else { return nil }
            remaining -= data.count
            entries.append((relPath, data))
        }
        guard !failed else { return nil }
        return entries.sorted { $0.relPath < $1.relPath }
    }

    nonisolated static func fingerprint(of root: URL, fileManager: FileManager) -> String? {
        guard let entries = files(in: root, fileManager: fileManager) else { return nil }
        var hasher = SHA256()
        for entry in entries {
            hasher.update(data: Data(entry.relPath.utf8))
            hasher.update(data: Data([0]))
            hasher.update(data: entry.data)
            hasher.update(data: Data([0]))
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private static func readMetadataFingerprint(at url: URL) -> String? {
        guard let data = try? Data(contentsOf: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let managed = json["managedBy"] as? String, managed == managedByMarker,
              let fp = json["fingerprint"] as? String, !fp.isEmpty else {
            return nil
        }
        return fp
    }

    // MARK: - Path helpers

    fileprivate static func bundledSource(
        named name: String,
        bundleResourceURL: URL?,
        fileManager: FileManager
    ) -> URL? {
        guard let bundleResourceURL else { return nil }
        let source = bundleResourceURL
            .appendingPathComponent("pi-skills", isDirectory: true)
            .appendingPathComponent(name, isDirectory: true)
        let skillFile = source.appendingPathComponent("SKILL.md", isDirectory: false)
        return fileManager.fileExists(atPath: skillFile.path) ? source : nil
    }

    static func targetURL(for name: String, homeURL: URL) -> URL {
        let isDefaultHome = homeURL.path == FileManager.default.homeDirectoryForCurrentUser.path
        let preferences: PickyPiInstallationPreferences = isDefaultHome
            ? PickyPiInstallation.preferences(from: PickySettingsStore().load())
            : .init()
        let environment = isDefaultHome ? ProcessInfo.processInfo.environment : [:]
        return PickyPiInstallation.resolve(preferences: preferences, homeURL: homeURL, environment: environment)
            .codingAgentDirURL
            .appendingPathComponent("skills", isDirectory: true)
            .appendingPathComponent(name, isDirectory: true)
    }

    private static func resolveSymlinkDestination(_ destination: String, relativeTo target: URL) -> String {
        if destination.hasPrefix("/") {
            return (destination as NSString).standardizingPath
        }
        let parent = target.deletingLastPathComponent().path
        let joined = (parent as NSString).appendingPathComponent(destination)
        return (joined as NSString).standardizingPath
    }

    private static let iso8601Formatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()
}
