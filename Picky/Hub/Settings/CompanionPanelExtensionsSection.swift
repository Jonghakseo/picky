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
    /// Behavior built into Picky that the user turns on like a plugin. Nothing is copied into
    /// `~/.pi/agent`: installing it sets a setting, and removing it clears the setting.
    case feature
}

/// The features Picky lists among its bundled plugins, and the setting each one switches.
enum PickyBundledFeature {
    /// Auto delivery: Picky decides how a message sent to a working Pickle reaches it
    /// (`pickleAgent.autoRoute`, docs/pickle-input-routing.md).
    static let autoDelivery = "picky-auto-delivery"
    static let all = [autoDelivery]

    static func isEnabled(_ name: String, in settings: PickySettings) -> Bool {
        name == autoDelivery && settings.pickleAutoRouteEnabled
    }

    static func setEnabled(_ enabled: Bool, _ name: String, in settings: inout PickySettings) {
        if name == autoDelivery { settings.pickleAutoRouteEnabled = enabled }
    }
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
        var modifiedSkill: PickySkillInstaller.Revision?
    }

    @Published private(set) var rows: [Row] = []
    @Published private(set) var lastError: String?

    @Published private(set) var mutationOutcome: PickyCuratedPluginsViewModel.MutationOutcome?
    private let bundleResourceURL: URL?
    private let homeURL: URL
    private let features: [String]
    private let featureEnabled: (String) -> Bool
    private let setFeatureEnabled: (String, Bool) async throws -> Void

    /// `featureEnabled` and `setFeatureEnabled` read and write the setting behind a bundled
    /// feature. By default that is the shared settings file, whose core keys the app mirrors
    /// to the daemon.
    init(bundleResourceURL: URL? = Bundle.main.resourceURL,
         homeURL: URL = FileManager.default.homeDirectoryForCurrentUser,
         features: [String] = PickyBundledFeature.all,
         featureEnabled: ((String) -> Bool)? = nil,
         setFeatureEnabled: ((String, Bool) async throws -> Void)? = nil) {
        self.bundleResourceURL = bundleResourceURL
        self.homeURL = homeURL
        self.features = features
        self.featureEnabled = featureEnabled ?? { name in
            PickyBundledFeature.isEnabled(name, in: PickySettingsStore().load())
        }
        self.setFeatureEnabled = setFeatureEnabled ?? { name, enabled in
            _ = try await PickySettingsPersistenceCoordinator.shared().persist(notification: .settingsDidSave) {
                PickyBundledFeature.setEnabled(enabled, name, in: &$0)
            }
        }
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
            var row = Row(
                id: Self.rowID(kind: .skill, name: name),
                name: name,
                kind: .skill,
                status: PickyBundledPluginStatus(
                    PickySkillInstaller.status(named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL)
                ),
                isBusy: false
            )
            if row.status == .outdated {
                row.modifiedSkill = PickySkillInstaller.modifiedRevision(named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL)
            }
            return row
        }
        let featureRows = features.map { name in
            Row(id: Self.rowID(kind: .feature, name: name), name: name, kind: .feature, status: featureStatus(name), isBusy: false)
        }
        rows = (extensionRows + skillRows + featureRows).map { row in
            var row = row
            row.isBusy = busyIDs.contains(row.id)
            return row
        }
    }

    func updateInstalledSkillsOnLaunch() {
        guard let build = AppBundleConfiguration.buildLabel ?? AppBundleConfiguration.appVersionDisplay else { return }
        let bundle = bundleResourceURL, home = homeURL
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let changed = PickySkillInstaller.updateInstalledSkills(build: build, bundleResourceURL: bundle, homeURL: home)
            guard !changed.isEmpty else { return }
            DispatchQueue.main.async { [weak self] in
                self?.refresh()
                self?.onPluginStateChanged?()
                self?.onSubagentSkillsInstalled?()
            }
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
        DispatchQueue.global(qos: .utility).async { [self] in
            let changed = PickySkillInstaller.ensureInstalled(bundleResourceURL: bundleResourceURL, homeURL: homeURL)
            guard !changed.isEmpty else { return }
            DispatchQueue.main.async { [weak self] in self?.onSubagentSkillsInstalled?() }
        }
    }

    private func featureStatus(_ name: String) -> PickyBundledPluginStatus {
        featureEnabled(name) ? .installed : .notInstalled
    }

    /// A feature is a setting: saving it is all there is, and no plugin reload follows.
    private func setFeature(_ row: Row, enabled: Bool) -> Bool {
        guard let index = rows.firstIndex(where: { $0.id == row.id }), !rows[index].isBusy else { return false }
        rows[index].isBusy = true
        lastError = nil
        Task { [weak self] in
            guard let self else { return }
            var failure: Error?
            do { try await self.setFeatureEnabled(row.name, enabled) } catch { failure = error }
            self.lastError = failure?.localizedDescription
            if let index = self.rows.firstIndex(where: { $0.id == row.id }) {
                self.rows[index].isBusy = false
                self.rows[index].status = failure == nil ? (enabled ? .installed : .notInstalled) : self.featureStatus(row.name)
            }
            self.mutationOutcome = .init(pluginID: row.name, result: failure.map { .failure(.failed($0.localizedDescription)) } ?? .success(()))
        }
        return true
    }

    @discardableResult
    func install(_ row: Row, replacing revision: PickySkillInstaller.Revision? = nil) -> Bool {
        if row.kind == .feature { return setFeature(row, enabled: true) }
        let updateOnly = row.status == .outdated
        guard let index = rows.firstIndex(where: { $0.id == row.id }), !rows[index].isBusy else { return false }
        rows[index].isBusy = true
        lastError = nil
        let bundleResourceURL = self.bundleResourceURL
        let homeURL = self.homeURL
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let result: Result<Void, Error>
            switch row.kind {
            case .extension:
                result = PickyExtensionInstaller.install(
                    named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL
                ).mapError { $0 as Error }
            case .skill:
                result = PickySkillInstaller.install(
                    named: row.name, replacing: revision, updateOnly: updateOnly,
                    bundleResourceURL: bundleResourceURL, homeURL: homeURL
                ).mapError { $0 as Error }
            case .feature: return // handled above: a feature has no files
            }
            DispatchQueue.main.async { [weak self] in
                self?.applyMutationResult(rowID: row.id, result: result)
            }
        }
        return true
    }

    @discardableResult
    func uninstall(_ row: Row) -> Bool {
        if row.kind == .feature { return setFeature(row, enabled: false) }
        guard let index = rows.firstIndex(where: { $0.id == row.id }), !rows[index].isBusy else { return false }
        rows[index].isBusy = true
        lastError = nil
        let bundleResourceURL = self.bundleResourceURL
        let homeURL = self.homeURL
        DispatchQueue.global(qos: .userInitiated).async { [self] in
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
            case .feature: return // handled above: a feature has no files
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
            let row = rows[index]
            rows[index].status = status(for: row)
            rows[index].modifiedSkill = row.kind == .skill && rows[index].status == .outdated
                ? PickySkillInstaller.modifiedRevision(named: row.name, bundleResourceURL: bundleResourceURL, homeURL: homeURL) : nil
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
        case .feature:
            return featureStatus(row.name)
        }
    }

    private static func rowID(kind: PickyBundledPluginKind, name: String) -> String {
        "\(kind.rawValue):\(name)"
    }
}
