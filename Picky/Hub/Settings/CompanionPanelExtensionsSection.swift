//
//  CompanionPanelExtensionsSection.swift
//  Picky
//
//  Opt-in install/uninstall controls for bundled Pi resources. Picky no
//  longer auto-installs anything into `~/.pi/agent` on launch; this section
//  lets the user enable each bundled extension/skill explicitly and surfaces
//  conflicts when the target path is owned by something else.
//

import Combine
import SwiftUI

enum PickyBundledPluginKind: String, Equatable {
    case `extension`
    case skill
}

enum PickyBundledPluginStatus: Equatable {
    case bundleMissing
    case notInstalled
    case installed
    case outdated
    case legacySymlink
    case developerOverride(target: String)
    case conflict(reason: String)

    init(_ status: PickyExtensionInstaller.Status) {
        switch status {
        case .bundleMissing: self = .bundleMissing
        case .notInstalled: self = .notInstalled
        case .installed: self = .installed
        case .outdated: self = .outdated
        case .legacySymlink: self = .legacySymlink
        case .developerOverride(let target): self = .developerOverride(target: target)
        case .conflict(let reason): self = .conflict(reason: reason)
        }
    }

    init(_ status: PickySkillInstaller.Status) {
        switch status {
        case .bundleMissing: self = .bundleMissing
        case .notInstalled: self = .notInstalled
        case .installed: self = .installed
        case .outdated: self = .outdated
        case .legacySymlink: self = .legacySymlink
        case .developerOverride(let target): self = .developerOverride(target: target)
        case .conflict(let reason): self = .conflict(reason: reason)
        }
    }
}

@MainActor
final class PickyExtensionsSectionViewModel: ObservableObject {
    struct Row: Identifiable, Equatable {
        let id: String
        let name: String
        let kind: PickyBundledPluginKind
        var status: PickyBundledPluginStatus
        var isBusy: Bool
    }

    @Published private(set) var rows: [Row] = []
    @Published private(set) var lastError: String?

    @Published private(set) var mutationOutcome: PickyCuratedPluginsViewModel.MutationOutcome?
    private let bundleResourceURL: URL?
    private let homeURL: URL

    init(bundleResourceURL: URL? = Bundle.main.resourceURL,
         homeURL: URL = FileManager.default.homeDirectoryForCurrentUser) {
        self.bundleResourceURL = bundleResourceURL
        self.homeURL = homeURL
        refresh()
    }

    func refresh() {
        let busyIDs = Set(rows.filter(\.isBusy).map(\.id))
        let extensionRows = PickyExtensionInstaller.bundledExtensions.map { name in
            Row(
                id: Self.rowID(kind: .extension, name: name),
                name: name,
                kind: .extension,
                status: PickyBundledPluginStatus(
                    PickyExtensionInstaller.status(named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL)
                ),
                isBusy: false
            )
        }
        let skillRows = PickySkillInstaller.bundledSkills.map { name in
            Row(
                id: Self.rowID(kind: .skill, name: name),
                name: name,
                kind: .skill,
                status: PickyBundledPluginStatus(
                    PickySkillInstaller.status(named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL)
                ),
                isBusy: false
            )
        }
        rows = (extensionRows + skillRows).map { row in
            var row = row
            row.isBusy = busyIDs.contains(row.id)
            return row
        }
    }

    /// The owning surface flags its reload controller after a successful mutation.
    var onPluginStateChanged: (() -> Void)?
    /// Called on the main actor after `ensureSubagentSkills` put skills in the user's folder, so the installed list can show them.
    var onSubagentSkillsInstalled: (() -> Void)?

    /// Subagents come with their skills: installs the ones this Mac lacks and updates Picky's outdated copies, off the main thread.
    /// A user's own folder of the same name is left alone, and a failure is logged rather than shown.
    func ensureSubagentSkills() {
        let bundleResourceURL = self.bundleResourceURL
        let homeURL = self.homeURL
        DispatchQueue.global(qos: .utility).async {
            let changed = PickySkillInstaller.ensureInstalled(bundleResourceURL: bundleResourceURL, homeURL: homeURL)
            guard !changed.isEmpty else { return }
            DispatchQueue.main.async { [weak self] in self?.onSubagentSkillsInstalled?() }
        }
    }

    @discardableResult
    func install(_ row: Row) -> Bool {
        guard let index = rows.firstIndex(where: { $0.id == row.id }), !rows[index].isBusy else { return false }
        rows[index].isBusy = true
        lastError = nil
        let bundleResourceURL = self.bundleResourceURL
        let homeURL = self.homeURL
        DispatchQueue.global(qos: .userInitiated).async {
            let result: Result<Void, Error>
            switch row.kind {
            case .extension:
                result = PickyExtensionInstaller.install(
                    named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL
                ).mapError { $0 as Error }
            case .skill:
                result = PickySkillInstaller.install(
                    named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL
                ).mapError { $0 as Error }
            }
            DispatchQueue.main.async { [weak self] in
                self?.applyMutationResult(rowID: row.id, result: result)
            }
        }
        return true
    }

    @discardableResult
    func uninstall(_ row: Row) -> Bool {
        guard let index = rows.firstIndex(where: { $0.id == row.id }), !rows[index].isBusy else { return false }
        rows[index].isBusy = true
        lastError = nil
        let bundleResourceURL = self.bundleResourceURL
        let homeURL = self.homeURL
        DispatchQueue.global(qos: .userInitiated).async {
            let result: Result<Void, Error>
            switch row.kind {
            case .extension:
                result = PickyExtensionInstaller.uninstall(
                    named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL
                ).mapError { $0 as Error }
            case .skill:
                result = PickySkillInstaller.uninstall(
                    named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL
                ).mapError { $0 as Error }
            }
            DispatchQueue.main.async { [weak self] in
                self?.applyMutationResult(rowID: row.id, result: result)
            }
        }
        return true
    }

    private func applyMutationResult(rowID: String, result: Result<Void, Error>) {
        switch result {
        case .success:
            lastError = nil
            onPluginStateChanged?()
        case .failure(let error):
            lastError = error.localizedDescription
        }
        if let index = rows.firstIndex(where: { $0.id == rowID }) {
            rows[index].isBusy = false
            rows[index].status = status(for: rows[index])
        }
        mutationOutcome = .init(
            pluginID: rows.first(where: { $0.id == rowID })?.name ?? rowID,
            result: result.mapError { .failed($0.localizedDescription) }
        )
    }

    private func status(for row: Row) -> PickyBundledPluginStatus {
        switch row.kind {
        case .extension:
            return PickyBundledPluginStatus(
                PickyExtensionInstaller.status(named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL)
            )
        case .skill:
            return PickyBundledPluginStatus(
                PickySkillInstaller.status(named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL)
            )
        }
    }

    /// Resolved when shown, so the description follows the main agent's current name.
    static func description(for name: String, kind: PickyBundledPluginKind, mainAgentName: String) -> String {
        switch (kind, name) {
        case (.extension, "picky-handoff"):
            return L10n.t("status.extensions.pickyHandoff.description")
        case (.skill, "picky-cli"):
            return L10n.t("status.extensions.pickyCLI.description")
        case (.skill, "picky-device"):
            return L10n.t("status.extensions.pickyDevice.description", mainAgentName)
        case (.skill, "picky-chrome"):
            return L10n.t("status.extensions.pickyChrome.description", mainAgentName)
        default:
            return name
        }
    }

    private static func rowID(kind: PickyBundledPluginKind, name: String) -> String {
        "\(kind.rawValue):\(name)"
    }
}
