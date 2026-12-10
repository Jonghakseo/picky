//
//  PickyHostRuntimeInstaller.swift
//  Picky
//
//  The runtime copy a background Host runs from (docs/host-background-mode.md, "U4: version handover"). The app copies its
//  Node and agentd out of the bundle to `<app support>/Runtime/<build id>/`, points `Runtime/current` at it, and removes the
//  copies no process runs from any more. The bundle's `agentd/host-entry/picky-host` starts the Host from `current`, so a Host
//  keeps running while Sparkle replaces the app bundle, and falls back to the bundle when the copy is missing or broken.
//
//  On APFS the copy is a clone: about 335 MB and 25,000 files in the 2026-12 build, made in about 4 s, taking almost no space
//  until one side changes.
//

import Darwin
import Foundation

nonisolated struct PickyHostRuntimeInstaller {
    /// Written last, into a finished copy. A folder without it is an interrupted copy and is never run.
    static let completeMarkerName = ".picky-runtime-complete"
    static let currentLinkName = "current"
    /// What the bundle holds that the Host needs: agentd with its dependencies, and Node with npm.
    static let copiedResourceNames = ["agentd", "agentd-runtime"]
    private static let stagingPrefix = ".staging-"
    private static let trashPrefix = ".trash-"

    enum Outcome: Equatable {
        /// `current` points at the copy of this build; `installed` is false when it was already there.
        case ready(buildId: String, copy: URL, installed: Bool)
        /// Nothing was copied; the Host starts from the bundle.
        case skipped(String)
    }

    let appSupportRoot: URL
    var fileManager: FileManager = .default
    /// The executable of every running process. Tests pass a fixed list.
    var runningExecutables: () -> [String] = PickyHostRuntimeInstaller.allRunningExecutables

    var runtimeRoot: URL { appSupportRoot.appendingPathComponent("Runtime", isDirectory: true) }
    var currentLink: URL { runtimeRoot.appendingPathComponent(Self.currentLinkName) }

    /// The build the bundle's agentd was built as: `agentd/dist/build-info.json`, the value the Host reports in `hostStatus`.
    static func bundleBuildId(bundleResourceURL: URL, fileManager: FileManager = .default) -> String? {
        let url = bundleResourceURL.appendingPathComponent("agentd/dist/build-info.json")
        guard let data = fileManager.contents(atPath: url.path),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let buildId = object["buildId"] as? String
        else { return nil }
        return isUsableFolderName(buildId) ? buildId : nil
    }

    /// A build id becomes a folder name: no separators, no dot files, nothing a shell would mangle.
    static func isUsableFolderName(_ buildId: String) -> Bool {
        guard !buildId.isEmpty, buildId.count <= 200, !buildId.hasPrefix("."), buildId != currentLinkName else { return false }
        return buildId.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) || "._+-".unicodeScalars.contains($0) }
    }

    /// Whether a copy can run: finished, with its Node and the Host entry in place. The entry script also starts Node once.
    func isUsableCopy(_ copy: URL) -> Bool {
        let node = copy.appendingPathComponent("agentd-runtime/bin/node").path
        var isDirectory: ObjCBool = false
        return fileManager.fileExists(atPath: copy.appendingPathComponent(Self.completeMarkerName).path)
            && fileManager.fileExists(atPath: node, isDirectory: &isDirectory) && !isDirectory.boolValue
            && fileManager.isExecutableFile(atPath: node)
            && fileManager.fileExists(atPath: copy.appendingPathComponent("agentd/dist/host/index.js").path)
    }

    /// The whole step the app takes at launch in background mode: copy this build if it is not there, point `current` at it,
    /// and remove copies nothing runs from. When this build cannot be copied, `current` is removed so the entry script starts
    /// this bundle, not the previous build's copy (a Host already running from that copy keeps running: it runs from the copy's
    /// own folder). The app retires a Host of another build only after this returned `.ready` for its own build.
    func prepare(bundleResourceURL: URL) -> Outcome {
        guard let buildId = Self.bundleBuildId(bundleResourceURL: bundleResourceURL, fileManager: fileManager) else {
            try? fileManager.removeItem(at: currentLink)
            return .skipped("the bundle has no build id")
        }
        do {
            let (copy, installed) = try install(buildId: buildId, from: bundleResourceURL)
            try switchCurrent(to: buildId)
            removeUnusedCopies()
            return .ready(buildId: buildId, copy: copy, installed: installed)
        } catch {
            if currentBuildId() != buildId { try? fileManager.removeItem(at: currentLink) }
            return .skipped("the runtime copy failed: \(error.localizedDescription)")
        }
    }

    /// Copies the bundle's runtime for this build, unless a finished copy is there. The copy is made under a staging name and
    /// renamed into place once its marker is written, so no reader ever sees half a copy under the build's name.
    @discardableResult
    func install(buildId: String, from bundleResourceURL: URL) throws -> (copy: URL, installed: Bool) {
        guard Self.isUsableFolderName(buildId) else { throw CocoaError(.fileWriteInvalidFileName) }
        let destination = runtimeRoot.appendingPathComponent(buildId, isDirectory: true)
        if isUsableCopy(destination) { return (destination, false) }
        try fileManager.createDirectory(at: runtimeRoot, withIntermediateDirectories: true)
        let staging = runtimeRoot.appendingPathComponent(Self.stagingPrefix + UUID().uuidString, isDirectory: true)
        try fileManager.createDirectory(at: staging, withIntermediateDirectories: false)
        do {
            for name in Self.copiedResourceNames {
                // `copyItem` clones on APFS and keeps symlinks (pnpm's node_modules) as they are.
                try fileManager.copyItem(at: bundleResourceURL.appendingPathComponent(name), to: staging.appendingPathComponent(name))
            }
            let marker = try JSONSerialization.data(withJSONObject: ["buildId": buildId, "copiedAt": ISO8601DateFormatter().string(from: Date())])
            try marker.write(to: staging.appendingPathComponent(Self.completeMarkerName))
            // An unfinished copy under the build's name (a crash before the marker, in an older layout) goes first.
            if fileManager.fileExists(atPath: destination.path) { try fileManager.removeItem(at: destination) }
            try fileManager.moveItem(at: staging, to: destination)
        } catch {
            try? fileManager.removeItem(at: staging)
            throw error
        }
        return (destination, true)
    }

    /// Points `current` at the build's copy in one step: a new link is made beside it and renamed over it.
    func switchCurrent(to buildId: String) throws {
        let link = runtimeRoot.appendingPathComponent(".current-\(UUID().uuidString)")
        try fileManager.createSymbolicLink(atPath: link.path, withDestinationPath: buildId)
        guard Darwin.rename(link.path, currentLink.path) == 0 else {
            let code = errno
            try? fileManager.removeItem(at: link)
            throw POSIXError(POSIXErrorCode(rawValue: code) ?? .EIO)
        }
    }

    /// The build `current` points at, if any.
    func currentBuildId() -> String? {
        try? fileManager.destinationOfSymbolicLink(atPath: currentLink.path)
    }

    /// Removes every copy that `current` does not point at, that no running process was started from (the Host, its daemons,
    /// a Task worker, a Cron job's run, a `picky` call: all run the copy's Node), and that no wrapper in `<app support>/bin`
    /// (`picky`, `picky-pi`, which the Cron LaunchAgent runs) still names: a daemon rewrites those when it starts, so a copy is
    /// left until the new build's primary has. Unfinished staging folders go too. Run it only through
    /// `PickyHostRuntimeMaintenance`, which never lets it overlap a copy. Returns the names it removed.
    @discardableResult
    func removeUnusedCopies() -> [String] {
        guard let names = try? fileManager.contentsOfDirectory(atPath: runtimeRoot.path) else { return [] }
        let current = currentBuildId()
        let executables = runningExecutables().map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
        let wrappers = wrapperTexts()
        var removed: [String] = []
        for name in names where name != Self.currentLinkName && name != current {
            let folder = runtimeRoot.appendingPathComponent(name, isDirectory: true)
            let isLeftover = name.hasPrefix(Self.stagingPrefix) || name.hasPrefix(".current-") || name.hasPrefix(Self.trashPrefix)
            if !isLeftover {
                let prefix = folder.resolvingSymlinksInPath().path + "/"
                if executables.contains(where: { $0.hasPrefix(prefix) }) || wrappers.contains(where: { $0.contains(folder.path + "/") || $0.contains(prefix) }) {
                    continue
                }
            }
            // Renamed first, so the build's name (and its marker) is gone at once even if the removal stops halfway.
            let trash = runtimeRoot.appendingPathComponent(isLeftover ? name : Self.trashPrefix + UUID().uuidString, isDirectory: true)
            if !isLeftover, (try? fileManager.moveItem(at: folder, to: trash)) == nil { continue }
            try? fileManager.removeItem(at: trash)
            removed.append(name)
        }
        return removed
    }

    /// The text of every small file in `<app support>/bin`: the wrappers daemons write with their Node's path.
    private func wrapperTexts() -> [String] {
        let bin = appSupportRoot.appendingPathComponent("bin", isDirectory: true)
        guard let names = try? fileManager.contentsOfDirectory(atPath: bin.path) else { return [] }
        return names.compactMap { name in
            let url = bin.appendingPathComponent(name)
            guard let size = (try? fileManager.attributesOfItem(atPath: url.path))?[.size] as? Int, size < 64 * 1024 else { return nil }
            return (try? Data(contentsOf: url)).map { String(decoding: $0, as: UTF8.self) }
        }
    }

    /// Every running process's executable path that this user can read.
    static func allRunningExecutables() -> [String] {
        let count = proc_listallpids(nil, 0)
        guard count > 0 else { return [] }
        var pids = [pid_t](repeating: 0, count: Int(count) * 2)
        let filled = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size))
        guard filled > 0 else { return [] }
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        return pids.prefix(Int(filled)).compactMap { pid in
            guard pid > 0 else { return nil }
            let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
            return length > 0 ? String(cString: buffer) : nil
        }
    }
}

/// Runs the copy and the clean-up one at a time, off the main actor: a clean-up that overlapped a copy could remove its staging
/// folder or the copy it just renamed into place.
nonisolated final class PickyHostRuntimeMaintenance: @unchecked Sendable {
    static let shared = PickyHostRuntimeMaintenance()
    private let queue = DispatchQueue(label: "com.jonghakseo.picky.host-runtime", qos: .utility)

    func prepare(appSupportRoot: URL, bundleResourceURL: URL) async -> PickyHostRuntimeInstaller.Outcome {
        await withCheckedContinuation { continuation in
            queue.async {
                continuation.resume(returning: PickyHostRuntimeInstaller(appSupportRoot: appSupportRoot).prepare(bundleResourceURL: bundleResourceURL))
            }
        }
    }

    @discardableResult
    func removeUnusedCopies(appSupportRoot: URL) async -> [String] {
        await withCheckedContinuation { continuation in
            queue.async { continuation.resume(returning: PickyHostRuntimeInstaller(appSupportRoot: appSupportRoot).removeUnusedCopies()) }
        }
    }
}
