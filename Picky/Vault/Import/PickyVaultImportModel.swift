//
//  PickyVaultImportModel.swift
//  Picky
//
//  The state of the import window (docs/vault-implementation.md 11): which source the user chose, what reading it found, the plan
//  the user reviews, the progress of writing it, and the result. Nothing here is persisted. The passwords a source gave live in the
//  plan only while the window is open, and `discard()` (the window closing) drops them, with the file the user chose; Chrome's key
//  never leaves the reader. Reading Chrome waits on a macOS window, and the Keychain and the files are slow, so all of it runs off
//  the main actor and the model only publishes where it stands.
//

import Combine
import Foundation

@MainActor
final class PickyVaultImportModel: ObservableObject {
    /// See `PickyVaultStore`: a `@MainActor` class a test suite releases opts out of the synthesized isolated deinit.
    nonisolated deinit {}

    enum Source: Hashable, Sendable { case chrome, file }

    enum Phase: Equatable {
        /// Choosing the profile, or the file.
        case start
        /// Reading Chrome (waiting for the Keychain's window, decrypting), or the file, and sorting what was read.
        case reading
        case failed(PickyVaultImportFailure)
        case review
        case importing(done: Int, total: Int)
        case finished(PickyVaultImportOutcome)
    }

    enum ProfilesState: Equatable {
        case loading
        case loaded
        case failed(PickyVaultImportFailure)
    }

    struct Environment: Sendable {
        var chrome: PickyChromeSource
        /// The bytes of the file the user chose, or nil when it cannot be read.
        var readFile: @Sendable (URL) -> Data?
        /// Moves a file to the Trash; false when it could not.
        var trash: @Sendable (URL) -> Bool

        nonisolated static let maxFileBytes = 20 * 1_024 * 1_024

        static func live() -> Environment {
            Environment(
                chrome: PickyChromeSource(root: PickyChromeSource.defaultRoot, keyProvider: PickyChromeKeychainKeyProvider()),
                readFile: { url in
                    guard let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size <= maxFileBytes else { return nil }
                    return try? Data(contentsOf: url)
                },
                trash: { url in (try? FileManager.default.trashItem(at: url, resultingItemURL: nil)) != nil }
            )
        }
    }

    @Published var source: Source = .chrome {
        didSet {
            guard source != oldValue, !isBusy else { return }
            reset()
        }
    }
    @Published private(set) var phase: Phase = .start
    @Published private(set) var profiles: [PickyChromeProfile] = []
    @Published private(set) var profilesState: ProfilesState = .loading
    @Published var selectedProfileID: String?
    /// Where reading Chrome stands, for the steps shown while it waits.
    @Published private(set) var stage: PickyChromeReadStage?
    /// What the user reviews. Holds passwords: dropped when the window closes.
    @Published private(set) var plan: PickyVaultImportPlan?
    /// Saved Chrome passwords that could not be read (another storage version, or a value that did not decrypt).
    @Published private(set) var unreadable = 0
    @Published private(set) var fileURL: URL?
    /// Whether to move the file to the Trash once its logins are in. On by default: it holds every password as written.
    @Published var movesFileToTrash = true
    /// The settings every new login is created with: who may use it and what happens before a use. They count once the user turns
    /// a login on; the Host's own defaults ("both", "notify, use after 5 seconds") until the user picks others in the review.
    @Published var settings = PickyVaultImportSettings()
    /// After a finished import with a file: whether it went to the Trash. Nil when it was not asked to.
    @Published private(set) var fileTrashed: Bool?

    private let store: PickyVaultStore
    private let environment: Environment
    /// What the import did and the source its new items carry, so the page can name the group they went into.
    private let onFinished: (PickyVaultImportOutcome, PickyVaultSource) -> Void
    private var task: Task<Void, Never>?
    /// The source of what the review holds: the profile that was read (by its name then), or the file.
    private var readSource: PickyVaultSource?
    /// The profile the window opens on, by name (importing again from a group); the first profile when Chrome has none by that name.
    private var preferredProfileLabel: String?
    /// Bumped by every start and by `discard()`: an answer from an earlier read or import is not shown.
    private var generation = 0

    /// `startingWith`: the source of an earlier import, to read it again (a group's "import again"): its tab, and for Chrome its profile.
    init(
        store: PickyVaultStore, environment: Environment = .live(), startingWith earlier: PickyVaultSource? = nil,
        onFinished: @escaping (PickyVaultImportOutcome, PickyVaultSource) -> Void = { _, _ in }
    ) {
        self.store = store
        self.environment = environment
        self.onFinished = onFinished
        switch earlier?.kind {
        case .chrome?:
            preferredProfileLabel = earlier?.label
        case .file?:
            source = .file
        case .unknown?, nil:
            break
        }
    }

    var isBusy: Bool {
        switch phase {
        case .reading, .importing: true
        default: false
        }
    }

    var selectedProfile: PickyChromeProfile? { profiles.first { $0.id == selectedProfileID } ?? profiles.first }

    // MARK: - Profiles

    /// Lists Chrome's profiles. Reads `Local State` only, never a password and never the Keychain.
    func loadProfiles() {
        profilesState = .loading
        let chrome = environment.chrome
        let current = generation
        Task { @MainActor [weak self] in
            let result = await Task.detached { Result { try chrome.profiles() } }.value
            guard let self, self.generation == current else { return }
            switch result {
            case .success(let found):
                self.profiles = found
                if self.selectedProfileID == nil || !found.contains(where: { $0.id == self.selectedProfileID }) {
                    let preferred = self.preferredProfileLabel.flatMap { label in found.first { PickyVaultSource.chrome(profileName: $0.name).label == label } }
                    self.selectedProfileID = (preferred ?? found.first)?.id
                }
                self.profilesState = .loaded
            case .failure(let error):
                self.profiles = []
                self.profilesState = .failed(error as? PickyVaultImportFailure ?? .databaseUnreadable)
            }
        }
    }

    // MARK: - Reading

    /// Reads the chosen profile. macOS asks the user about Chrome's key while this waits.
    func readChrome() {
        guard !isBusy, let profile = selectedProfile else { return }
        generation += 1
        let current = generation
        phase = .reading
        stage = .findingStore
        readSource = .chrome(profileName: profile.name)
        let chrome = environment.chrome
        task = Task { @MainActor [weak self] in
            let result = await Task.detached { [weak self] () -> Result<PickyVaultChromeReadResult, PickyVaultImportFailure> in
                do {
                    return .success(try chrome.read(profile) { [weak self] stage in
                        Task { @MainActor [weak self] in
                            guard let self, self.generation == current else { return }
                            self.stage = stage
                        }
                    })
                } catch {
                    return .failure(error as? PickyVaultImportFailure ?? .databaseUnreadable)
                }
            }.value
            guard let self, self.generation == current else { return }
            switch result {
            case .failure(let failure):
                self.stage = nil
                self.phase = .failed(failure)
            case .success(let read):
                self.stage = nil
                self.unreadable = read.unreadable
                await self.review(read.candidates, current: current)
            }
        }
    }

    /// Reads the file the user chose or dropped.
    func readFile(at url: URL) {
        guard !isBusy else { return }
        generation += 1
        let current = generation
        phase = .reading
        fileURL = url
        readSource = .file
        let load = environment.readFile
        task = Task { @MainActor [weak self] in
            let result = await Task.detached { () -> Result<[PickyVaultImportCandidate], PickyVaultImportFailure> in
                guard let data = load(url) else { return .failure(.fileNotReadable) }
                return PickyVaultCSVReader.candidates(from: data)
            }.value
            guard let self, self.generation == current else { return }
            switch result {
            case .failure(let failure): self.phase = .failed(failure)
            case .success(let candidates):
                self.unreadable = 0
                await self.review(candidates, current: current)
            }
        }
    }

    private func review(_ candidates: [PickyVaultImportCandidate], current: Int) async {
        let made = await store.importPlan(for: candidates)
        guard generation == current else { return }
        plan = made
        phase = .review
    }

    // MARK: - Importing

    func startImport() {
        guard case .review = phase, let plan, !plan.isEmpty else { return }
        generation += 1
        let current = generation
        phase = .importing(done: 0, total: plan.new.count + plan.updates.count)
        let source = source
        let settings = settings
        let itemSource = readSource ?? (source == .file ? .file : PickyVaultSource(kind: .chrome))
        task = Task { @MainActor [weak self] in
            guard let self else { return }
            let outcome = await self.store.importLogins(plan, source: itemSource, settings: settings) { done, total in
                if self.generation == current { self.phase = .importing(done: done, total: total) }
            }
            // The window may have closed meanwhile: what the import did stays, and the screen has nothing to show.
            guard self.generation == current else { return }
            self.plan = nil
            if source == .file, let url = self.fileURL, self.movesFileToTrash, outcome.failed == 0 {
                let trash = self.environment.trash
                self.fileTrashed = await Task.detached { trash(url) }.value
            }
            self.phase = .finished(outcome)
            self.onFinished(outcome, itemSource)
        }
    }

    // MARK: - Moving between screens

    /// Back to choosing, keeping nothing that was read.
    func reset() {
        guard !isBusy else { return }
        generation += 1
        clearRead()
        phase = .start
    }

    /// The window closed: whatever was read, and the file, are dropped, and an import that is still writing stops before its next batch.
    func discard() {
        generation += 1
        task?.cancel()
        task = nil
        clearRead()
        fileURL = nil
        profiles = []
    }

    private func clearRead() {
        plan = nil
        readSource = nil
        unreadable = 0
        stage = nil
        fileTrashed = nil
        fileURL = nil
        // What was chosen on the review screen is not carried to the next read.
        settings = PickyVaultImportSettings()
    }

    /// Puts the window in a state without reading anything, for the renders of the window.
    func showForTesting(
        _ phase: Phase, plan: PickyVaultImportPlan? = nil, profiles: [PickyChromeProfile]? = nil, unreadable: Int = 0,
        stage: PickyChromeReadStage? = nil, fileURL: URL? = nil, fileTrashed: Bool? = nil
    ) {
        if let profiles {
            self.profiles = profiles
            selectedProfileID = profiles.first?.id
            profilesState = .loaded
        }
        self.phase = phase
        self.plan = plan
        self.unreadable = unreadable
        self.stage = stage
        self.fileURL = fileURL
        self.fileTrashed = fileTrashed
    }
}
