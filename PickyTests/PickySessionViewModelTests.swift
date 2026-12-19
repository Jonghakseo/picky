//
//  PickySessionViewModelTests.swift
//  PickyTests
//

import AppKit
import Combine
import Foundation
import SwiftTerm
import Testing
@testable import Picky

// Project root derived from this test file's location:
// <repo>/PickyTests/PickySessionViewModelTests.swift -> <repo>.
private let testProjectCwd: String = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .path

/// The `settings.json` copy of the folder lists: served once at launch, written to on every Host snapshot.
@MainActor
private final class FakeRecentPickleFolderStore: PickyRecentPickleFolderStoring {
    private let copy: PickyPickleFoldersCopy
    private(set) var mirrored: [PickyPickleFoldersCopy] = []

    init(recentPickleCwds: [String] = [], pinnedPickleCwds: [String] = []) {
        copy = PickyPickleFoldersCopy(pinned: pinnedPickleCwds, recent: recentPickleCwds)
    }

    func loadCopy() -> PickyPickleFoldersCopy { copy }
    func mirror(pinned: [String], recent: [String]) { mirrored.append(PickyPickleFoldersCopy(pinned: pinned, recent: recent)) }
}

private final class FakeSelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var hoveredVoiceFollowUpSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky: Bool = false

    func setScreenContextTarget(sessionID: String?, sticky: Bool) {
        screenContextTargetSessionID = sessionID
        screenContextTargetSticky = sessionID == nil ? false : sticky
    }
}

private final class FakeArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

private final class FakeManualOrderStore: PickySessionManualOrderStoring {
    var manualOrder: [String] = []
}

@MainActor
private final class ShellArchiveProcessHost: PickyTerminalProcessHosting {
    weak var processDelegate: LocalProcessTerminalViewDelegate?
    let processID: pid_t = 42
    private(set) var startCount = 0
    private(set) var terminateCount = 0
    var onTerminate: (() -> Void)?

    func startPickyProcess(
        executable: String,
        args: [String],
        environment: [String]?,
        currentDirectory: String?
    ) {
        startCount += 1
    }

    func terminatePickyProcess() {
        terminateCount += 1
        onTerminate?()
    }
}

private extension PickyDockLayout {
    var testSessionIDs: [String] {
        entries.flatMap { entry -> [String] in
            switch entry {
            case .session(let id): [id]
            case .group(let group): group.memberSessionIDs
            }
        }
    }

    var testEntryDescriptions: [String] {
        entries.map { entry in
            switch entry {
            case .session(let id): "session:\(id)"
            case .group(let group):
                "group:\(group.id)[\(group.memberSessionIDs.joined(separator: ","))]"
            }
        }
    }
}

@MainActor
private final class FakeChildSessionReleaser: PickyChildSessionReleasing {
    var releasedSessionIDs: [String] = []
    func releaseChild(sessionId: String) {
        releasedSessionIDs.append(sessionId)
    }
}

private final class FakeComposerDraftStore: PickyComposerDraftStoring {
    var drafts: [String: String] = [:]
    var prunedKnownSessionIDs: Set<String>?

    func draft(for sessionID: String) -> String? {
        drafts[sessionID]
    }

    func setDraft(_ draft: String?, for sessionID: String) {
        if let draft, !draft.isEmpty {
            drafts[sessionID] = draft
        } else {
            drafts.removeValue(forKey: sessionID)
        }
    }

    func prune(knownSessionIDs: Set<String>) {
        prunedKnownSessionIDs = knownSessionIDs
        drafts = drafts.filter { knownSessionIDs.contains($0.key) }
    }
}

private final class FakeComposerAttachmentDraftStore: PickyComposerAttachmentDraftStoring {
    var attachments: [String: [String]] = [:]
    var prunedKnownSessionIDs: Set<String>?

    func attachmentPaths(for sessionID: String) -> [String] {
        attachments[sessionID] ?? []
    }

    func setAttachmentPaths(_ paths: [String], for sessionID: String) {
        if paths.isEmpty {
            attachments.removeValue(forKey: sessionID)
        } else {
            attachments[sessionID] = paths
        }
    }

    func prune(knownSessionIDs: Set<String>) {
        prunedKnownSessionIDs = knownSessionIDs
        attachments = attachments.filter { knownSessionIDs.contains($0.key) }
    }
}

private final class FakeClipboardWriter: PickyClipboardWriting {
    private(set) var copied: [String] = []

    func copy(_ text: String) {
        copied.append(text)
    }
}

private final class FakeReportPresenter: PickyReportPresenting {
    struct Call: Equatable {
        let document: PickyReportDocument
        let identity: PickyReportPickleIdentity
        var notice: PickyReportWindowNotice?
    }

    private(set) var calls: [Call] = []
    var error: Error?

    func openReport(_ document: PickyReportDocument, identity: PickyReportPickleIdentity, notice: PickyReportWindowNotice?) throws {
        if let error { throw error }
        calls.append(Call(document: document, identity: identity, notice: notice))
    }
}

/// Stands in for the HUD overlay that places the side panel beside the card.
@MainActor
private final class FakeReportSidePanelHost: PickyReportSidePanelHosting {
    var outcome: PickyReportSidePanelOutcome = .presented
    private(set) var presented: [PickyReportDocument] = []
    private(set) var dismissCount = 0
    private(set) var presentedReportDocumentID: String?

    func presentReport(_ document: PickyReportDocument, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        guard outcome == .presented else { return outcome }
        presented.append(document)
        presentedReportDocumentID = document.id
        return .presented
    }

    private(set) var presentedToolCalls: [PickyToolCallPanelModel] = []

    func presentToolCalls(_ model: PickyToolCallPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        guard outcome == .presented else { return outcome }
        presentedToolCalls.append(model)
        presentedReportDocumentID = nil
        return .presented
    }

    func presentWorkProcess(_ model: PickyWorkProcessPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome { outcome }

    func dismissReport() {
        dismissCount += 1
        presentedReportDocumentID = nil
    }
}

private final class FirstResponderProbeView: NSView {
    override var acceptsFirstResponder: Bool { true }
}

@Suite(.serialized)
@MainActor
struct PickySessionViewModelTests {
    private let events = EventJSON()

    /// a/b/c ordered by `createdAt`. A v2 bootstrap publishes one snapshot per
    /// session, so tests that need a multi-session dock seed replay these rows
    /// instead of a single list payload.
    private let sessionSeedRows: [(id: String, title: String, createdAt: String)] = [
        ("a", "A", "2026-05-01T00:00:00.000Z"),
        ("b", "B", "2026-05-01T00:00:10.000Z"),
        ("c", "C", "2026-05-01T00:00:20.000Z"),
    ]

    @MainActor @Test func hidesDockUntilInitialSessionSnapshotArrives() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        // Initially the dock loader is on because nothing has arrived yet.
        #expect(viewModel.isLoadingInitialSessionSnapshot)

        // Drive the production .connected path so the initial-snapshot watchdog
        // is armed exactly like a real WebSocket attach. Skipping this would
        // make the test pass even if .connected stopped arming the watchdog.
        viewModel.apply(.connected)
        #expect(viewModel.isLoadingInitialSessionSnapshot)

        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        #expect(viewModel.isLoadingInitialSessionSnapshot == false)
    }

    @Test func persistsNewPickleRuntimeDefaultsWithoutSendingRuntimeCommands() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyRuntimeDefaults-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore)
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            pickleRuntimeDefaultsStore: settingsStore,
            pickleRuntimeDefaultsPersistence: persistence
        )

        try await viewModel.setPickleRuntimeDefaults(modelPattern: " openai-codex/gpt-5.5 ", thinkingLevel: .high)

        #expect(viewModel.pickleRuntimeDefaults().modelPattern == "openai-codex/gpt-5.5")
        #expect(viewModel.pickleRuntimeDefaults().thinkingLevel == .high)
        #expect(client.sentCommands.isEmpty)
    }

    @Test func renameSessionPersistsThroughTheOwnerInsteadOfSteeringASlashCommand() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        try await viewModel.renameSession(sessionID: "session-1", title: "Research results")

        #expect(client.renameRequests == [
            FakePickyRenameRequest(sessionId: "session-1", title: "Research results"),
        ])
        // Renaming is metadata: it must not enter the session's input path.
        #expect(client.sentCommands.isEmpty)
        #expect(viewModel.lastError == nil)
    }

    @Test func renameSessionSurfacesOwnerFailureWithoutFallingBackToInput() async throws {
        struct RenameRejected: LocalizedError {
            var errorDescription: String? { "Pickle owner is unavailable" }
        }
        let client = FakePickyAgentClient()
        client.renameError = RenameRejected()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        var failures: [PickySessionActionFailure] = []
        let subscription = viewModel.actionFailures.sink { failures.append($0) }
        defer { subscription.cancel() }

        await #expect(throws: RenameRejected.self) {
            try await viewModel.renameSession(sessionID: "session-1", title: "Research results")
        }
        // The header editor swallows the error, so the HUD error toast is the only
        // place the user learns the rename failed: the action and the owner's reason.
        #expect(failures.map(\.action) == [.rename])
        #expect(failures.first?.reason == "Pickle owner is unavailable")
        // The HUD message is localized, but it must keep the owner's reason
        // instead of replacing it with a generic failure.
        #expect(viewModel.lastError?.contains("Pickle owner is unavailable") == true)
        #expect(client.sentCommands.isEmpty)
    }

    @Test func createEmptyPickleSessionSendsSystemContextWithSelectedCwd() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter()
        )

        let sessionID = try await viewModel.createEmptyPickleSession(cwd: "  /tmp/manual-project  ")

        #expect(sessionID.hasPrefix("session-"))
        #expect(client.sentCommands.count == 1)
        let command = try #require(client.sentCommands.first)
        #expect(command.type == .createEmptyPickleSession)
        #expect(command.context?.source == "system")
        #expect(command.context?.cwd == "/tmp/manual-project")
        #expect(command.context?.transcript == nil)
        #expect(command.context?.screenshots.isEmpty == true)
        #expect(command.context?.warnings == ["manualPickle=true"])
    }

    /// The group is part of the creation command, so the Host can place the Pickle before it exists; the app sends nothing else about it.
    @Test func createEmptyPickleSessionNamesTheDockGroupItJoinsInTheCreationCommand() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        _ = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project", dockGroupID: "group-7")
        _ = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project")

        #expect(client.sentCommands.map(\.dockGroupId) == ["group-7", nil])
        #expect(client.sentCommands.map(\.type) == [.createEmptyPickleSession, .createEmptyPickleSession])
    }

    /// The command names the repository the user chose and asks the Host for the worktree; the app sends no worktree path.
    @Test func createEmptyPickleSessionAsksTheHostForANewWorktreeOfTheChosenRepository() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        _ = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project", inNewWorktree: true)
        _ = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project")

        #expect(client.sentCommands.map(\.newWorktree) == [true, nil])
        #expect(client.sentCommands.map(\.context?.cwd) == ["/tmp/manual-project", "/tmp/manual-project"])
    }

    @Test func worktreeSlotIsVisibleBeforeAcknowledgementAndYieldsToTheRealPickle() async throws {
        let client = FakePickyAgentClient()
        let model = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        let dock = model.dockState
        let layout = PickyDockLayout(entries: [.group(PickyDockGroup(id: "g", isCollapsed: false))])
        let id = try await model.createEmptyPickleSession(cwd: "/tmp/repo", dockGroupID: "g", inNewWorktree: true) { id in
            let plan = dock.projection(layout: layout)
            #expect(plan.visibleMemberIDs(inGroup: "g") == [id])
            #expect(plan.scrollTargetID(forSessionID: id) == "session:\(id)")
            #expect(plan.shortcutSessionIDs.isEmpty)
            #expect(plan.worktrees.first?.repository == "repo")
        }
        let row = try #require(dock.worktrees.first)
        #expect(row.elapsed(at: row.started.addingTimeInterval(2.9)) == nil)
        #expect(row.elapsed(at: row.started.addingTimeInterval(3)) == "0:03")
        model.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: id, status: "queued"))))
        model.flushDockStateForTesting()
        let plan = dock.projection(layout: .empty)
        #expect(plan.worktrees.isEmpty)
        #expect(plan.shortcutSessionIDs == [id])
        #expect(plan.slots.count == 1)
    }

    @Test func rejectedWorktreeLeavesOnlyAFailureSlotUntilThePickleAppears() async throws {
        let client = FakePickyAgentClient()
        let model = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "runtime_error", message: "Failed", commandId: nil)
        await #expect(throws: PickyCommandRejection.self) {
            _ = try await model.createEmptyPickleSession(cwd: "/tmp/repo", inNewWorktree: true)
        }
        let plan = model.dockState.projection(layout: .empty)
        let row = try #require(plan.worktrees.first)
        #expect(row.failed)
        #expect(row.elapsed(at: row.started.addingTimeInterval(12)) == nil)
        #expect(plan.shortcutSessionIDs.isEmpty)
        model.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: row.id, status: "queued"))))
        model.flushDockStateForTesting()
        #expect(model.dockState.worktrees.isEmpty)
    }

    @Test func createEmptyPickleSessionSnapshotsBothCompletionDefaults() async throws {
        let client = FakePickyAgentClient()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyMainOnCompletionForNewPickles: true,
            notifyMacOSOnCompletionForNewPickles: true
        ))
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            notificationPreferencesProvider: preferences
        )

        _ = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project")

        #expect(client.sentCommands.first?.notifyMainOnCompletion == true)
        #expect(client.sentCommands.first?.notifyMacOSOnCompletion == true)
    }

    @Test func createEmptyPickleSessionNamesThePickleAndWaitsForTheHostsAnswer() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            manualPickleSessionIdFactory: { "manual-pickle-1" }
        )

        let sessionID = try await viewModel.createEmptyPickleSession(cwd: "  /tmp/manual-project  ")

        #expect(sessionID == "manual-pickle-1")
        #expect(client.sentCommands.count == 1)
        // The Host starts the Pickle's daemon, so the app waits for its answer: a failed start has to reach the user.
        #expect(client.acknowledgementRequirements == [true])
        let command = try #require(client.sentCommands.first)
        #expect(command.type == .createEmptyPickleSession)
        // The command names the Pickle, so the Host can start its daemon and deliver the command there.
        #expect(command.sessionId == "manual-pickle-1")
        #expect(command.context?.source == "system")
        #expect(command.context?.cwd == "/tmp/manual-project")
        #expect(command.context?.transcript == nil)
        #expect(command.context?.screenshots.isEmpty == true)
        #expect(command.context?.warnings == ["manualPickle=true"])
    }

    /// 2026-11-09: the Host closed the app's connection mid-creation, the answer went to the closed connection, and the
    /// app reported a failure a minute later for a Pickle that was running.
    @Test func aCreationWhoseAnswerWasLostCountsAsCreatedOnceThePickleIsListed() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            manualPickleSessionIdFactory: { "manual-pickle-1" }
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "manual-pickle-1", status: "queued"))))
        client.sendAwaitingErrorFailure = PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: "cmd-1")

        let sessionID = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project")

        #expect(sessionID == "manual-pickle-1")
        #expect(viewModel.lastError == nil)
    }

    @Test func aCreationStillFailsWhenNoAnswerCameAndThePickleIsNotListed_orWhenTheDaemonRejectedIt() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            manualPickleSessionIdFactory: { "manual-pickle-1" }
        )
        client.sendAwaitingErrorFailure = PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: "cmd-1")
        await #expect(throws: PickyAgentClientRouterError.self) {
            _ = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project")
        }

        // A daemon that made the Pickle and then failed it answers with an error: the listed card does not hide that.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "manual-pickle-1", status: "failed"))))
        client.sendAwaitingErrorFailure = nil
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "runtime_error", message: "Pi could not start.", commandId: nil)
        await #expect(throws: PickyCommandRejection.self) {
            _ = try await viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project")
        }
    }

    private func makeFolderHarness(copy: FakeRecentPickleFolderStore? = nil) -> (viewModel: PickySessionListViewModel, host: DockHostDouble, client: FakePickyAgentClient) {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            recentPickleFolderStore: copy ?? FakeRecentPickleFolderStore()
        )
        let host = DockHostDouble()
        host.attach(viewModel)
        host.install(on: client)
        return (viewModel, host, client)
    }

    @Test func createEmptyPickleSessionRecordsSuccessfulManualCwdWithTheHost() async throws {
        let h = makeFolderHarness()
        h.host.reply(folders: { command in
            command.type == .recordPickleFolder ? .folders(pinned: [], recent: [command.cwd ?? ""]) : .silence
        })
        h.host.connect()

        _ = try await h.viewModel.createEmptyPickleSession(cwd: "  /tmp/manual-project  ")
        try await wait { h.viewModel.recentPickleCwds == ["/tmp/manual-project"] }

        #expect(h.host.folderCommands.map(\.type) == [.recordPickleFolder])
        #expect(h.host.folderCommands.first?.cwd == "/tmp/manual-project")
    }

    @Test func aFolderAddedThroughPrivateEntersTheListsInTheFormTheHandedOverCopyUses() async throws {
        // The copy the app hands the Host is normalized with `standardizingPath`, which drops a leading `/private` when
        // the shorter path exists. The Host does not read the disk, so a Pickle started in `/private/var/.../x` must not
        // add a second entry for the folder the lists already hold as `/var/.../x`.
        let folder = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("picky-folder-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let shortPath = (folder.path as NSString).standardizingPath
        try #require(shortPath.hasPrefix("/var/"))
        let privatePath = "/private" + shortPath
        let h = makeFolderHarness()
        h.host.reply(folders: { command in
            switch command.type {
            case .recordPickleFolder: .folders(pinned: [], recent: [command.cwd ?? ""])
            case .pinPickleFolder: .folders(pinned: [command.cwd ?? ""], recent: [])
            default: .silence
            }
        })
        h.host.connect()

        _ = try await h.viewModel.createEmptyPickleSession(cwd: privatePath)
        try await wait { h.viewModel.recentPickleCwds == [shortPath] }
        h.viewModel.pinPickleFolder(privatePath)
        try await wait { h.viewModel.pinnedPickleCwds == [shortPath] }

        #expect(h.host.folderCommands.map(\.type) == [.recordPickleFolder, .pinPickleFolder])
        #expect(h.host.folderCommands.map(\.cwd) == [shortPath, shortPath])
    }

    @Test func createEmptyPickleSessionDoesNotRecordCwdWhenTheHostCannotStartThePickle() async throws {
        let h = makeFolderHarness()
        h.host.connect()
        h.client.sendAwaitingErrorResult = PickyErrorEvent(code: "sessionOwnerUnavailable", message: "The daemon for this session did not become ready in time.", commandId: nil)
        var failures: [PickySessionActionFailure] = []
        let subscription = h.viewModel.actionFailures.sink { failures.append($0) }
        defer { subscription.cancel() }

        await #expect(throws: PickyCommandRejection.self) {
            _ = try await h.viewModel.createEmptyPickleSession(cwd: "/tmp/manual-project")
        }
        #expect(h.viewModel.lastError == "The daemon for this session did not become ready in time.")
        // Hub setup Pickles and the phone call this too and show their own errors;
        // a remote action must not pop a toast on the Mac.
        #expect(failures.isEmpty)
        #expect(h.host.folderCommands.isEmpty)
        #expect(h.viewModel.recentPickleCwds.isEmpty)
    }

    @Test func theFolderListsShowTheHostsAnswerToEachMenuAction() async throws {
        let h = makeFolderHarness()
        h.host.connect()
        h.host.publishFolders(pinned: ["/tmp/keep"], recent: ["/tmp/picky", "/tmp/old"])
        #expect(h.viewModel.pinnedPickleCwds == ["/tmp/keep"])

        h.host.reply(folders: { command in
            switch command.type {
            case .removeRecentPickleFolder: .folders(pinned: ["/tmp/keep"], recent: ["/tmp/old"])
            case .pinPickleFolder: .folders(pinned: ["/tmp/keep", "/tmp/old"], recent: [])
            case .unpinPickleFolder: .folders(pinned: ["/tmp/old"], recent: ["/tmp/keep"])
            case .reorderPinnedPickleFolders: .folders(pinned: command.cwds ?? [], recent: [])
            default: .silence
            }
        })
        h.viewModel.removeRecentPickleFolder("/tmp/picky")
        try await wait { h.viewModel.recentPickleCwds == ["/tmp/old"] }
        h.viewModel.pinPickleFolder("/tmp/old")
        try await wait { h.viewModel.pinnedPickleCwds == ["/tmp/keep", "/tmp/old"] }
        h.viewModel.reorderPinnedPickleFolders(["/tmp/old", "/tmp/keep"])
        try await wait { h.viewModel.pinnedPickleCwds == ["/tmp/old", "/tmp/keep"] }
        h.viewModel.unpinPickleFolder("/tmp/keep")
        try await wait { h.viewModel.recentPickleCwds == ["/tmp/keep"] }

        #expect(h.host.folderCommands.map(\.type) == [.removeRecentPickleFolder, .pinPickleFolder, .reorderPinnedPickleFolders, .unpinPickleFolder])
        #expect(h.host.folderCommands.map(\.cwd) == ["/tmp/picky", "/tmp/old", nil, "/tmp/keep"])
        // What the dock and the Hub draw is the same copy.
        h.viewModel.flushDockStateForTesting()
        #expect(h.viewModel.dockState.snapshot.recentPickleCwds == ["/tmp/keep"])
        #expect(h.viewModel.dockState.snapshot.pinnedPickleCwds == ["/tmp/old"])
    }

    @Test func aFolderUnpinnedFromTheHubStaysUnpinnedAfterTheNextSnapshot() async throws {
        let h = makeFolderHarness()
        h.host.connect()
        h.host.publishFolders(pinned: ["/tmp/picky"], recent: [])
        h.host.reply(folders: { command in command.type == .unpinPickleFolder ? .folders(pinned: [], recent: ["/tmp/picky"]) : .silence })

        h.viewModel.unpinPickleFolder("/tmp/picky")
        try await wait { h.viewModel.pinnedPickleCwds.isEmpty }
        // Another change arrives (another client recorded a folder): the Hub's unpin is not undone.
        h.host.publishFolders(pinned: [], recent: ["/tmp/other", "/tmp/picky"])
        // The folder lists reach the dock snapshot on the next main-queue turn, like other list changes.
        h.viewModel.flushDockStateForTesting()

        #expect(h.viewModel.dockState.snapshot.pinnedPickleCwds.isEmpty)
        #expect(h.viewModel.dockState.snapshot.recentPickleCwds == ["/tmp/other", "/tmp/picky"])
    }

    @Test func theFolderCopyShowsUntilTheHostHoldsTheListsAndIsHandedOverOncePerConnection() async throws {
        let copy = FakeRecentPickleFolderStore(recentPickleCwds: ["/tmp/r2", "/tmp/r1"], pinnedPickleCwds: ["/tmp/p"])
        let h = makeFolderHarness(copy: copy)
        h.host.setFolders(pinned: [], recent: [], seeded: false)
        h.host.connect()
        #expect(h.viewModel.pinnedPickleCwds == ["/tmp/p"])
        #expect(h.viewModel.recentPickleCwds == ["/tmp/r2", "/tmp/r1"])
        #expect(copy.mirrored.isEmpty)

        h.host.reply(folders: { command in
            command.type == .seedPickleFolders ? .folders(pinned: command.pinned ?? [], recent: command.recent ?? []) : .silence
        })
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await wait { h.host.folderCommands.count == 1 }
        try await Task.sleep(for: .milliseconds(30))

        let seed = try #require(h.host.folderCommands.first)
        #expect(h.host.folderCommands.count == 1)
        #expect(seed.type == .seedPickleFolders)
        #expect(seed.pinned == ["/tmp/p"])
        #expect(seed.recent == ["/tmp/r2", "/tmp/r1"])
        #expect(copy.mirrored.last == PickyPickleFoldersCopy(pinned: ["/tmp/p"], recent: ["/tmp/r2", "/tmp/r1"]))
    }

    @Test func folderChangesAreRefusedBeforeTheHostHoldsTheListsAndTheFailureIsReported() async throws {
        let h = makeFolderHarness(copy: FakeRecentPickleFolderStore(recentPickleCwds: ["/tmp/r"]))
        h.host.setFolders(pinned: [], recent: [], seeded: false)
        h.host.connect()
        var failures: [PickySessionActionFailure] = []
        let subscription = h.viewModel.actionFailures.sink { failures.append($0) }
        defer { subscription.cancel() }

        h.viewModel.pinPickleFolder("/tmp/r")
        try await Task.sleep(for: .milliseconds(30))

        #expect(h.host.folderCommands.isEmpty)
        #expect(failures.map(\.action) == [.updateFolderList])
        #expect(h.viewModel.pinnedPickleCwds.isEmpty)
    }

    @Test func recentPickleCwdsNormalizeDedupeAndCapStoredPaths() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory)

        settings.recentPickleCwds = [
            " /tmp/p1 ", "/tmp/p1", "/tmp/p2", "/tmp/p3", "/tmp/p4",
            "/tmp/p5", "/tmp/p6", "/tmp/p7", "/tmp/p8", "/tmp/p9"
        ]
        settings = settings.normalizedPaths()

        #expect(settings.recentPickleCwds == ["/tmp/p1", "/tmp/p2", "/tmp/p3", "/tmp/p4", "/tmp/p5", "/tmp/p6", "/tmp/p7", "/tmp/p8"])
    }

    @Test func pinnedPickleCwdsNormalizeDedupeAndStayOutOfRecentList() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory)
        settings.recentPickleCwds = ["/tmp/p1", "/tmp/p2", "/tmp/pinned"]
        settings.pinnedPickleCwds = [" /tmp/pinned ", "/tmp/pinned", "/tmp/p3"]
        settings = settings.normalizedPaths()

        #expect(settings.pinnedPickleCwds == ["/tmp/pinned", "/tmp/p3"])
        #expect(settings.recentPickleCwds == ["/tmp/p1", "/tmp/p2"])
    }

    @Test func visibleRecentPickleCwdsHideMissingPathsAndCapAtFive() {
        let candidates = ["/tmp/p1", "/tmp/missing", "/tmp/p2", "/tmp/p3", "/tmp/p4", "/tmp/p5", "/tmp/p6"]
        let existing: Set<String> = ["/tmp/p1", "/tmp/p2", "/tmp/p3", "/tmp/p4", "/tmp/p5", "/tmp/p6"]

        let visible = PickyRecentPickleFolderPolicy.visibleCwds(candidates) { existing.contains($0) }

        #expect(visible == ["/tmp/p1", "/tmp/p2", "/tmp/p3", "/tmp/p4", "/tmp/p5"])
    }

    @Test func visibleRecentPickleCwdsExcludePinnedAndCapAtThreeWhenPinsExist() {
        let recent = ["/tmp/p1", "/tmp/pinned", "/tmp/p2", "/tmp/p3", "/tmp/p4"]
        let pinned = ["/tmp/pinned", "/tmp/missing-pin"]
        let existing: Set<String> = ["/tmp/p1", "/tmp/pinned", "/tmp/p2", "/tmp/p3", "/tmp/p4"]

        let visiblePinned = PickyRecentPickleFolderPolicy.visiblePinnedCwds(pinned) { existing.contains($0) }
        let visibleRecent = PickyRecentPickleFolderPolicy.visibleRecentCwds(recent, pinned: pinned) { existing.contains($0) }

        #expect(visiblePinned == ["/tmp/pinned"])
        #expect(visibleRecent == ["/tmp/p1", "/tmp/p2", "/tmp/p3"])
    }

    @Test func pickerShowsEachFolderOnceAcrossPinnedFrequentAndRecent() {
        let pinned = ["/tmp/pinned"]
        let frequent = ["/tmp/pinned", "/tmp/f1", "/tmp/missing", "/tmp/f2", "/tmp/f3", "/tmp/f4"]
        let recent = ["/tmp/f1", "/tmp/r1", "/tmp/f4", "/tmp/r2"]
        let existing: Set<String> = ["/tmp/pinned", "/tmp/f1", "/tmp/f2", "/tmp/f3", "/tmp/f4", "/tmp/r1", "/tmp/r2"]

        let visibleFrequent = PickyRecentPickleFolderPolicy.visibleFrequentCwds(frequent, pinned: pinned) { existing.contains($0) }
        let visibleRecent = PickyRecentPickleFolderPolicy.visibleRecentCwds(recent, pinned: pinned, frequent: visibleFrequent) { existing.contains($0) }

        #expect(visibleFrequent == ["/tmp/f1", "/tmp/f2", "/tmp/f3"])
        // A frequent folder past the cap still shows up as recent.
        #expect(visibleRecent == ["/tmp/r1", "/tmp/f4", "/tmp/r2"])
    }

    @Test func duplicateNamesTheCopyAndTheSourceAndWaitsForTheHostsAnswer() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), manualPickleSessionIdFactory: { "pickle-copy" })

        try await viewModel.duplicate(sessionID: "pickle-source")

        #expect(client.sentCommands.count == 1)
        #expect(client.acknowledgementRequirements == [true])
        let command = try #require(client.sentCommands.first)
        #expect(command.type == .duplicatePickleSession)
        // The copy is a new Pickle: the Host starts its daemon from the name the command carries.
        #expect(command.sessionId == "pickle-copy")
        #expect(command.sourceSessionId == "pickle-source")
        #expect(viewModel.lastError == nil)
    }

    @Test func duplicateReportsTheHostsRejectionAsAnActionFailure() async throws {
        let client = FakePickyAgentClient()
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "bad_message", message: "Runtime cannot duplicate sessions", commandId: nil)
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        var failures: [PickySessionActionFailure] = []
        let subscription = viewModel.actionFailures.sink { failures.append($0) }
        defer { subscription.cancel() }

        await #expect(throws: PickyCommandRejection.self) { try await viewModel.duplicate(sessionID: "pickle-source") }

        #expect(failures.map(\.action) == [.duplicate])
    }

    @Test func duplicateOfAPickleWhoseFolderIsGoneShowsTheComposersLocalizedTitle() async throws {
        let client = FakePickyAgentClient()
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "workingDirectoryMissing", message: "Working folder does not exist: /work/deleted", commandId: nil)
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        var failures: [PickySessionActionFailure] = []
        let subscription = viewModel.actionFailures.sink { failures.append($0) }
        defer { subscription.cancel() }

        await #expect(throws: PickyCommandRejection.self) { try await viewModel.duplicate(sessionID: "pickle-source") }

        #expect(failures.map(\.action) == [.duplicate])
        #expect(failures.first?.reason == L10n.t("hud.workingFolder.missing.title"))
    }

    @MainActor @Test func eventSequenceKeepsWaitingAlertButNeverEmitsCompletedBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: preferences)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "queued", summary: "Queued"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Started"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.extensionUiRequest())))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Done"))))

        #expect(viewModel.sessions.first?.status == .completed)
        #expect(viewModel.sessions.first?.lastSummary == "Done")
        #expect(notifications.delivered.map(\.title).contains(L10n.t("notif.session.waiting.title")))
        #expect(!notifications.delivered.map(\.title).contains(L10n.t("notif.session.completed.title")))
    }

    @MainActor @Test func slimTodoStateUpdatesApplyAndClearWithoutReplacingSession() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 1))))
        #expect(viewModel.sessions.first?.todoState?.tasks.first?.activeForm == "Implementing HUD")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 2, cleared: true))))
        #expect(viewModel.sessions.first?.todoState == nil)
    }

    @MainActor @Test func todoExpansionPersistsPerSessionAndCollapsesOnceWhenWorkCompletes() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 1))))

        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: false))
        viewModel.setTodoProgressExpanded(false, sessionID: "session-1")
        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: false))
        viewModel.setTodoProgressExpanded(true, sessionID: "session-1")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 2, taskStatus: "completed"))))
        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: true))

        viewModel.setTodoProgressExpanded(true, sessionID: "session-1")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 3, taskStatus: "completed"))))
        #expect(viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: true))
    }

    @MainActor @Test func todoExpansionRemainsCollapsedWhenTodoRestartsAfterCompletion() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 1))))

        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: false))
        viewModel.setTodoProgressExpanded(false, sessionID: "session-1")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 2, taskStatus: "completed"))))

        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: true))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 3, taskStatus: "in_progress"))))

        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: false))
    }

    @MainActor @Test func todoExpansionDefaultsCompletedWorkToCollapsedAndClearsWithTodoState() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 1, taskStatus: "completed"))))

        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: true))
        viewModel.setTodoProgressExpanded(true, sessionID: "session-1")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 2, cleared: true))))

        #expect(!viewModel.isTodoProgressExpanded(sessionID: "session-1", isComplete: true))
    }

    /// Cancellation-then-resume regression test. Reducer-direct: the legacy
    /// emit-based pilot was removed after Phase 3 once every other test was
    /// migrated and the dedicated transport smoke (`transportForwards...`)
    /// took over responsibility for proving `client.events` reaches `apply`.
    @MainActor @Test func cancelledSessionAcceptsRunningUpdateAfterSteeringResume() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "cancelled", summary: "Cancelled"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Steering message sent", updatedAt: "2026-05-01T00:00:10.000Z"))))

        #expect(viewModel.sessions.first?.status == .running)
        #expect(viewModel.sessions.first?.lastSummary == "Steering message sent")
    }

    // MARK: - Transport adapter integration smoke
    //
    // The bulk of this suite drives `viewModel.apply(...)` directly so reducer
    // tests do not depend on the AsyncStream transport. These two tests are the
    // explicit safety net: they prove that the production glue
    // (`viewModel.start()` → `for await event in client.events` → `apply`,
    // plus the `Task { client.connect() }` lifecycle) still forwards stream
    // events into the same reducer the migrated tests exercise. If this layer
    // regresses (e.g. someone changes the event loop or drops `.connected`
    // handling), the reducer-direct tests would stay green; these smoke tests
    // are what flags it.

    @Test func transportForwardsStreamEventsIntoReducer() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "transport-1", title: "Streamed", status: "running"))))

        try await wait { viewModel.sessions.first?.id == "transport-1" }
        #expect(viewModel.sessions.first?.id == "transport-1")
        #expect(viewModel.sessions.first?.status == .running)
    }

    @Test func transportConnectArmsInitialSnapshotLoader() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        var reconnects = 0
        let reconnectObserver = viewModel.autocompleteEvents.sink { if $0 == .reconnected { reconnects += 1 } }
        defer { reconnectObserver.cancel() }
        viewModel.start()

        // start() schedules `Task { await client.connect() }`, and our fake
        // connect emits `.connected`. The reducer arms the initial snapshot
        // loader; the router's capability registration drives the daemon's
        // projection bootstrap, so the view model sends no session list request.
        try await wait { reconnects == 1 }
        #expect(viewModel.isLoadingInitialSessionSnapshot)
        #expect(client.sentCommands.isEmpty)

        // Once an (empty) snapshot lands the loader flips off via the same
        // reducer path that the unit tests verify directly.
        client.emit(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await wait { viewModel.isLoadingInitialSessionSnapshot == false }
        #expect(viewModel.isLoadingInitialSessionSnapshot == false)

        // A second .connected (daemon reconnect after an empty snapshot) must
        // flip the loader back on so the dock does not think it is already
        // loaded. Without this step the test would pass even if .connected
        // stopped arming the loader, because the flag defaults to true on init.
        client.emit(.connected)
        try await wait { reconnects == 2 }
        #expect(viewModel.isLoadingInitialSessionSnapshot)
    }

    @MainActor @Test func sessionsRemainOrderedByCreationTimeAcrossStatusChanges() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "completed", title: "Completed", status: "completed", createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:30.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "running", title: "Running", status: "running", createdAt: "2026-05-01T00:00:20.000Z", updatedAt: "2026-05-01T00:00:00.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "waiting", title: "Waiting", status: "waiting_for_input", createdAt: "2026-05-01T00:00:10.000Z", updatedAt: "2026-05-01T00:00:40.000Z"))))
        // v2 hydrates one snapshot per session and orders the dock once, at the
        // bootstrap membership cutover.
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        #expect(viewModel.sessions.map(\.id) == ["running", "waiting", "completed"])
        #expect(viewModel.sessions.contains { $0.id == "completed" && $0.status == .completed })
    }

    @MainActor @Test func dockSessionProjectionExcludesConversationDetailsAndIncludesDockPresentation() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        let baselineCard = try #require(viewModel.sessions.first)
        let baseline = PickyHUDDockSession(session: baselineCard)

        var detailsChanged = baselineCard
        detailsChanged.tools = [PickyToolActivity(toolCallId: "tool-2", name: "bash", status: "running", preview: "building", startedAt: nil, endedAt: nil)]
        detailsChanged.logPreview = "building"
        detailsChanged.messages = [.fixture(id: "message-1", kind: .agentText, text: "details")]
        // The hover preview refreshes Git only on 20-second timestamp buckets;
        // detail updates inside the same bucket remain dock-snapshot-neutral.
        let bucketStart = (baselineCard.updatedAt.timeIntervalSince1970 / 20).rounded(.down) * 20
        detailsChanged.updatedAt = Date(timeIntervalSince1970: bucketStart + 10)
        #expect(PickyHUDDockSession(session: detailsChanged) == baseline)

        var titleChanged = baselineCard
        titleChanged.title = "Renamed"
        #expect(PickyHUDDockSession(session: titleChanged) != baseline)
        var cwdChanged = baselineCard
        cwdChanged.cwd = "/tmp/other"
        #expect(PickyHUDDockSession(session: cwdChanged) != baseline)
        var statusChanged = baselineCard
        statusChanged.status = .completed
        #expect(PickyHUDDockSession(session: statusChanged) != baseline)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionTodoStateUpdated(seq: 1))))
        let todoCard = try #require(viewModel.sessions.first)
        #expect(PickyHUDDockSession(session: todoCard) != baseline)
    }

    @MainActor @Test func toolOnlyEventChangesFullSessionWithoutPublishingDockSnapshot() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        viewModel.flushDockStateForTesting()
        let baseline = viewModel.dockState.snapshot
        var publishedSnapshots: [PickyHUDDockSnapshot] = []
        let cancellable = viewModel.dockState.$snapshot.dropFirst().sink { publishedSnapshots.append($0) }

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.tool(sessionId: "session-1", toolCallId: "tool-1", name: "bash", status: "running", preview: "pnpm test"))))
        viewModel.flushDockStateForTesting()

        #expect(viewModel.sessions.first?.tools.count == 1)
        #expect(viewModel.dockState.snapshot == baseline)
        #expect(publishedSnapshots.isEmpty)
        _ = cancellable
    }

    @MainActor @Test func statusTransitionPublishesOneCompleteDockSnapshot() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        viewModel.flushDockStateForTesting()
        var publishedSnapshots: [PickyHUDDockSnapshot] = []
        let cancellable = viewModel.dockState.$snapshot.dropFirst().sink { publishedSnapshots.append($0) }

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Done"))))
        viewModel.flushDockStateForTesting()

        #expect(publishedSnapshots.count == 1)
        #expect(publishedSnapshots.allSatisfy { $0.activeSessions.contains(where: { $0.id == "session-1" }) })
        #expect(viewModel.dockState.snapshot.activeSessions.first?.status == .completed)
        _ = cancellable
    }

    @MainActor @Test func orderedOpenRequestsPublishWithoutCoalescing() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        var publishedRequests: [PickyHUDOpenSessionRequest] = []
        let cancellable = viewModel.dockState.$snapshot
            .dropFirst()
            .compactMap(\.openSessionRequest)
            .sink { publishedRequests.append($0) }

        viewModel.requestOpenSession(sessionID: "first")
        viewModel.requestOpenSession(sessionID: "second")

        #expect(publishedRequests.map(\.sessionID) == ["first", "second"])
        _ = cancellable
    }

    @MainActor @Test func aHostLayoutChangePublishesTheDockSnapshotOnce() {
        let host = DockHostDouble(layout: PickyDockLayout(entries: [.session(id: "a")]))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        host.attach(viewModel)
        host.connect()
        var publishedSnapshots: [PickyHUDDockSnapshot] = []
        let cancellable = viewModel.dockState.$snapshot.dropFirst().sink { publishedSnapshots.append($0) }

        host.publish(PickyDockLayout(entries: [.session(id: "a"), .group(PickyDockGroup(id: "g", name: "Active", memberSessionIDs: []))]))

        #expect(viewModel.dockState.snapshot.dockLayout == viewModel.dockLayout)
        #expect(viewModel.dockState.snapshot.dockLayout.testShape == ["a", "g[]"])
        #expect(publishedSnapshots.count == 1)
        _ = cancellable
    }

    @MainActor @Test func archivingArmedSessionPublishesOnlyFinalDockSnapshot() {
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: FakeArchiveStore(),
            manualOrderStore: FakeManualOrderStore()
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        viewModel.flushDockStateForTesting()
        viewModel.armScreenContextTarget(sessionID: "session-1", sticky: true)
        var publishedSnapshots: [PickyHUDDockSnapshot] = []
        let cancellable = viewModel.dockState.$snapshot.dropFirst().sink { publishedSnapshots.append($0) }

        viewModel.archive(sessionID: "session-1")
        // Archiving leaves the layout alone (the Host keeps the Pickle's slot), so the one snapshot is the coalesced one
        // the next main-queue turn publishes.
        viewModel.flushDockStateForTesting()

        #expect(publishedSnapshots.count == 1)
        #expect(publishedSnapshots.first?.activeSessions.isEmpty == true)
        #expect(publishedSnapshots.first?.screenContextTargetSessionID == nil)
        #expect(publishedSnapshots.first?.screenContextTargetSticky == false)
        _ = cancellable
    }

    @MainActor @Test func toolEventsCorrelateByToolCallId() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated())))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.tool(sessionId: "session-1", toolCallId: "tool-1", name: "bash", status: "running", preview: "pnpm test"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.tool(sessionId: "session-1", toolCallId: "tool-1", name: "bash", status: "succeeded", preview: "passed"))))

        let tools = viewModel.sessions.first?.tools ?? []
        #expect(tools.count == 1)
        #expect(tools.first?.status == "succeeded")
        #expect(tools.first?.preview == "passed")
        #expect(tools.first?.riskLevel == .elevated)
    }

    @Test func runtimeModelSelectionSurfacesCorrelatedDaemonRejection() async throws {
        let client = FakePickyAgentClient()
        client.sendAwaitingErrorResult = PickyErrorEvent(
            code: "runtime_rejected",
            message: "Model is not available in this session",
            commandId: "cmd-runtime-model"
        )
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        await #expect(throws: PickyRewindTargetRequestError.daemonError("Model is not available in this session")) {
            try await viewModel.setSessionModel(sessionID: "session-1", provider: "openai-codex", modelID: "gpt-5.5")
        }
        #expect(client.sentCommands.last?.type == .setSessionModel)
    }

    @MainActor @Test func runtimeControlCommandsRequirePositiveDaemonAcknowledgements() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        try await viewModel.setSessionModel(sessionID: "session-1", provider: "openai-codex", modelID: "gpt-5.5")
        try await viewModel.setSessionThinkingLevel(sessionID: "session-1", thinkingLevel: .high)
        try await viewModel.cycleThinkingLevel(sessionID: "session-1")
        try await viewModel.cycleModel(sessionID: "session-1", direction: .backward)

        #expect(client.sentCommands.suffix(4).map(\.type) == [
            .setSessionModel,
            .setSessionThinkingLevel,
            .cycleSessionThinkingLevel,
            .cycleSessionModel,
        ])
        #expect(client.acknowledgementRequirements.suffix(4) == [true, true, true, true])
    }

    @MainActor @Test func stopButtonDispatchesAbortCommandAndUpdatesState() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        try await viewModel.abort(sessionID: "session-1")

        let abortCommand = try #require(client.sentCommands.first { $0.type == .abort })
        #expect(abortCommand.sessionId == "session-1")
        #expect(viewModel.sessions.first?.status == .cancelled)
    }

    @MainActor @Test func stopWithBackgroundTasksOffersResponseOnlyStopThatKeepsTasksRunning() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        let activeWork = #"{"tracking":"ready","activeRootCount":2,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":1,"canReleaseRuntime":false}"#
        let responding = #"{"cycleId":"cycle-1","runtimeInstanceId":"runtime-1","phase":"responding","controlGeneration":0}"#
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "async-session", status: "running", asyncWorkSummaryJSON: activeWork, agentCycleJSON: responding
        ))))

        #expect(viewModel.stopChoice(sessionID: "async-session") == .responseOrAll)

        try await viewModel.abortRestoringQueuedInputs(sessionID: "async-session", scope: .response)

        let abortCommand = try #require(client.sentCommands.last)
        #expect(abortCommand.type == .abort)
        #expect(abortCommand.sessionId == "async-session")
        let wire = try #require(String(data: JSONEncoder().encode(abortCommand), encoding: .utf8))
        #expect(wire.contains(#""scope":"response""#))
        // Background tasks keep the Pickle running; only the daemon may settle its status.
        #expect(viewModel.sessions.first?.status == .running)
    }

    @MainActor @Test func stopChoiceAsksBeforeStoppingBackgroundTasksAndSkipsAskingWithoutThem() {
        #expect(PickyComposerStopPolicy.choice(activeBackgroundTaskCount: 0, agentPhase: .responding) == .immediate)
        #expect(PickyComposerStopPolicy.choice(activeBackgroundTaskCount: 1, agentPhase: .responding) == .responseOrAll)
        #expect(PickyComposerStopPolicy.choice(activeBackgroundTaskCount: 1, agentPhase: .compacting) == .responseOrAll)
        #expect(PickyComposerStopPolicy.choice(activeBackgroundTaskCount: 1, agentPhase: .settled) == .backgroundOnly)
        #expect(PickyComposerStopPolicy.choice(activeBackgroundTaskCount: 1, agentPhase: nil) == .backgroundOnly)
    }

    @MainActor @Test func extensionUiAnswersEmitConfirmValueAndCancellationCommands() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "waiting_for_input"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.extensionUiRequest())))

        try await viewModel.answerExtensionUi(sessionID: "session-1", requestID: "ui-1", value: .bool(true))
        try await viewModel.cancelExtensionUi(sessionID: "session-1", requestID: "ui-2")

        let answers = client.sentCommands.filter { $0.type == .answerExtensionUi }
        #expect(answers.first?.sessionId == "session-1")
        #expect(answers.first?.requestId == "ui-1")
        #expect(answers.first?.value == .bool(true))
        #expect(answers.last?.requestId == "ui-2")
        #expect(answers.last?.value == .object(["cancelled": .bool(true)]))
        #expect(client.acknowledgementRequirements == [true, true])
    }

    @MainActor @Test func rejectedExtensionUiAnswerKeepsQuestionAvailableForRetry() async throws {
        let client = FakePickyAgentClient()
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "bad_message", message: "Request no longer available", commandId: nil)
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "waiting_for_input"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.askUserQuestionRequest())))

        do {
            try await viewModel.answerExtensionUi(sessionID: "session-1", requestID: "ui-form", value: .object(["value": .string("reply")]))
            Issue.record("A rejected answer must not be treated as accepted")
        } catch {
            #expect(error.localizedDescription.contains("Request no longer available"))
        }
        #expect(client.acknowledgementRequirements == [true])
        #expect(viewModel.sessions.first?.pendingExtensionUiRequest?.id == "ui-form")
        #expect(viewModel.sessions.first?.status == .waiting_for_input)
    }

    @MainActor @Test func sessionRewoundRestoresComposerDraftAndMessageRemovedDropsBubbles() throws {
        let draftStore = FakeComposerDraftStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "rewind-session", messageId: "message-1", text: "keep", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "rewind-session", messageId: "message-2", text: "remove", seq: 2))))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageRemoved(sessionId: "rewind-session", messageId: "message-2", seq: 3))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(sessionId: "rewind-session", editorText: "다시 질문할 내용", removedIds: ["message-2"]))))

        let card = try #require(viewModel.sessions.first { $0.id == "rewind-session" })
        #expect(card.messages.map(\.id) == ["message-1"])
        let draftRequest = try #require(viewModel.composerDraftRequest(for: "rewind-session"))
        #expect(draftRequest.text == "다시 질문할 내용")
        #expect(viewModel.composerDraftRequestsBySessionID["rewind-session"] == draftRequest)
        #expect(viewModel.persistedComposerDraft(for: "rewind-session") == "다시 질문할 내용")
        #expect(draftStore.drafts["rewind-session"] == "다시 질문할 내용")
    }

    @MainActor @Test func aMessageThatGoesBackToTheInputBoxJoinsWhatTheUserWasAlreadyWriting() throws {
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: FakeComposerDraftStore()
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.updateComposerDraft("이미 쓰던 글", sessionID: "rewind-session")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: "되돌린 질문", removedIds: ["m-2", "m-3"], removedMessageCount: 1, undoAvailable: true
        ))))

        #expect(viewModel.persistedComposerDraft(for: "rewind-session") == "이미 쓰던 글\n\n되돌린 질문")
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == PickyRewindUndoNotice(removedMessageCount: 1, insertedEditorText: "되돌린 질문"))
    }

    @MainActor @Test func rewindingToAnAnswerOffersUndoLeavesTheInputBoxAloneAndUndoTakesBackWhatWasInserted() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), composerDraftStore: FakeComposerDraftStore())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.updateComposerDraft("초안", sessionID: "rewind-session")

        // Keeping up to an answer returns no text, so the draft stays exactly as it was.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: nil, removedIds: ["m-2"], removedMessageCount: 3, undoAvailable: true
        ))))
        #expect(viewModel.persistedComposerDraft(for: "rewind-session") == "초안")
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == PickyRewindUndoNotice(removedMessageCount: 3, insertedEditorText: nil))

        // A later rewind that returns a message replaces the notice; undoing it removes only that text.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: "돌아온 메시지", removedIds: [], removedMessageCount: 1, undoAvailable: true
        ))))
        #expect(viewModel.persistedComposerDraft(for: "rewind-session") == "초안\n\n돌아온 메시지")

        await viewModel.undoRewind(sessionID: "rewind-session")
        #expect(client.sentCommands.last?.type == .undoRewind)
        #expect(client.sentCommands.last?.sessionId == "rewind-session")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewindUndone(sessionId: "rewind-session", restoredIds: ["m-2"]))))
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == nil)
        #expect(viewModel.persistedComposerDraft(for: "rewind-session") == "초안")
    }

    @MainActor @Test func undoStaysOutOfTheUsersTypingWhenTheyEditedTheReturnedText() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(), composerDraftStore: FakeComposerDraftStore())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: "돌아온 메시지", removedIds: [], removedMessageCount: 1, undoAvailable: true
        ))))
        viewModel.updateComposerDraft("돌아온 메시지를 고쳐 쓴 글", sessionID: "rewind-session")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewindUndone(sessionId: "rewind-session", restoredIds: ["m-2"]))))

        #expect(viewModel.persistedComposerDraft(for: "rewind-session") == "돌아온 메시지를 고쳐 쓴 글")
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == nil)
    }

    @MainActor @Test func sendingAMessageEndsTheChanceToUndoTheRewind() async throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(), composerDraftStore: FakeComposerDraftStore())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: nil, removedIds: [], removedMessageCount: 1, undoAvailable: true
        ))))
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") != nil)

        try await viewModel.followUp(text: "새 요청", sessionID: "rewind-session")

        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == nil)
    }

    /// Voice, the CLI, the phone, and Telegram send without going through the card's input box: the row must still go
    /// once their message reaches the conversation, because the daemon refuses the undo from then on.
    @MainActor @Test func aMessageSentFromAnywhereElseEndsTheChanceToUndoTheRewind() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(), composerDraftStore: FakeComposerDraftStore())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageOfKindAppended(sessionId: "rewind-session", messageId: "u1", text: "첫 질문", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "rewind-session", messageId: "a1", text: "첫 답", seq: 2))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageOfKindAppended(sessionId: "rewind-session", messageId: "u2", text: "둘째 질문", seq: 3))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageRemoved(sessionId: "rewind-session", messageId: "u2", seq: 4))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: nil, removedIds: ["u2"], removedMessageCount: 1, undoAvailable: true
        ))))
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") != nil)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageOfKindAppended(sessionId: "rewind-session", messageId: "u3", text: "음성으로 보낸 요청", seq: 5))))

        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == nil)
    }

    /// Until something new reaches the conversation the row stays, even when the removal (or the stopped turn's
    /// thinking leaving) reaches the card only after `sessionRewound`, and an undo whose restored messages arrive
    /// before its confirmation still takes its text back.
    @MainActor @Test func theRowStaysUntilTheConversationMovesOnAndUndoStillWorks() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), composerDraftStore: FakeComposerDraftStore())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageOfKindAppended(sessionId: "rewind-session", messageId: "u1", text: "첫 질문", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "rewind-session", messageId: "a1", text: "첫 답", seq: 2))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageOfKindAppended(sessionId: "rewind-session", messageId: "u2", text: "고칠 질문", seq: 3))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "rewind-session", messageId: "a2", text: "둘째 답", seq: 4))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageOfKindAppended(
            sessionId: "rewind-session", messageId: "t1", text: "생각 중", seq: 5, kind: "agent_thinking"
        ))))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: "고칠 질문", removedIds: ["u2", "a2"], removedMessageCount: 1, undoAvailable: true
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageRemoved(sessionId: "rewind-session", messageId: "t1", seq: 6))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageRemoved(sessionId: "rewind-session", messageId: "u2", seq: 7))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageRemoved(sessionId: "rewind-session", messageId: "a2", seq: 8))))
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == PickyRewindUndoNotice(removedMessageCount: 1, insertedEditorText: "고칠 질문"))

        await viewModel.undoRewind(sessionID: "rewind-session")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageOfKindAppended(sessionId: "rewind-session", messageId: "u2", text: "고칠 질문", seq: 9))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "rewind-session", messageId: "a2", text: "둘째 답", seq: 10))))
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") != nil)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewindUndone(sessionId: "rewind-session", restoredIds: ["u2", "a2"]))))
        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == nil)
        #expect(viewModel.persistedComposerDraft(for: "rewind-session") == "")
    }

    @MainActor @Test func aRewindWithoutAnUndoLeavesNoNotice() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(), composerDraftStore: FakeComposerDraftStore())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: nil, removedIds: [], removedMessageCount: 1, undoAvailable: true
        ))))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(sessionId: "rewind-session", editorText: nil, removedIds: [], removedMessageCount: 1, undoAvailable: false))))

        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == nil)
    }

    @MainActor @Test func aRefusedUndoHidesTheOfferAndReportsTheFailure() async throws {
        let client = FakePickyAgentClient()
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "bad_message", message: "This rewind can no longer be undone", commandId: nil)
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), composerDraftStore: FakeComposerDraftStore())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "rewind-session", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionRewound(
            sessionId: "rewind-session", editorText: nil, removedIds: [], removedMessageCount: 1, undoAvailable: true
        ))))
        var failures: [PickySessionActionFailure] = []
        let subscription = viewModel.actionFailures.sink { failures.append($0) }
        defer { subscription.cancel() }

        await viewModel.undoRewind(sessionID: "rewind-session")

        #expect(viewModel.rewindUndo.notice(for: "rewind-session") == nil)
        #expect(failures.map(\.action) == [.undoRewind])
        #expect(failures.first?.reason == "This rewind can no longer be undone")
    }

    @MainActor @Test func setEditorTextRequestPrimesAndPersistsComposerDraftWithoutWaitingState() throws {
        let draftStore = FakeComposerDraftStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Started"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.setEditorTextRequest(text: "review comments"))))

        let draftRequest = try #require(viewModel.composerDraftRequest(for: "session-1"))
        #expect(draftRequest.text == "review comments")
        #expect(viewModel.composerDraftRequestsBySessionID["session-1"] == draftRequest)
        #expect(viewModel.persistedComposerDraft(for: "session-1") == "review comments")
        #expect(draftStore.drafts["session-1"] == "review comments")
        #expect(viewModel.sessions.first?.status == .running)
        #expect(viewModel.sessions.first?.pendingExtensionUiRequest == nil)

        viewModel.consumeComposerDraftRequest(sessionID: "session-1", requestID: draftRequest.id)
        #expect(viewModel.composerDraftRequest(for: "session-1") == nil)
        #expect(viewModel.composerDraftRequestsBySessionID["session-1"] == nil)
    }

    @Test func appendComposerDraftTextPreservesExistingDraftAndCreatesRequest() async throws {
        let client = FakePickyAgentClient()
        let draftStore = FakeComposerDraftStore()
        draftStore.drafts["session-1"] = "기존 메모"
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )

        viewModel.appendComposerDraftText("/tmp/picky/shot-1.jpg\n이거 보여?", sessionID: "session-1")

        let expected = "기존 메모\n\n/tmp/picky/shot-1.jpg\n이거 보여?"
        let draftRequest = try #require(viewModel.composerDraftRequest(for: "session-1"))
        #expect(draftRequest.text == expected)
        #expect(viewModel.composerDraftRequestsBySessionID["session-1"] == draftRequest)
        #expect(viewModel.persistedComposerDraft(for: "session-1") == expected)
        #expect(draftStore.drafts["session-1"] == expected)
    }

    @Test func replaceComposerDraftTextOverwritesDraftAndCreatesRequest() async throws {
        let client = FakePickyAgentClient()
        let draftStore = FakeComposerDraftStore()
        draftStore.drafts["session-1"] = "old draft"
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )

        viewModel.replaceComposerDraftText("  revised message  ", sessionID: "session-1")

        let draftRequest = try #require(viewModel.composerDraftRequest(for: "session-1"))
        #expect(draftRequest.text == "revised message")
        #expect(viewModel.composerDraftRequestsBySessionID["session-1"] == draftRequest)
        #expect(viewModel.persistedComposerDraft(for: "session-1") == "revised message")
        #expect(draftStore.drafts["session-1"] == "revised message")
    }

    @MainActor @Test func screenAttachedQueuedInputsCannotRestoreOrClearThroughRestorePath() async throws {
        let client = FakePickyAgentClient()
        let draftStore = FakeComposerDraftStore()
        draftStore.drafts["queue-screen-session"] = "existing draft"
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "queue-screen-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(
            sessionId: "queue-screen-session",
            steering: [],
            followUp: [EventJSON.QueueItem("inspect this", attachedImagesCount: 2)],
            seq: 1
        ))))

        #expect(viewModel.restoreQueuedInputsToComposerDraft(sessionID: "queue-screen-session") == false)
        #expect(viewModel.persistedComposerDraft(for: "queue-screen-session") == "existing draft")
        #expect(viewModel.composerDraftRequest(for: "queue-screen-session") == nil)

        var restoreError: Error?
        do {
            try await viewModel.clearQueueRestoringQueuedInputs(sessionID: "queue-screen-session", kind: .all)
        } catch {
            restoreError = error
        }

        #expect(restoreError as? PickyQueuedInputRestoreError == .blockedByScreenContext(attachedImagesCount: 2))
        #expect(restoreError?.localizedDescription == L10n.t("hud.queue.restore.blockedByScreenContext.error", Int64(2)))
        #expect(client.sentCommands.isEmpty)
    }

    @MainActor @Test func clearOnlyStillDiscardsAQueueThatHoldsScreenContext() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter()
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "clear-screen-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(
            sessionId: "clear-screen-session",
            steering: [],
            followUp: [EventJSON.QueueItem("inspect this", attachedImagesCount: 2)],
            seq: 1
        ))))

        // Restore is blocked for screen-attached queues, but the explicitly destructive Clear must
        // stay available so the user can always discard pending work.
        try await viewModel.clearQueue(sessionID: "clear-screen-session", kind: .all)

        let command = try #require(client.sentCommands.last)
        #expect(command.type == .clearQueue)
        #expect(command.sessionId == "clear-screen-session")
    }

    @MainActor @Test func scopedRestoreIsBlockedWhenAnotherQueueKindHoldsScreenContext() async throws {
        let client = FakePickyAgentClient()
        let draftStore = FakeComposerDraftStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "mixed-queue-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(
            sessionId: "mixed-queue-session",
            steering: ["plain steer"],
            followUp: [EventJSON.QueueItem("inspect this", attachedImagesCount: 2)],
            seq: 1
        ))))

        var restoreError: Error?
        do {
            try await viewModel.clearQueueRestoringQueuedInputs(sessionID: "mixed-queue-session", kind: .steering)
        } catch {
            restoreError = error
        }

        // The daemon clears every queue kind, so a text-only steering restore must not discard the
        // image-bearing follow-up.
        #expect(restoreError as? PickyQueuedInputRestoreError == .blockedByScreenContext(attachedImagesCount: 2))
        #expect(client.sentCommands.isEmpty)
        #expect(viewModel.persistedComposerDraft(for: "mixed-queue-session").isEmpty)
    }

    @MainActor @Test func clearQueueRestoringQueuedInputsPublishesDraftForMountedComposerBeforeClearCommand() async throws {
        let client = FakePickyAgentClient()
        let draftStore = FakeComposerDraftStore()
        draftStore.drafts["queue-session"] = "existing draft"
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "queue-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "queue-session", steering: [], followUp: ["queued follow-up"], steeringMode: nil, followUpMode: nil, seq: 1))))
        var publishedRequests: [PickyComposerDraftRequest?] = []
        let commands: any PickySessionCommands = viewModel
        let cancellable = commands.composerDraftRequestPublisher(for: "queue-session")
            .sink { publishedRequests.append($0) }

        try await viewModel.clearQueueRestoringQueuedInputs(sessionID: "queue-session", kind: .all)

        let draftRequest = try #require(viewModel.composerDraftRequest(for: "queue-session"))
        #expect(draftRequest.text == "existing draft\n\nqueued follow-up")
        #expect(publishedRequests.last == draftRequest)
        #expect(viewModel.persistedComposerDraft(for: "queue-session") == "existing draft\n\nqueued follow-up")
        let clearCommand = try #require(client.sentCommands.last)
        #expect(clearCommand.type == .clearQueue)
        #expect(clearCommand.sessionId == "queue-session")
        #expect(clearCommand.kind == .all)

        let emissionCountBeforeConsumption = publishedRequests.count
        viewModel.consumeComposerDraftRequest(sessionID: "queue-session", requestID: draftRequest.id)
        #expect(publishedRequests.count == emissionCountBeforeConsumption + 1)
        #expect(publishedRequests[publishedRequests.index(before: publishedRequests.endIndex)] == nil)
        _ = cancellable
    }

    @MainActor @Test func stopWithQueuedWordsLeavesTheDraftAloneAndLeavesTheQueueToTheStop() async throws {
        let client = FakePickyAgentClient()
        let draftStore = FakeComposerDraftStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "running-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "running-session", steering: ["queued steer"], followUp: [], steeringMode: nil, followUpMode: nil, seq: 1))))

        try await viewModel.abortRestoringQueuedInputs(sessionID: "running-session")

        // agentd's stop holds the queue in the scheduled list; the app judging its own view put words in the draft that the
        // stop also held, or none when that view was stale.
        #expect(viewModel.composerDraftRequest(for: "running-session") == nil)
        #expect(viewModel.persistedComposerDraft(for: "running-session").isEmpty)
        #expect(client.sentCommands.map(\.type) == [.abort])
        #expect(client.sentCommands.last?.sessionId == "running-session")
        #expect(viewModel.sessions.first?.status == .cancelled)
    }

    // Report (0.23.20): a steer with one screen capture waited, the stop came, and only its 17 characters came back as a draft.
    @MainActor @Test func stopWithAQueuedScreenCaptureLeavesTheDraftAloneAndListsTheHeldMessageWithItsImage() async throws {
        let client = FakePickyAgentClient()
        let attachmentStore = FakeComposerAttachmentDraftStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerAttachmentDraftStore: attachmentStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "abort-screen-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(
            sessionId: "abort-screen-session",
            steering: [EventJSON.QueueItem("inspect this", attachedImagesCount: 1)],
            followUp: [],
            seq: 1
        ))))

        try await viewModel.abortRestoringQueuedInputs(sessionID: "abort-screen-session")

        // The words do not go to the composer alone: agentd's stop holds the message with its image.
        #expect(viewModel.persistedComposerDraft(for: "abort-screen-session").isEmpty)
        #expect(viewModel.composerDraftRequest(for: "abort-screen-session") == nil)
        #expect(attachmentStore.attachments["abort-screen-session"] == nil)
        #expect(client.sentCommands.map(\.type) == [.abort])

        // What agentd publishes after that stop reaches the composer's scheduled list.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(
            sessionId: "abort-screen-session",
            steering: [],
            followUp: [],
            heldInputsJSON: #"[{"id":"held-1","kind":"steering","text":"inspect this","enqueuedAt":"2026-05-01T00:00:03.000Z","heldAt":"2026-05-01T00:00:04.000Z","attachedImagesCount":1}]"#,
            seq: 2
        ))))
        let card = try #require(viewModel.sessions.first { $0.id == "abort-screen-session" })
        #expect(card.heldInputs.map(\.id) == ["held-1"])
        let presentation = PickyScheduledMessagesPresentation.composer(
            PickyConversationComposerProjection(card: card),
            optimisticFollowUps: []
        )
        #expect(presentation.groups.first?.title == L10n.t("hud.scheduled.group.held"))
        #expect(presentation.rows.map(\.kind) == [.held])
        #expect(presentation.rows.first?.text == "inspect this")
        #expect(presentation.rows.first?.meta == L10n.t("hud.scheduled.row.images", Int64(1)))
        #expect(presentation.summaryText == L10n.t("hud.scheduled.summary.held", Int64(1)))
    }

    @Test func clearComposerDraftRemovesPersistedDraftAttachmentsAndRequestForSubmittedSession() async throws {
        let draftStore = FakeComposerDraftStore()
        let attachmentStore = FakeComposerAttachmentDraftStore()
        draftStore.drafts = ["session-1": "submitted draft", "session-2": "keep draft"]
        attachmentStore.attachments = ["session-1": ["/tmp/submitted.png"], "session-2": ["/tmp/keep.png"]]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore,
            composerAttachmentDraftStore: attachmentStore
        )
        viewModel.replaceComposerDraftText("submitted draft", sessionID: "session-1")
        #expect(viewModel.composerDraftRequest(for: "session-1") != nil)
        #expect(viewModel.composerDraftRequestsBySessionID["session-1"] != nil)

        viewModel.clearComposerDraft(sessionID: "session-1")

        #expect(viewModel.composerDraftRequest(for: "session-1") == nil)
        #expect(viewModel.composerDraftRequestsBySessionID["session-1"] == nil)
        #expect(draftStore.drafts["session-1"] == nil)
        #expect(draftStore.drafts["session-2"] == "keep draft")
        #expect(attachmentStore.attachments["session-1"] == nil)
        #expect(attachmentStore.attachments["session-2"] == ["/tmp/keep.png"])
    }

    @Test func copyMessageTextWritesOriginalTextToClipboard() {
        let clipboard = FakeClipboardWriter()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            clipboardWriter: clipboard
        )

        viewModel.copyMessageText("  keep surrounding whitespace  ")
        viewModel.copyMessageText("   \n")

        #expect(clipboard.copied == ["  keep surrounding whitespace  "])
    }

    @MainActor @Test func emptyBootstrapCompletionDoesNotPrunePersistedComposerDrafts() {
        let draftStore = FakeComposerDraftStore()
        let attachmentStore = FakeComposerAttachmentDraftStore()
        draftStore.drafts = ["session-1": "keep me"]
        attachmentStore.attachments = ["session-1": ["/tmp/keep.png"]]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore,
            composerAttachmentDraftStore: attachmentStore
        )

        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        #expect(draftStore.prunedKnownSessionIDs == nil)
        #expect(attachmentStore.prunedKnownSessionIDs == nil)
        #expect(draftStore.drafts == ["session-1": "keep me"])
        #expect(attachmentStore.attachments == ["session-1": ["/tmp/keep.png"]])
    }

    @MainActor @Test func bootstrapCompletionPrunesPersistedComposerDraftsForRemovedSessions() {
        let draftStore = FakeComposerDraftStore()
        draftStore.drafts = ["session-1": "keep me", "missing-session": "remove me"]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "session-1", status: "running"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: ["missing-session"]))

        #expect(draftStore.prunedKnownSessionIDs == ["session-1"])
        #expect(draftStore.drafts == ["session-1": "keep me"])
    }

    @MainActor @Test func bootstrapRetainsUnrefreshedSessionAndItsComposerDraftUntilMembershipDropsIt() throws {
        let draftStore = FakeComposerDraftStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-a", title: "A original", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-b", title: "B original", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-c", title: "C original", status: "running"))))
        draftStore.drafts["session-b"] = "keep this draft"

        // The daemon republishes A and C but cannot publish B this round. B stays
        // in the completion's membership, so the cutover must keep its card and
        // its unsent draft instead of treating the gap as a deletion.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "session-a",
            title: "A refreshed",
            status: "completed",
            updatedAt: "2026-05-01T00:00:10.000Z"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "session-c",
            title: "C refreshed",
            status: "completed",
            updatedAt: "2026-05-01T00:00:10.000Z"
        ))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        let cardsAfterPartial = viewModel.sessions + viewModel.archivedSessions
        #expect(Set(cardsAfterPartial.map(\.id)) == ["session-a", "session-b", "session-c"])
        #expect(cardsAfterPartial.first(where: { $0.id == "session-a" })?.title == "A refreshed")
        #expect(cardsAfterPartial.first(where: { $0.id == "session-b" })?.title == "B original")
        #expect(cardsAfterPartial.first(where: { $0.id == "session-c" })?.title == "C refreshed")
        #expect(draftStore.drafts["session-b"] == "keep this draft")
        #expect(draftStore.prunedKnownSessionIDs == ["session-a", "session-b", "session-c"])

        // The next bootstrap drops B from membership, which is the only signal
        // that authorizes removing the card and its persisted draft.
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: ["session-b"]))

        let cardsAfterComplete = viewModel.sessions + viewModel.archivedSessions
        #expect(Set(cardsAfterComplete.map(\.id)) == ["session-a", "session-c"])
        #expect(draftStore.drafts["session-b"] == nil)
        #expect(draftStore.prunedKnownSessionIDs == ["session-a", "session-c"])
    }

    /// Another client deleted a session and the Host said so without closing this connection (before 2f it closed
    /// every other client, which bootstrapped again). The card and its draft go; the app's own bootstrap is not over,
    /// so the loading state stays and nothing is handed to the Host as if the membership were complete.
    @MainActor @Test func aSessionAnotherClientDeletedLeavesTheViewWithoutEndingTheInitialLoad() {
        let draftStore = FakeComposerDraftStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore
        )
        viewModel.apply(.connected)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-a", title: "A", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-b", title: "B", status: "running"))))
        draftStore.drafts["session-b"] = "unsent text"
        viewModel.select(sessionID: "session-b")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: sessionProjectionRemovedJSON(sessionID: "session-b"))))

        #expect(Set((viewModel.sessions + viewModel.archivedSessions).map(\.id)) == ["session-a"])
        #expect(draftStore.drafts["session-b"] == nil)
        #expect(viewModel.selectedSessionID != "session-b")
        #expect(viewModel.isLoadingInitialSessionSnapshot)
        // Telling the app about a session it never had changes nothing.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: sessionProjectionRemovedJSON(sessionID: "never-heard-of"))))
        #expect(Set((viewModel.sessions + viewModel.archivedSessions).map(\.id)) == ["session-a"])
    }

    @MainActor @Test func askUserQuestionRequestStoresQuestionsAndSendsCompositeAnswer() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "waiting_for_input"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.askUserQuestionRequest())))

        let request = try #require(viewModel.sessions.first?.pendingExtensionUiRequest)
        #expect(request.method == "askUserQuestion")
        #expect(request.questions?.map(\.type) == [.radio, .checkbox, .text])

        let value: JSONValue = .object(["value": .object(["scope": .string("project"), "items": .array([.string("rule")]), "note": .string("ok")])])
        try await viewModel.answerExtensionUi(sessionID: "session-1", requestID: "ui-form", value: value)

        let answer = try #require(client.sentCommands.last)
        #expect(answer.type == .answerExtensionUi)
        #expect(answer.requestId == "ui-form")
        #expect(answer.value == value)

        let card = try #require(viewModel.sessions.first)
        #expect(card.pendingExtensionUiRequest?.id == "ui-form", "Only the daemon's authoritative state clears a submitted question")
        #expect(card.lastRequestText == "Scope?: Project \u{00B7} Items?: Rule \u{00B7} Note: ok")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", updatedAt: "2026-05-01T00:00:02.000Z"))))
        #expect(viewModel.sessions.first?.pendingExtensionUiRequest == nil)
    }

    @MainActor @Test func sessionUpdateClearsPendingExtensionUiRequestWhenIncomingHasNone() throws {
        // Reproduces the askUserQuestion form sticking around after Submit: a stale sessionUpdated
        // that was queued by the daemon before it processed the answer arrives after Picky's local
        // clear and re-attaches the pending request. The daemon's subsequent post-answer
        // sessionUpdated carries an explicit `nil`, so the merge must trust it instead of falling
        // back to the just-resurrected existing value.
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithPending(status: "waiting_for_input"))))
        #expect(viewModel.sessions.first?.pendingExtensionUiRequest != nil)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Extension UI answered", updatedAt: "2026-05-01T00:00:05.000Z"))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.pendingExtensionUiRequest == nil)
        #expect(card.status == .running)
    }

    @MainActor @Test func sessionUpdateClearsThinkingPreviewWhenIncomingHasNone() throws {
        // Daemon explicitly drops `thinkingPreview` on terminal status and on extension UI answer
        // (runtime-event-handler.applyStatusEvent + supervisor.answerExtensionUi). The merge used
        // to fall back to the existing value whenever the incoming snapshot carried `nil`, so the
        // previous "Thinking: ..." stayed pinned to the card and would briefly resurface the next
        // time the session re-entered `.running` (e.g. after a follow-up).
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithThinking(status: "running", thinkingPreview: "deciding next step"))))
        #expect(viewModel.sessions.first?.thinkingPreview == "deciding next step")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Done", updatedAt: "2026-05-01T00:00:05.000Z"))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.thinkingPreview == nil)
        #expect(card.status == .completed)
    }

    @MainActor @Test func answerExtensionUiKeepsPriorRequestTextWhenUserCancels() async throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "waiting_for_input", lastRequest: "계속 진행해줘."))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.askUserQuestionRequest())))

        try await viewModel.cancelExtensionUi(sessionID: "session-1", requestID: "ui-form")

        let card = try #require(viewModel.sessions.first)
        #expect(card.pendingExtensionUiRequest?.id == "ui-form")
        #expect(card.lastRequestText == "계속 진행해줘.")
    }

    @MainActor @Test func repeatedCompletedProjectionUpdatesNeverEmitBanners() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: preferences)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Done"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Done again"))))

        #expect(notifications.delivered.filter { $0.identifier == "session-1:completed" }.isEmpty)
    }

    @MainActor @Test func laterCompletedProjectionGenerationNeverEmitsBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: preferences)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "First done"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Running again"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Second done", updatedAt: "2026-05-01T00:00:10.000Z"))))

        #expect(notifications.delivered.filter { $0.identifier == "session-1:completed" }.isEmpty)
    }

    @MainActor @Test func snapshotHydrationDoesNotNotifyHistoricalCompletedSessions() {
        let notifications = PickyNoopNotificationCenter()
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: PickyStubNotificationPreferences(notificationPreferences: .defaults))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(status: "completed", summary: "Already done"))))

        #expect(notifications.delivered.isEmpty)
    }

    @MainActor @Test func snapshotTransitionFromRunningToCompletedNeverEmitsBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: preferences)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(status: "completed", summary: "Done", updatedAt: "2026-05-01T00:00:10.000Z"))))

        #expect(!notifications.delivered.map(\.title).contains(L10n.t("notif.session.completed.title")))
    }

    @MainActor @Test func pinnedPickleSessionDoesNotDeliverCompletedNotification() {
        let notifications = PickyNoopNotificationCenter()
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: PickyStubNotificationPreferences(notificationPreferences: .defaults))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Pinned completed Pi session", pinned: true))))

        #expect(viewModel.sessions.first?.status == .completed)
        #expect(viewModel.sessions.first?.pinned == true)
        #expect(!notifications.delivered.map(\.title).contains(L10n.t("notif.session.completed.title")))
    }

    @MainActor @Test func notifyOnFailedToggleSuppressesFailureBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: false,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "failed", summary: "Boom"))))

        #expect(!notifications.delivered.map(\.title).contains(L10n.t("notif.session.failed.title")))
    }

    @MainActor @Test func notifyOnWaitingForInputToggleSuppressesPendingBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: false
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithPending(status: "waiting_for_input", summary: "Waiting"))))

        #expect(!notifications.delivered.map(\.title).contains(L10n.t("notif.session.waiting.title")))
    }

    @MainActor @Test func waitingForInputWithoutPendingRequestDoesNotDeliverBanner() {
        let notifications = PickyNoopNotificationCenter()
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: PickyStubNotificationPreferences(notificationPreferences: .defaults))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            title: "New Pickle · manual-project",
            status: "waiting_for_input",
            summary: "Ready for instructions"
        ))))

        #expect(viewModel.sessions.first?.status == .waiting_for_input)
        #expect(!notifications.delivered.map(\.title).contains(L10n.t("notif.session.waiting.title")))
    }

    @MainActor @Test func defaultNotificationPreferencesSuppressCompletedAndDeliverFailureAndPending() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        // A cold hydration snapshot only seeds terminal dedupe, so each session
        // has to be live before its notifying transition arrives.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Working"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "failure", status: "running", summary: "Working"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pending", status: "running", summary: "Working"))))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Done", updatedAt: "2026-05-01T00:00:05.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "failure", status: "failed", summary: "Boom", updatedAt: "2026-05-01T00:00:10.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithPending(id: "pending", status: "waiting_for_input", summary: "Waiting", updatedAt: "2026-05-01T00:00:20.000Z"))))

        let titles = notifications.delivered.map(\.title)
        #expect(!titles.contains(L10n.t("notif.session.completed.title")))
        #expect(titles.contains(L10n.t("notif.session.failed.title")))
        #expect(titles.contains(L10n.t("notif.session.waiting.title")))
    }

    /// Two Pickles live side by side: A is still running, B has just blocked on
    /// an askUserQuestion. The waiting notification must be addressed to B only —
    /// dock-side routing keys off the notification identifier (`<sessionID>:waiting:<requestID>`),
    /// so a regression that fires it for A would auto-open the wrong card.
    @MainActor @Test func multiSessionPendingBannerTargetsOnlyTheWaitingSession() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: preferences)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "running-pickle", title: "Running task", status: "running", summary: "Working"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "waiting-pickle", status: "running", summary: "Working"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithPending(id: "waiting-pickle", status: "waiting_for_input", summary: "Pick one", updatedAt: "2026-05-01T00:00:05.000Z"))))

        let waitingIdentifiers = notifications.delivered.map(\.identifier).filter { $0.contains(":waiting:") }
        #expect(waitingIdentifiers == ["waiting-pickle:waiting:ui-form"])

        // Card-side state stays partitioned: only the blocked Pickle exposes a pending request.
        let runningCard = try? #require(viewModel.sessions.first(where: { $0.id == "running-pickle" }))
        let waitingCard = try? #require(viewModel.sessions.first(where: { $0.id == "waiting-pickle" }))
        #expect(runningCard?.pendingExtensionUiRequest == nil)
        #expect(waitingCard?.pendingExtensionUiRequest?.id == "ui-form")
    }

    /// User answers an askUserQuestion (Pi continues), then Pi raises a *new*
    /// askUserQuestion with a fresh request id. The waiting banner must fire again
    /// because dedupe keys on `<sessionID>:waiting:<requestID>`. A regression that
    /// keyed only by session id would leave the second question silent.
    @MainActor @Test func pendingBannerRefiresWhenNewRequestIdArrivesAfterAnswer() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: preferences)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Working"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithPending(requestId: "ui-form-1", status: "waiting_for_input", summary: "Q1", updatedAt: "2026-05-01T00:00:02.000Z"))))
        // Daemon clears pending and resumes the Pickle (mimics post-answer sessionUpdated).
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Answered", updatedAt: "2026-05-01T00:00:05.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithPending(requestId: "ui-form-2", status: "waiting_for_input", summary: "Q2", updatedAt: "2026-05-01T00:00:10.000Z"))))

        let waitingIdentifiers = notifications.delivered.map(\.identifier).filter { $0.contains(":waiting:") }
        #expect(waitingIdentifiers == ["session-1:waiting:ui-form-1", "session-1:waiting:ui-form-2"])
    }

    /// Reattach / daemon hydration arrives via `sessionSnapshot`, not
    /// `sessionUpdated`. The same `nil pendingExtensionUiRequest` semantics must
    /// apply or a stale askUserQuestion form survives the snapshot replay.
    @MainActor @Test func sessionSnapshotClearsStalePendingExtensionUiRequest() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdatedWithPending(status: "waiting_for_input"))))
        #expect(viewModel.sessions.first?.pendingExtensionUiRequest != nil)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(status: "running", summary: "Reattached", updatedAt: "2026-05-01T00:00:10.000Z"))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.pendingExtensionUiRequest == nil)
        #expect(card.status == .running)
    }

    @MainActor @Test func unpinnedAfterFollowUpProjectionNeverEmitsCompletedBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: notifications, notificationPreferencesProvider: preferences)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Pinned completed Pi session", pinned: true))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", summary: "Steering message sent", updatedAt: "2026-05-01T00:00:10.000Z", pinned: false))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "completed", summary: "Done", updatedAt: "2026-05-01T00:00:20.000Z", pinned: false))))

        #expect(viewModel.sessions.first?.pinned == false)
        #expect(!notifications.delivered.map(\.title).contains(L10n.t("notif.session.completed.title")))
    }

    @Test func hudStatusToneMatchesPickleColorRules() throws {
        #expect(PickySessionStatus.running.hudTone == .inProgress)
        #expect(PickySessionStatus.blocked.hudTone == .blocked)
        #expect(PickySessionStatus.failed.hudTone == .error)
        #expect(PickySessionStatus.blocked.hudTone != PickySessionStatus.failed.hudTone)
        #expect(PickySessionStatus.completed.hudTone == .completed)
        #expect(PickySessionStatus.queued.hudTone == .other)
        #expect(PickySessionStatus.waiting_for_input.hudTone == .other)
        #expect(PickySessionStatus.cancelled.hudTone == .other)
    }

    @Test func conversationListOnlyAnimatesScrollAfterInitialAppear() throws {
        #expect(!PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: false))
        #expect(PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: true))
    }

    @Test func hudSizeReporterReportsActiveSessionSwitchAndPanelGrowthImmediately() async throws {
        let reporter = PickyHUDSizeReporter(coalescingDelayNanoseconds: 1_000_000)
        var reports: [CGSize] = []

        reporter.handleMeasuredSize(CGSize(width: 100, height: 100), activeSessionID: nil, shouldHoldHeight: false) { reports.append($0) }
        #expect(reports.isEmpty)

        reporter.handleMeasuredSize(CGSize(width: 100, height: 120), activeSessionID: "agent-a", shouldHoldHeight: false) { reports.append($0) }
        #expect(reports == [CGSize(width: 100, height: 120)])

        reporter.handleMeasuredSize(CGSize(width: 100, height: 160), activeSessionID: "agent-a", shouldHoldHeight: false) { reports.append($0) }
        #expect(reports == [CGSize(width: 100, height: 120), CGSize(width: 100, height: 160)])
    }

    @Test func hudSizeReporterStillCoalescesPanelShrinkBursts() async throws {
        let reporter = PickyHUDSizeReporter(coalescingDelayNanoseconds: 1_000_000)
        var reports: [CGSize] = []

        reporter.handleMeasuredSize(CGSize(width: 100, height: 200), activeSessionID: "agent-a", shouldHoldHeight: false) { reports.append($0) }
        #expect(reports == [CGSize(width: 100, height: 200)])
        reports.removeAll()

        reporter.handleMeasuredSize(CGSize(width: 100, height: 180), activeSessionID: "agent-a", shouldHoldHeight: false) { reports.append($0) }
        reporter.handleMeasuredSize(CGSize(width: 100, height: 160), activeSessionID: "agent-a", shouldHoldHeight: false) { reports.append($0) }
        #expect(reports.isEmpty)
        try await wait { reports == [CGSize(width: 100, height: 160)] }

        #expect(reports == [CGSize(width: 100, height: 160)])
    }

    @Test func hudSizeReporterKeepsRunningPanelHeightFromShrinking() async throws {
        let reporter = PickyHUDSizeReporter(coalescingDelayNanoseconds: 1_000_000)
        var reports: [CGSize] = []

        reporter.handleMeasuredSize(CGSize(width: 100, height: 200), activeSessionID: "agent-a", shouldHoldHeight: false) { reports.append($0) }
        try await Task.sleep(nanoseconds: 10_000_000)
        reports.removeAll()

        reporter.handleMeasuredSize(CGSize(width: 100, height: 120), activeSessionID: "agent-a", shouldHoldHeight: true) { reports.append($0) }
        try await Task.sleep(nanoseconds: 10_000_000)

        #expect(reports.isEmpty)
    }

    @Test func hudSizeReporterReleasesHeldHeightWhenAskUserQuestionAnswered() async throws {
        let reporter = PickyHUDSizeReporter(coalescingDelayNanoseconds: 1_000_000)
        var reports: [CGSize] = []

        // Initial measure while a question bubble is active grows the panel.
        reporter.handleMeasuredSize(
            CGSize(width: 100, height: 480),
            activeSessionID: "agent-a",
            extensionUiRequestID: "req-1",
            shouldHoldHeight: true
        ) { reports.append($0) }
        #expect(reports == [CGSize(width: 100, height: 480)])
        reports.removeAll()

        // The user submits the answer: the bubble auto-collapses, content shrinks, but
        // session status is still `.running` so `shouldHoldHeight` stays true. The
        // request id transitioning non-nil -> nil must release the held height for one
        // report so the panel can shrink instead of leaving a tall empty band.
        reporter.handleMeasuredSize(
            CGSize(width: 100, height: 240),
            activeSessionID: "agent-a",
            extensionUiRequestID: nil,
            shouldHoldHeight: true
        ) { reports.append($0) }

        #expect(reports == [CGSize(width: 100, height: 240)])
    }

    @Test func hudDockActiveSessionIsTheVisibleHeldSession() throws {
        let visibleIDs = ["first", "pinned", "opened"]
        #expect(PickyHUDDockLayout.closeDelay == 0.4)
        #expect(PickyHUDDockLayout.activeSessionID(visibleIDs: visibleIDs, held: .open("opened")) == "opened")
        #expect(PickyHUDDockLayout.activeSessionID(visibleIDs: visibleIDs, held: .open("missing")) == nil)
    }

    @Test func hudDockHeldStateIsExclusiveAcrossClicks() throws {
        #expect(PickyHUDDockLayout.heldSessionAfterClick(current: nil, clicked: "agent-a") == .open("agent-a"))
        #expect(PickyHUDDockLayout.heldSessionAfterClick(current: .open("agent-a"), clicked: "agent-a") == nil)
        #expect(PickyHUDDockLayout.heldSessionAfterClick(current: .open("agent-a"), clicked: "agent-b") == .open("agent-b"))
    }

    @Test func hudDockResolvesManualAutoOpenOnlyWhenPendingSessionIsVisible() throws {
        #expect(PickyHUDDockLayout.manualAutoOpenResolution(pendingSessionID: nil, visibleIDs: ["manual-pickle"]) == nil)
        #expect(PickyHUDDockLayout.manualAutoOpenResolution(pendingSessionID: "manual-pickle", visibleIDs: ["other"]) == nil)
        #expect(PickyHUDDockLayout.manualAutoOpenResolution(pendingSessionID: "manual-pickle", visibleIDs: ["other", "manual-pickle"]) == .open("manual-pickle"))
    }

    @Test func hudDockResolvesNotificationOpenOnlyWhenPendingSessionIsVisible() throws {
        #expect(PickyHUDDockLayout.requestedOpenResolution(pendingSessionID: nil, visibleIDs: ["notified-pickle"]) == nil)
        #expect(PickyHUDDockLayout.requestedOpenResolution(pendingSessionID: "notified-pickle", visibleIDs: ["other"]) == nil)
        #expect(PickyHUDDockLayout.requestedOpenResolution(pendingSessionID: "notified-pickle", visibleIDs: ["other", "notified-pickle"]) == .open("notified-pickle"))
    }

    @Test func hudDockKeyboardShortcutsOpenNumberedSessionsAndCycle() throws {
        let visibleIDs = ["agent-a", "agent-b", "agent-c"]
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 33, charactersIgnoringModifiers: "{") == -1)
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 30, charactersIgnoringModifiers: "}") == 1)
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 0, charactersIgnoringModifiers: "[") == -1)
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 0, charactersIgnoringModifiers: "]") == 1)
        #expect(PickyHUDKeyboardShortcutPolicy.isComposerFocusShortcut(keyCode: 36, modifiers: []) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isComposerFocusShortcut(keyCode: 76, modifiers: []) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isComposerFocusShortcut(keyCode: 36, modifiers: .command) == false)
        // While a terminal is focused, HUD shell controls stay owned by the HUD;
        // ordinary terminal input shortcuts still pass through to Pi/the shell.
        // ⌘T no longer belongs to the HUD, so a focused terminal keeps it.
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 17, charactersIgnoringModifiers: "t", modifiers: .command) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 14, charactersIgnoringModifiers: "e", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 0, charactersIgnoringModifiers: "E", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 13, charactersIgnoringModifiers: "w", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 0, charactersIgnoringModifiers: "W", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 8, charactersIgnoringModifiers: "c", modifiers: .command) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 9, charactersIgnoringModifiers: "v", modifiers: .command) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 13, charactersIgnoringModifiers: "w", modifiers: [.command, .shift]) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 17, charactersIgnoringModifiers: "t", modifiers: []) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 0, charactersIgnoringModifiers: "a", modifiers: .control) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isLatestResponseReportShortcut(keyCode: 15, charactersIgnoringModifiers: "r", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isLatestResponseReportShortcut(keyCode: 15, charactersIgnoringModifiers: "r", modifiers: [.command, .shift]) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isLatestResponseReportShortcut(keyCode: 0, charactersIgnoringModifiers: "R", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isNotifyOnCompletionShortcut(keyCode: 45, charactersIgnoringModifiers: "n", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isNotifyOnCompletionShortcut(keyCode: 45, charactersIgnoringModifiers: "n", modifiers: .control) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isNotifyOnCompletionShortcut(keyCode: 0, charactersIgnoringModifiers: "N", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isExtendedTerminalShortcut(keyCode: 14, charactersIgnoringModifiers: "e", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isExtendedTerminalShortcut(keyCode: 14, charactersIgnoringModifiers: "e", modifiers: .control) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isExtendedTerminalShortcut(keyCode: 0, charactersIgnoringModifiers: "E", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isScreenContextTargetShortcut(keyCode: 40, charactersIgnoringModifiers: "k", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isScreenContextTargetShortcut(keyCode: 40, charactersIgnoringModifiers: "k", modifiers: .control) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isScreenContextTargetShortcut(keyCode: 0, charactersIgnoringModifiers: "K", modifiers: .command) == true)
        #expect(PickyHUDDockLayout.numberShortcutForSessionIndex(0) == 1)
        #expect(PickyHUDDockLayout.numberShortcutForSessionIndex(8) == 9)
        #expect(PickyHUDDockLayout.numberShortcutForSessionIndex(9) == nil)
        #expect(PickyHUDDockLayout.sessionIDForNumberShortcut(visibleIDs: visibleIDs, number: 1) == "agent-a")
        #expect(PickyHUDDockLayout.sessionIDForNumberShortcut(visibleIDs: visibleIDs, number: 4) == nil)
        #expect(PickyHUDDockLayout.heldSessionAfterNumberShortcut(current: nil, visibleIDs: visibleIDs, number: 1) == .open("agent-a"))
        #expect(PickyHUDDockLayout.heldSessionAfterNumberShortcut(current: nil, visibleIDs: visibleIDs, number: 3) == .open("agent-c"))
        #expect(PickyHUDDockLayout.heldSessionAfterNumberShortcut(current: .open("agent-a"), visibleIDs: visibleIDs, number: 1) == nil)
        #expect(PickyHUDDockLayout.heldSessionAfterNumberShortcut(current: .open("agent-a"), visibleIDs: visibleIDs, number: 2) == .open("agent-b"))
        #expect(PickyHUDDockLayout.heldSessionAfterNumberShortcut(current: .open("agent-a"), visibleIDs: visibleIDs, number: 4) == .open("agent-a"))
        #expect(PickyHUDDockLayout.heldSessionAfterCycleShortcut(current: nil, visibleIDs: visibleIDs, direction: 1) == .open("agent-a"))
        #expect(PickyHUDDockLayout.heldSessionAfterCycleShortcut(current: .open("agent-a"), visibleIDs: visibleIDs, direction: 1) == .open("agent-b"))
        #expect(PickyHUDDockLayout.heldSessionAfterCycleShortcut(current: .open("agent-c"), visibleIDs: visibleIDs, direction: 1) == .open("agent-a"))
        #expect(PickyHUDDockLayout.heldSessionAfterCycleShortcut(current: .open("agent-a"), visibleIDs: visibleIDs, direction: -1) == .open("agent-c"))
        #expect(PickyHUDDockLayout.heldSessionAfterCycleShortcut(current: .open("missing"), visibleIDs: visibleIDs, direction: 1) == .open("agent-a"))
        #expect(PickyHUDDockLayout.heldSessionAfterCycleShortcut(current: .open("agent-a"), visibleIDs: [], direction: 1) == .open("agent-a"))
    }

    @Test func hudDockCloseTimeoutKeepsOpenHolds() throws {
        #expect(PickyHUDDockLayout.heldSessionAfterCloseTimeout(current: .open("opened"), isHUDHovered: true) == .open("opened"))
        #expect(PickyHUDDockLayout.heldSessionAfterCloseTimeout(current: .open("opened"), isHUDHovered: false) == .open("opened"))
    }

    @Test func hudDockSideTogglesOrientationForHandleDoubleClick() throws {
        #expect(PickyHUDDockSide.right.orientationToggled(anchorPercent: 20) == .top)
        #expect(PickyHUDDockSide.left.orientationToggled(anchorPercent: 60) == .bottom)
        #expect(PickyHUDDockSide.top.orientationToggled(anchorPercent: 20) == .right)
        #expect(PickyHUDDockSide.bottom.orientationToggled(anchorPercent: 60) == .right)
    }

    @Test func hudDockHorizontalPanelPlacementUsesTopBottomEdgesAndClampedCenterOffset() throws {
        let visibleFrame = CGRect(x: 100, y: 80, width: 1200, height: 800)
        let panelWidth: CGFloat = 540
        let targetHeight: CGFloat = 220

        #expect(PickyHUDDockLayout.horizontalPanelX(visibleFrame: visibleFrame, panelWidth: panelWidth) == visibleFrame.midX - (panelWidth / 2))
        #expect(PickyHUDDockLayout.horizontalPanelY(visibleFrame: visibleFrame, targetHeight: targetHeight, dockSide: .top) == visibleFrame.maxY - targetHeight - PickyHUDDockLayout.dockPanelTopInset)
        #expect(PickyHUDDockLayout.horizontalPanelY(visibleFrame: visibleFrame, targetHeight: targetHeight, dockSide: .bottom) == visibleFrame.minY + PickyHUDDockLayout.dockPanelBottomInset)

        // Clamp without a dock-rail length: the dock CENTER is allowed to
        // reach `visibleFrame.maxX - screenMargin`, so the (transparent)
        // panel overhangs the screen by ~half its width.
        let clampedRight = PickyHUDDockLayout.clampedHorizontalXOffset(10_000, visibleFrame: visibleFrame, panelWidth: panelWidth)
        #expect(
            PickyHUDDockLayout.horizontalPanelX(visibleFrame: visibleFrame, panelWidth: panelWidth, xOffset: clampedRight)
                == (visibleFrame.maxX - PickyHUDDockLayout.screenMargin - (panelWidth / 2)).rounded(.toNearestOrEven)
        )

        // With a dock-rail length passed in, the clamp lets the rail overhang
        // until only one dock handle slot remains visible.
        let dockLength: CGFloat = 200
        let keepVisible: CGFloat = 62
        let dockClampedRight = PickyHUDDockLayout.clampedHorizontalXOffset(
            10_000,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockRailLength: dockLength,
            keepVisible: keepVisible
        )
        let dockCenterX = visibleFrame.midX + dockClampedRight
        #expect(dockCenterX == visibleFrame.maxX - keepVisible + (dockLength / 2))
    }

    @Test func hudDockHorizontalPanelWidthAndClampMatchRailLength() throws {
        let metrics = PickyHUDDockMetrics(preset: .medium)
        let visibleFrame = CGRect(x: 100, y: 80, width: 1200, height: 800)
        let railLength: CGFloat = 640
        let panelWidth = PickyHUDDockLayout.panelWidth(
            cardWidth: 1,
            dockSide: .top,
            horizontalRailLength: railLength,
            metrics: metrics
        )

        #expect(panelWidth == railLength + (PickyHUDExpansion.dockShadowHorizontalPadding * 2))

        let clampedRight = PickyHUDDockLayout.clampedHorizontalXOffset(
            10_000,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockRailLength: railLength,
            keepVisible: metrics.railWidth
        )
        #expect(visibleFrame.midX + clampedRight == visibleFrame.maxX - metrics.railWidth + (railLength / 2))
    }

    @Test func hudDockHorizontalSideUsesFortySixtySnapHysteresis() throws {
        let visibleFrame = CGRect(x: 100, y: 80, width: 1200, height: 800)
        let snapBottomY = visibleFrame.minY + visibleFrame.height * PickyHUDDockLayout.dockSideSnapBottomThreshold
        let snapTopY = visibleFrame.minY + visibleFrame.height * PickyHUDDockLayout.dockSideSnapTopThreshold

        #expect(PickyHUDDockLayout.horizontalDockSide(forDockRailCenterY: snapBottomY - 0.1, visibleFrame: visibleFrame, currentSide: .top) == .bottom)
        #expect(PickyHUDDockLayout.horizontalDockSide(forDockRailCenterY: snapBottomY, visibleFrame: visibleFrame, currentSide: .top) == .top)
        #expect(PickyHUDDockLayout.horizontalDockSide(forDockRailCenterY: visibleFrame.midY, visibleFrame: visibleFrame, currentSide: .bottom) == .bottom)
        #expect(PickyHUDDockLayout.horizontalDockSide(forDockRailCenterY: visibleFrame.midY, visibleFrame: visibleFrame, currentSide: .top) == .top)
        #expect(PickyHUDDockLayout.horizontalDockSide(forDockRailCenterY: snapTopY, visibleFrame: visibleFrame, currentSide: .bottom) == .bottom)
        #expect(PickyHUDDockLayout.horizontalDockSide(forDockRailCenterY: snapTopY + 0.1, visibleFrame: visibleFrame, currentSide: .bottom) == .top)
    }

    @Test func hudDockPanelXMirrorsBetweenLeftAndRightEdges() throws {
        let visibleFrame = CGRect(x: 100, y: 80, width: 1200, height: 800)
        let panelWidth: CGFloat = 540

        #expect(PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .left) == visibleFrame.minX + PickyHUDDockLayout.dockPanelSideInset)
        #expect(PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .right) == visibleFrame.maxX - panelWidth - PickyHUDDockLayout.dockPanelSideInset)
    }

    @Test func hudDockVisibleCapsuleSitsDockEdgeMarginFromEveryPinnedEdge() throws {
        // The transparent shadow bleed may hang off-screen; the visible capsule
        // (panel edge + shadow inset) must sit exactly `dockEdgeMargin` from the
        // edge it is pinned to, including the bottom where the bleed is larger.
        let visibleFrame = CGRect(x: 100, y: 80, width: 1200, height: 800)
        let panelWidth: CGFloat = 540
        let targetHeight: CGFloat = 220
        let margin = PickyHUDDockLayout.dockEdgeMargin
        let side = PickyHUDExpansion.dockShadowHorizontalPadding
        let top = PickyHUDExpansion.dockShadowTopPadding
        let bottom = PickyHUDExpansion.dockShadowBottomPadding

        let rightX = PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .right)
        #expect(visibleFrame.maxX - (rightX + panelWidth - side) == margin)
        let leftX = PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .left)
        #expect((leftX + side) - visibleFrame.minX == margin)

        let topY = PickyHUDDockLayout.horizontalPanelY(visibleFrame: visibleFrame, targetHeight: targetHeight, dockSide: .top)
        #expect(visibleFrame.maxY - (topY + targetHeight - top) == margin)
        let bottomY = PickyHUDDockLayout.horizontalPanelY(visibleFrame: visibleFrame, targetHeight: targetHeight, dockSide: .bottom)
        #expect((bottomY + bottom) - visibleFrame.minY == margin)

        // A vertical dock stretched to the bottom stops at the same visible gap.
        let topPadding = PickyHUDExpansion.dockBodyTopOffsetFromContentTop
        let cap = PickyHUDDockLayout.dockTopAnchoredPointAlignedMaxPanelHeight(
            visibleFrame: visibleFrame, topPaddingFromContentTop: topPadding, anchorPercent: 22
        )
        let cappedY = PickyHUDDockLayout.dockTopAnchoredPointAlignedPanelY(
            visibleFrame: visibleFrame, targetHeight: cap, topPaddingFromContentTop: topPadding, anchorPercent: 22
        )
        #expect((cappedY + bottom) - visibleFrame.minY == margin)
    }

    @Test func hudDockPanelXOffsetShiftsPanelHorizontally() throws {
        let visibleFrame = CGRect(x: 0, y: 0, width: 1200, height: 800)
        let panelWidth: CGFloat = 540

        // Right-docked: negative offset shifts left (inward), positive shifts right (outward).
        let rightInward = PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .right, xOffset: -100)
        #expect(rightInward == visibleFrame.maxX - panelWidth - PickyHUDDockLayout.dockPanelSideInset - 100)
        let rightOutward = PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .right, xOffset: 100)
        #expect(rightOutward == visibleFrame.maxX - panelWidth - PickyHUDDockLayout.dockPanelSideInset + 100)

        // Left-docked: positive offset shifts right (inward), negative shifts left (outward).
        let leftInward = PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .left, xOffset: 100)
        #expect(leftInward == visibleFrame.minX + PickyHUDDockLayout.dockPanelSideInset + 100)
        let leftOutward = PickyHUDDockLayout.panelX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .left, xOffset: -100)
        #expect(leftOutward == visibleFrame.minX + PickyHUDDockLayout.dockPanelSideInset - 100)
    }

    @Test func hudDockPanelXOffsetClampedToScreenEdgesAndOverhang() throws {
        let visibleFrame = CGRect(x: 0, y: 0, width: 1200, height: 800)
        let panelWidth: CGFloat = 540
        let margin = PickyHUDDockLayout.screenMargin
        let overhang = PickyHUDDockLayout.dockOverhangLimit

        // Right-docked, large positive xOffset (outward, off-screen): capped at +overhang.
        let rightOutwardClamped = PickyHUDDockLayout.clampedXOffset(
            10_000,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockSide: .right
        )
        #expect(rightOutwardClamped == overhang)

        // Right-docked, large negative xOffset (inward): capped at the visible-frame edge
        let rightInwardClamped = PickyHUDDockLayout.clampedXOffset(
            -10_000,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockSide: .right
        )
        let naturalRightX = visibleFrame.maxX - panelWidth - PickyHUDDockLayout.dockPanelSideInset
        let minRightX = visibleFrame.minX + margin
        #expect(rightInwardClamped == -(naturalRightX - minRightX))

        // Left-docked, large negative xOffset (outward, off-screen): capped at -overhang.
        let leftOutwardClamped = PickyHUDDockLayout.clampedXOffset(
            -10_000,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockSide: .left
        )
        #expect(leftOutwardClamped == -overhang)

        // Left-docked, large positive xOffset (inward): capped at the visible-frame edge
        let leftInwardClamped = PickyHUDDockLayout.clampedXOffset(
            10_000,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockSide: .left
        )
        let naturalLeftX = visibleFrame.minX + PickyHUDDockLayout.dockPanelSideInset
        let maxLeftX = visibleFrame.maxX - margin - panelWidth
        #expect(leftInwardClamped == maxLeftX - naturalLeftX)
    }

    @Test func hudDockSideUsesFortySixtySnapHysteresis() throws {
        let visibleFrame = CGRect(x: 100, y: 0, width: 1200, height: 800)
        let snapLeftX = visibleFrame.minX + visibleFrame.width * PickyHUDDockLayout.dockSideSnapLeftThreshold
        let snapRightX = visibleFrame.minX + visibleFrame.width * PickyHUDDockLayout.dockSideSnapRightThreshold

        #expect(PickyHUDDockLayout.dockSide(forDockRailCenterX: snapLeftX - 0.1, visibleFrame: visibleFrame, currentSide: .right) == .left)
        #expect(PickyHUDDockLayout.dockSide(forDockRailCenterX: snapLeftX, visibleFrame: visibleFrame, currentSide: .right) == .right)
        #expect(PickyHUDDockLayout.dockSide(forDockRailCenterX: visibleFrame.midX, visibleFrame: visibleFrame, currentSide: .left) == .left)
        #expect(PickyHUDDockLayout.dockSide(forDockRailCenterX: visibleFrame.midX, visibleFrame: visibleFrame, currentSide: .right) == .right)
        #expect(PickyHUDDockLayout.dockSide(forDockRailCenterX: snapRightX, visibleFrame: visibleFrame, currentSide: .left) == .left)
        #expect(PickyHUDDockLayout.dockSide(forDockRailCenterX: snapRightX + 0.1, visibleFrame: visibleFrame, currentSide: .left) == .right)
    }

    @Test func hudDockXOffsetKeepsRailCenterContinuousAcrossSides() throws {
        let visibleFrame = CGRect(x: 0, y: 0, width: 1200, height: 800)
        let panelWidth: CGFloat = 540
        let leftCenter = visibleFrame.midX - 100
        let rightCenter = visibleFrame.midX + 100

        let leftOffset = PickyHUDDockLayout.xOffset(
            forDockRailCenterX: leftCenter,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockSide: .left
        )
        let rightOffset = PickyHUDDockLayout.xOffset(
            forDockRailCenterX: rightCenter,
            visibleFrame: visibleFrame,
            panelWidth: panelWidth,
            dockSide: .right
        )

        #expect(PickyHUDDockLayout.dockRailCenterX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .left, xOffset: leftOffset) == leftCenter)
        #expect(PickyHUDDockLayout.dockRailCenterX(visibleFrame: visibleFrame, panelWidth: panelWidth, dockSide: .right, xOffset: rightOffset) == rightCenter)
    }

    @Test func hudDockOverhangLimitKeepsHalfTheRailGrabbable() throws {
        // Sliding out by the overhang limit must leave at least half the rail
        // on-screen so users can always grab the handle, and the constant must
        // agree with the parameterized clamp used by the drag code.
        let limit = PickyHUDDockLayout.dockOverhangLimit
        #expect(limit == PickyHUDDockLayout.dockOverhangLimit(forRailWidth: PickyHUDDockLayout.railWidth))
        #expect(limit >= 0)
        #expect(PickyHUDDockLayout.railWidth - limit >= PickyHUDDockLayout.railWidth / 2)
        #expect(limit.rounded(.down) == limit)
    }

    @Test func hudDockPositionsDefaultToEmptyWhenMissingFromSettings() throws {
        let settings = try JSONDecoder().decode(PickySettings.self, from: Data("{}".utf8))
        // No legacy fields and no dictionary -> migration synthesizes a single fallback entry.
        #expect(settings.hudDockPositions[PickyHUDDockPosition.defaultKey] != nil)
        #expect(settings.hudDockPositions[PickyHUDDockPosition.defaultKey]?.side == .right)
    }

    @Test func hudDockPositionResolutionUsesDisplaySpecificThenDefaultFallback() throws {
        let fallback = PickyHUDDockPosition(side: .left, anchorPercent: 48, xOffset: 12)
        let displaySpecific = PickyHUDDockPosition(side: .right, anchorPercent: 18, xOffset: -20)
        let positions = [
            PickyHUDDockPosition.defaultKey: fallback,
            "2": displaySpecific
        ]

        #expect(PickyHUDDockPosition.resolved(in: positions, displayKey: "2") == displaySpecific)
        #expect(PickyHUDDockPosition.resolved(in: positions, displayKey: "3") == fallback)
        #expect(PickyHUDDockPosition.resolved(in: [:], displayKey: "3") == PickyHUDDockPosition.defaults())
    }

    @Test func hudDockPositionsRoundTripThroughJSON() throws {
        let original = PickyHUDDockPosition(side: .left, anchorPercent: 30, xOffset: -28)
        var settings = PickySettings.defaults()
        settings.hudDockPositions = ["display-1": original, "display-2": .defaults()]

        let data = try JSONEncoder().encode(settings)
        let decoded = try JSONDecoder().decode(PickySettings.self, from: data)

        #expect(decoded.hudDockPositions["display-1"] == original)
        #expect(decoded.hudDockPositions["display-2"] == .defaults())
    }

    @Test func dockTopAnchorPercentClampsToSupportedRange() throws {
        #expect(PickySettings.clampedDockTopAnchorPercent(22.0) == 22.0)
        #expect(PickySettings.clampedDockTopAnchorPercent(0.0) == 1.0)
        #expect(PickySettings.clampedDockTopAnchorPercent(0.99) == 1.0)
        #expect(PickySettings.clampedDockTopAnchorPercent(98.0) == 98.0)
        #expect(PickySettings.clampedDockTopAnchorPercent(120.5) == 98.0)
        // Non-finite values fall back to the default rather than poisoning the saved settings file.
        #expect(PickySettings.clampedDockTopAnchorPercent(.nan) == PickySettings.defaultDockTopAnchorPercent)
        #expect(PickySettings.clampedDockTopAnchorPercent(.infinity) == PickySettings.defaultDockTopAnchorPercent)
    }

    @Test func dockTopAnchorPercentMaxKeepsHandleVisiblePerScreen() throws {
        let visibleHeight: CGFloat = 876
        let maxAnchor = PickyHUDDockLayout.maxDockTopAnchorPercent(visibleHeight: visibleHeight, keepVisible: 62)
        #expect(abs(maxAnchor - 92.922374) < 0.0001)

        let cappedOnVeryTallDisplay = PickyHUDDockLayout.maxDockTopAnchorPercent(visibleHeight: 10_000, keepVisible: 62)
        #expect(cappedOnVeryTallDisplay == PickySettings.dockTopAnchorPercentRange.upperBound)
    }

    @Test func dockTopScreenYMatchesAnchorPercentRelativeToVisibleFrameTop() throws {
        let visibleFrame = CGRect(x: 0, y: 0, width: 1440, height: 876) // 1440x900 minus a 24pt menu bar
        // 22% from the visible-frame top: 0.22 * 876 = 192.72 below visibleFrame.maxY.
        let dockTop = PickyHUDDockLayout.dockTopScreenY(visibleFrame: visibleFrame, anchorPercent: 22.0)
        #expect(abs(dockTop - (visibleFrame.maxY - 192.72)) < 0.01)
        // Boundary clamps reflect the persisted anchor range.
        let atFloor = PickyHUDDockLayout.dockTopScreenY(visibleFrame: visibleFrame, anchorPercent: 100.0)
        let at98 = PickyHUDDockLayout.dockTopScreenY(visibleFrame: visibleFrame, anchorPercent: 98.0)
        #expect(atFloor == at98)
    }

    @Test func dockTopAnchoredPointAlignedPanelKeepsDockTopStableAcrossHeights() throws {
        // Reproduces the live jitter class: a fractional anchor can put the fractional
        // remainder in origin.y for short HUDs but in height for capped HUDs. The
        // point-aligned helpers pin panelTop first, so both heights render the same
        // dock capsule top after AppKit normalizes the NSPanel frame to whole points.
        let visibleFrame = CGRect(x: 0, y: 0, width: 1728, height: 1079)
        let topPadding = PickyHUDExpansion.dockBodyTopOffsetFromContentTop
        let anchor = 22.94283038094778
        let shortHeight: CGFloat = 500
        let cappedHeight = PickyHUDDockLayout.dockTopAnchoredPointAlignedMaxPanelHeight(
            visibleFrame: visibleFrame,
            topPaddingFromContentTop: topPadding,
            anchorPercent: anchor
        ) - PickyHUDExpansion.cardBreathingRoom

        let shortOrigin = PickyHUDDockLayout.dockTopAnchoredPointAlignedPanelY(
            visibleFrame: visibleFrame,
            targetHeight: shortHeight,
            topPaddingFromContentTop: topPadding,
            anchorPercent: anchor
        )
        let cappedOrigin = PickyHUDDockLayout.dockTopAnchoredPointAlignedPanelY(
            visibleFrame: visibleFrame,
            targetHeight: cappedHeight,
            topPaddingFromContentTop: topPadding,
            anchorPercent: anchor
        )
        let shortDockTop = shortOrigin + shortHeight - topPadding
        let cappedDockTop = cappedOrigin + cappedHeight - topPadding
        let expectedDockTop = PickyHUDDockLayout.dockTopAnchoredPointAlignedPanelTopY(
            visibleFrame: visibleFrame,
            topPaddingFromContentTop: topPadding,
            anchorPercent: anchor
        ) - topPadding

        #expect(shortDockTop == expectedDockTop)
        #expect(cappedDockTop == expectedDockTop)
        #expect(expectedDockTop == PickyHUDDockLayout.dockTopScreenY(visibleFrame: visibleFrame, anchorPercent: anchor).rounded(.down))
    }

    @Test func dockTopAnchoredPointAlignedMaxPanelHeightUsesWholePointFloor() throws {
        let visibleFrame = CGRect(x: 0, y: 0, width: 1728, height: 1079)
        let topPadding = PickyHUDExpansion.dockBodyTopOffsetFromContentTop
        let anchor = 22.94283038094778
        let pointAlignedCap = PickyHUDDockLayout.dockTopAnchoredPointAlignedMaxPanelHeight(
            visibleFrame: visibleFrame,
            topPaddingFromContentTop: topPadding,
            anchorPercent: anchor
        )
        let bottomFloor = PickyHUDDockLayout.dockAnchoredPanelBottomFloor(visibleFrame: visibleFrame).rounded(.up)
        let originAtCap = PickyHUDDockLayout.dockTopAnchoredPointAlignedPanelY(
            visibleFrame: visibleFrame,
            targetHeight: pointAlignedCap,
            topPaddingFromContentTop: topPadding,
            anchorPercent: anchor
        )

        #expect(pointAlignedCap.rounded(.down) == pointAlignedCap)
        #expect(originAtCap == bottomFloor)
    }

    @Test func placementDefaultMatchesHistoricalCardCap() throws {
        // Placement starts at 1080 so the conversation card behaves identically to
        // before the dynamic-height system was introduced until the overlay manager
        // hydrates the per-screen value.
        #expect(PickyHUDPlacement.defaultAvailableCardMaxHeight == 1080)
        let placement = PickyHUDPlacement()
        #expect(placement.availableCardMaxHeight == 1080)
    }

    @Test func dockTopAnchorPercentSyncsAcrossDifferentVisibleFrameSizes() throws {
        // Same anchor percent on a tall portrait monitor and a wide laptop screen yields
        // dock-top screen Ys that are at the same relative offset from each visible
        // frame's top edge, even though the absolute pixel values differ. This is the
        // core guarantee of the synced (non-per-monitor) anchor design.
        let laptop = CGRect(x: 0, y: 0, width: 1440, height: 876)
        let portrait = CGRect(x: 0, y: 0, width: 1080, height: 1896)
        let pct = 22.0
        let laptopDockTop = PickyHUDDockLayout.dockTopScreenY(visibleFrame: laptop, anchorPercent: pct)
        let portraitDockTop = PickyHUDDockLayout.dockTopScreenY(visibleFrame: portrait, anchorPercent: pct)
        let laptopRelative = (laptop.maxY - laptopDockTop) / laptop.height
        let portraitRelative = (portrait.maxY - portraitDockTop) / portrait.height
        #expect(abs(laptopRelative - portraitRelative) < 0.0001)
        #expect(abs(laptopRelative - 0.22) < 0.0001)
    }

    @Test func hudExpansionDefersOuterPanelShrinkUntilCollapseFinishes() throws {
        #expect(PickyHUDExpansion.shouldDeferPanelShrink(currentHeight: 320, targetHeight: 80, deferShrink: true))
        #expect(!PickyHUDExpansion.shouldDeferPanelShrink(currentHeight: 80, targetHeight: 320, deferShrink: true))
        #expect(!PickyHUDExpansion.shouldDeferPanelShrink(currentHeight: 320, targetHeight: 80, deferShrink: false))
        #expect(PickyHUDExpansion.panelShrinkDelay > PickyHUDExpansion.duration)
        #expect(PickyHUDExpansion.anchorsContentToPanelTopDuringDeferredShrink)
    }

    @Test func hudReportedSizeHoldsActiveShrinkButResetsAcrossSessionSwitch() throws {
        let tall = CGSize(width: 540, height: 900)
        let short = CGSize(width: 540, height: 420)

        #expect(PickyHUDExpansion.reportedHUDSize(
            measuredSize: short,
            previousReportedSize: tall,
            activeSessionChanged: false,
            shouldHoldHeight: true
        ) == tall)
        #expect(PickyHUDExpansion.reportedHUDSize(
            measuredSize: short,
            previousReportedSize: tall,
            activeSessionChanged: true,
            shouldHoldHeight: true
        ) == short)
        #expect(PickyHUDExpansion.reportedHUDSize(
            measuredSize: short,
            previousReportedSize: tall,
            activeSessionChanged: false,
            shouldHoldHeight: false
        ) == short)
    }

    private func makeLeftMouseDownEvent() -> NSEvent? {
        NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            eventNumber: 0,
            clickCount: 1,
            pressure: 1
        )
    }

    private func makeLeftMouseUpEvent() -> NSEvent? {
        NSEvent.mouseEvent(
            with: .leftMouseUp,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            eventNumber: 0,
            clickCount: 1,
            pressure: 1
        )
    }

    /// Holding a dock row used to archive the Pickle after 1.2 seconds, which
    /// archived Pickles by accident. A press held well past that still only
    /// opens the Pickle on release; archiving stays on the menu and the button.
    @Test func hudDockIconLongPressOpensOnReleaseAndNeverArchives() async throws {
        let coordinator = PickyHUDDockIconClickHost.Coordinator()
        var openCount = 0
        var archiveCount = 0
        var handoffCount = 0
        coordinator.onOpen = { openCount += 1 }
        coordinator.onArchive = { archiveCount += 1 }
        coordinator.onReorderHandoff = { _ in handoffCount += 1 }
        let view = PickyHUDDockIconClickNSView()
        view.coordinator = coordinator

        view.mouseDown(with: try #require(makeLeftMouseDownEvent()))
        try await Task.sleep(for: .milliseconds(1_600))
        #expect(archiveCount == 0)
        #expect(openCount == 0)

        view.mouseUp(with: try #require(makeLeftMouseUpEvent()))
        #expect(openCount == 1)
        #expect(archiveCount == 0)
        #expect(handoffCount == 0)

        view.mouseDown(with: try #require(makeLeftMouseDownEvent()))
        view.mouseUp(with: try #require(makeLeftMouseUpEvent()))
        #expect(openCount == 2)
        #expect(archiveCount == 0)
    }

    @Test func hudDockIconClickTeardownCancelsActivePressWithoutNotifyingCallbacks() throws {
        // Teardown paths (window removal, dismantle) run while SwiftUI may already be
        // mutating state, so they must clear AppKit-side gesture state silently.
        let coordinator = PickyHUDDockIconClickHost.Coordinator()
        var openCount = 0
        var archiveCount = 0
        coordinator.onOpen = { openCount += 1 }
        coordinator.onArchive = { archiveCount += 1 }
        let view = PickyHUDDockIconClickNSView()
        view.coordinator = coordinator

        view.mouseDown(with: try #require(makeLeftMouseDownEvent()))
        view.viewDidMoveToWindow()
        PickyHUDDockIconClickHost.dismantleNSView(view, coordinator: coordinator)

        #expect(openCount == 0)
        #expect(archiveCount == 0)
        #expect(coordinator.onOpen == nil)
        #expect(coordinator.onArchive == nil)
    }

    @Test func hudDockAnchorHandleTeardownCancelsActiveDragWithoutNotifyingCallbacks() throws {
        let coordinator = PickyHUDDockAnchorHandleHost.Coordinator()
        var hoverChanges: [Bool] = []
        var dragEndedCount = 0
        coordinator.onHoverChanged = { hoverChanges.append($0) }
        coordinator.onDragChanged = { _ in }
        coordinator.onDragEnded = { dragEndedCount += 1 }
        coordinator.onDoubleClick = {}
        let view = PickyHUDDockAnchorHandleNSView()
        view.coordinator = coordinator

        view.mouseDown(with: try #require(makeLeftMouseDownEvent()))
        view.viewDidMoveToWindow()
        PickyHUDDockAnchorHandleHost.dismantleNSView(view, coordinator: coordinator)

        #expect(hoverChanges.isEmpty)
        #expect(dragEndedCount == 0)
        #expect(coordinator.onHoverChanged == nil)
        #expect(coordinator.onDragChanged == nil)
        #expect(coordinator.onDragEnded == nil)
        #expect(coordinator.onDoubleClick == nil)

        let liveCoordinator = PickyHUDDockAnchorHandleHost.Coordinator()
        var liveHoverChanges: [Bool] = []
        var liveDragEndedCount = 0
        liveCoordinator.onHoverChanged = { liveHoverChanges.append($0) }
        liveCoordinator.onDragEnded = { liveDragEndedCount += 1 }
        let liveView = PickyHUDDockAnchorHandleNSView()
        liveView.coordinator = liveCoordinator
        liveView.mouseDown(with: try #require(makeLeftMouseDownEvent()))
        liveView.cancelInteraction()
        #expect(liveHoverChanges == [false])
        #expect(liveDragEndedCount == 1)
    }

    @Test func hudCardResizeHandleTeardownCancelsActiveDragWithoutNotifyingCallbacks() throws {
        let coordinator = PickyHUDCardResizeHandleHost.Coordinator()
        var hoverChanges: [Bool] = []
        var dragEndedCount = 0
        coordinator.onHoverChanged = { hoverChanges.append($0) }
        coordinator.onDragChanged = { _ in }
        coordinator.onDragEnded = { dragEndedCount += 1 }
        coordinator.onDoubleClick = {}
        let view = PickyHUDCardResizeHandleNSView()
        view.coordinator = coordinator

        view.mouseDown(with: try #require(makeLeftMouseDownEvent()))
        view.viewDidMoveToWindow()
        PickyHUDCardResizeHandleHost.dismantleNSView(view, coordinator: coordinator)

        #expect(hoverChanges.isEmpty)
        #expect(dragEndedCount == 0)
        #expect(coordinator.onHoverChanged == nil)
        #expect(coordinator.onDragChanged == nil)
        #expect(coordinator.onDragEnded == nil)
        #expect(coordinator.onDoubleClick == nil)

        let liveCoordinator = PickyHUDCardResizeHandleHost.Coordinator()
        var liveHoverChanges: [Bool] = []
        var liveDragEndedCount = 0
        liveCoordinator.onHoverChanged = { liveHoverChanges.append($0) }
        liveCoordinator.onDragEnded = { liveDragEndedCount += 1 }
        let liveView = PickyHUDCardResizeHandleNSView()
        liveView.coordinator = liveCoordinator
        liveView.mouseDown(with: try #require(makeLeftMouseDownEvent()))
        liveView.cancelInteraction()
        #expect(liveHoverChanges == [false])
        #expect(liveDragEndedCount == 1)
    }

    @Test func hudCardResizeStartsFromMeasuredCardSizeWithoutDefaultHeightFallback() throws {
        let measured = CGSize(width: 446, height: 344)

        #expect(PickyHUDDockLayout.resizeStartCardSize(storedSize: nil, measuredSize: measured) == PickyHUDCardSize(width: 446, height: 344))
        #expect(PickyHUDDockLayout.resizeStartCardSize(storedSize: nil, measuredSize: nil) == nil)
    }

    @Test func hudCardResizeSeedsMeasuredFallbackIntoDragStartSnapshot() throws {
        let displayKey = "42"
        let measured = CGSize(width: 446, height: 344)
        let snapshot = PickyHUDDockLayout.resizeStartCardSizes(
            storedSizes: [:],
            displayKey: displayKey,
            measuredSize: measured
        )
        let start = try #require(snapshot[displayKey])

        #expect(start == PickyHUDCardSize(width: 446, height: 344))
        // Applied sizes land on the live-resize grid (see `resizeStep`).
        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: -20, y: 0), dockSide: .right) == PickyHUDCardSize(width: 464, height: 344))
        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: -40, y: 0), dockSide: .right) == PickyHUDCardSize(width: 488, height: 344))
    }

    @Test func hudCardResizeAppliesSizesOnTheResizeGrid() {
        let start = PickyHUDCardSize(width: 448, height: 448)
        let step = PickyHUDDockLayout.resizeStep

        // Pointer movement inside one grid step keeps producing the same size,
        // so the card layout is not re-run for sub-step drags.
        let sizes = (0...Int(step)).map { offset in
            PickyHUDDockLayout.resizedCardSize(
                from: start,
                delta: CGPoint(x: -CGFloat(offset), y: 0),
                dockSide: .right
            )
        }
        #expect(Set(sizes.map(\.width)).count == 2)
        #expect(sizes.allSatisfy { $0.width.truncatingRemainder(dividingBy: step) == 0 })
        #expect(sizes.last == PickyHUDCardSize(width: 448 + step, height: 448))
    }

    @Test func hudCardResizeStartSnapshotKeepsStoredSizeOverUpdatedMeasurements() throws {
        let displayKey = "42"
        let stored = PickyHUDCardSize(width: 446, height: 344)
        let updatedMeasurement = CGSize(width: 466, height: 344)

        let snapshot = PickyHUDDockLayout.resizeStartCardSizes(
            storedSizes: [displayKey: stored],
            displayKey: displayKey,
            measuredSize: updatedMeasurement
        )

        #expect(snapshot[displayKey] == stored)
    }

    @Test func hudCardResizeDeltaMapsToDockOrientation() throws {
        let start = PickyHUDCardSize(width: 446, height: 420)

        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: -40, y: -30), dockSide: .right) == PickyHUDCardSize(width: 488, height: 448))
        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: 40, y: -30), dockSide: .left) == PickyHUDCardSize(width: 488, height: 448))
        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: 40, y: -30), dockSide: .top) == PickyHUDCardSize(width: 488, height: 448))
        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: 40, y: 30), dockSide: .bottom) == PickyHUDCardSize(width: 488, height: 448))
    }

    @Test func hudCardResizeApplyThrottleCapsAppliedRateAndKeepsTrailingApply() {
        let interval = PickyHUDCardResizeApplyThrottle.minimumInterval
        let start = Date(timeIntervalSince1970: 1_777_777_777)

        #expect(PickyHUDCardResizeApplyThrottle.decide(lastAppliedAt: nil, now: start) == .applyNow)
        #expect(
            PickyHUDCardResizeApplyThrottle.decide(lastAppliedAt: start, now: start.addingTimeInterval(interval * 2))
                == .applyNow
        )

        let tooSoon = PickyHUDCardResizeApplyThrottle.decide(
            lastAppliedAt: start,
            now: start.addingTimeInterval(interval / 4)
        )
        guard case .scheduleAfter(let delay) = tooSoon else {
            Issue.record("expected a trailing schedule, got \(tooSoon)")
            return
        }
        #expect(abs(delay - interval * 0.75) < 0.0001)
    }

    @Test func hudCardResizeClampsToAllowedBounds() throws {
        let start = PickyHUDCardSize(width: 446, height: 420)

        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: -10_000, y: -10_000), dockSide: .right) == PickyHUDCardSize(width: 10_000, height: 10_000))
        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: 10_000, y: 10_000), dockSide: .right) == PickyHUDCardSize(width: 360, height: 320))
        #expect(PickyHUDDockLayout.resizedCardSize(from: start, delta: CGPoint(x: -10_000, y: -10_000), dockSide: .right, maxWidth: 500, maxHeight: 500) == PickyHUDCardSize(width: 500, height: 500))
    }

    @Test func hudPanelWidthTracksResizableCardWidth() throws {
        let metrics = PickyHUDDockMetrics(preset: .medium)
        let width = PickyHUDDockLayout.panelWidth(
            cardWidth: 520,
            dockSide: .right,
            metrics: metrics
        )

        #expect(width == 520 + PickyHUDDockLayout.panelGap + metrics.railWidth + 2 * PickyHUDExpansion.outerPadding)
    }

    @Test func hudChromeUsesSoftShadowWithShadowBleedPadding() throws {
        #expect(PickyHUDExpansion.outerPadding == PickyHUDExpansion.dockShadowHorizontalPadding)
        // The reserved bleed must be large enough that a shadow with this blur
        // radius and downward offset is never clipped by the panel bounds.
        #expect(PickyHUDExpansion.dockShadowHorizontalPadding >= PickyHUDExpansion.dockShadowRadius)
        #expect(PickyHUDExpansion.dockShadowTopPadding >= PickyHUDExpansion.dockShadowRadius - PickyHUDExpansion.dockShadowYOffset)
        #expect(PickyHUDExpansion.dockShadowBottomPadding >= PickyHUDExpansion.dockShadowRadius + PickyHUDExpansion.dockShadowYOffset)
        #expect(PickyHUDExpansion.dockShadowBottomPadding > PickyHUDExpansion.dockShadowTopPadding)
        #expect(PickyHUDDockLayout.detailWidth + PickyHUDDockLayout.panelGap + PickyHUDDockLayout.railWidth + 2 * PickyHUDExpansion.outerPadding <= PickyHUDDockLayout.panelWidth)
        #expect(PickyHUDExpansion.cardShadowOpacity < 0.2)
        #expect(PickyHUDExpansion.cardShadowRadius <= 8)
        #expect(PickyHUDExpansion.cardShadowYOffset <= 4)
    }

    @Test func linkBadgeArtifactsClassifyKnownWorkURLs() throws {
        let pullRequest = PickyArtifact(
            id: "pr-1",
            kind: "pr",
            title: "GitHub PR",
            path: nil,
            url: URL(string: "https://github.com/acme/repo/pull/42")!,
            updatedAt: Date()
        )
        let issue = PickyArtifact(
            id: "github-1",
            kind: "github",
            title: "#2777",
            path: nil,
            url: URL(string: "https://github.com/acme/repo/issues/2777")!,
            updatedAt: Date()
        )
        let slack = PickyArtifact(
            id: "slack-1",
            kind: "slack",
            title: "Slack",
            path: nil,
            url: URL(string: "https://example.slack.com/archives/C0000000000/p1700000000000000")!,
            updatedAt: Date()
        )
        let notion = PickyArtifact(
            id: "notion-1",
            kind: "notion",
            title: "Notion",
            path: nil,
            url: URL(string: "https://www.notion.so/example/11111111111111111111111111111111")!,
            updatedAt: Date()
        )
        let jira = PickyArtifact(id: "jira-1", kind: "jira", title: "COM-123", path: nil, url: URL(string: "https://example.atlassian.net/browse/COM-123")!, updatedAt: Date())
        let sentry = PickyArtifact(id: "sentry-1", kind: "sentry", title: "Sentry", path: nil, url: URL(string: "https://example.sentry.io/issues/1234567890/")!, updatedAt: Date())
        let linear = PickyArtifact(id: "linear-1", kind: "linear", title: "ENG-456", path: nil, url: URL(string: "https://linear.app/acme/issue/ENG-456/fix-checkout")!, updatedAt: Date())
        let figma = PickyArtifact(id: "figma-1", kind: "figma", title: "Figma", path: nil, url: URL(string: "https://www.figma.com/design/abc123/Product")!, updatedAt: Date())
        let docs = PickyArtifact(id: "docs-1", kind: "googleDocs", title: "Docs", path: nil, url: URL(string: "https://docs.google.com/document/d/doc123/edit")!, updatedAt: Date())
        let sheets = PickyArtifact(id: "sheets-1", kind: "googleSheets", title: "Sheets", path: nil, url: URL(string: "https://docs.google.com/spreadsheets/d/sheet123/edit")!, updatedAt: Date())
        let slides = PickyArtifact(id: "slides-1", kind: "googleSlides", title: "Slides", path: nil, url: URL(string: "https://docs.google.com/presentation/d/slide123/edit")!, updatedAt: Date())
        let drive = PickyArtifact(id: "drive-1", kind: "googleDrive", title: "Drive", path: nil, url: URL(string: "https://drive.google.com/file/d/file123/view")!, updatedAt: Date())
        let generic = PickyArtifact(id: "link-1", kind: "link", title: "example.com", path: nil, url: URL(string: "https://example.com/docs?tab=mac#install")!, updatedAt: Date())

        #expect(pullRequest.linkBadgeKind == .github)
        #expect(pullRequest.githubIssueOrPullRequestNumber == "42")
        #expect(issue.linkBadgeKind == .github)
        #expect(issue.githubIssueOrPullRequestNumber == "2777")
        #expect(slack.linkBadgeKind == .slack)
        #expect(notion.linkBadgeKind == .notion)
        #expect(jira.linkBadgeKind == .jira)
        #expect(jira.jiraIssueKey == "COM-123")
        #expect(sentry.linkBadgeKind == .sentry)
        #expect(linear.linkBadgeKind == .linear)
        #expect(linear.linearIssueKey == "ENG-456")
        #expect(figma.linkBadgeKind == .figma)
        #expect(docs.linkBadgeKind == .googleDocs)
        #expect(sheets.linkBadgeKind == .googleSheets)
        #expect(slides.linkBadgeKind == .googleSlides)
        #expect(drive.linkBadgeKind == .googleDrive)
        #expect(generic.linkBadgeKind == .generic)
    }

    @Test func sessionCardShowsMeaningfulLinkTextOnlyOrDuplicateIndexes() throws {
        let github = PickyArtifact(id: "github-1", kind: "github", title: "#42", path: nil, url: URL(string: "https://github.com/acme/repo/pull/42")!, updatedAt: Date())
        let jira = PickyArtifact(id: "jira-1", kind: "jira", title: "COM-123", path: nil, url: URL(string: "https://example.atlassian.net/browse/COM-123")!, updatedAt: Date())
        let linear = PickyArtifact(id: "linear-1", kind: "linear", title: "ENG-456", path: nil, url: URL(string: "https://linear.app/acme/issue/ENG-456/fix-checkout")!, updatedAt: Date())
        let slack = PickyArtifact(id: "slack-1", kind: "slack", title: "Slack", path: nil, url: URL(string: "https://example.slack.com/archives/C0000000000/p1700000000000000")!, updatedAt: Date())
        let notion1 = PickyArtifact(id: "notion-1", kind: "notion", title: "Notion", path: nil, url: URL(string: "https://www.notion.so/example/11111111111111111111111111111111")!, updatedAt: Date())
        let notion2 = PickyArtifact(id: "notion-2", kind: "notion", title: "Notion", path: nil, url: URL(string: "https://app.notion.com/p/22222222222222222222222222222222")!, updatedAt: Date())
        let generic1 = PickyArtifact(id: "link-1", kind: "link", title: "example.com", path: nil, url: URL(string: "https://example.com/docs/one")!, updatedAt: Date())
        let generic2 = PickyArtifact(id: "link-2", kind: "link", title: "example.com", path: nil, url: URL(string: "https://example.com/docs/two")!, updatedAt: Date())
        let otherGeneric = PickyArtifact(id: "link-3", kind: "link", title: "example.org", path: nil, url: URL(string: "https://example.org/docs")!, updatedAt: Date())
        let card = PickySessionListViewModel.SessionCard.fixture(artifacts: [github, jira, linear, slack, notion1, notion2, generic1, generic2, otherGeneric])

        #expect(card.linkBadgeText(for: github) == "#42")
        #expect(card.linkBadgeText(for: jira) == "COM-123")
        #expect(card.linkBadgeText(for: linear) == "ENG-456")
        #expect(card.linkBadgeText(for: slack) == nil)
        #expect(card.linkBadgeText(for: notion1) == "#1")
        #expect(card.linkBadgeText(for: notion2) == "#2")
        #expect(card.linkBadgeText(for: generic1) == "#1")
        #expect(card.linkBadgeText(for: generic2) == "#2")
        #expect(card.linkBadgeText(for: otherGeneric) == nil)
    }

    @Test func sessionCardSuppressesGitHubArtifactsThatDuplicateTheCurrentBranchPR() throws {
        let prURL = URL(string: "https://github.com/acme/repo/pull/42")!
        let prArtifact = PickyArtifact(id: "a", kind: "pr", title: "#42", path: nil, url: prURL, updatedAt: Date())
        let issueArtifact = PickyArtifact(id: "b", kind: "github", title: "#42 issue", path: nil, url: URL(string: "https://github.com/acme/repo/issues/42")!, updatedAt: Date())
        let differentRepoPR = PickyArtifact(id: "c", kind: "pr", title: "#42", path: nil, url: URL(string: "https://github.com/other/proj/pull/42")!, updatedAt: Date())
        let differentNumberPR = PickyArtifact(id: "d", kind: "pr", title: "#43", path: nil, url: URL(string: "https://github.com/acme/repo/pull/43")!, updatedAt: Date())
        let slackArtifact = PickyArtifact(id: "e", kind: "slack", title: "Slack", path: nil, url: URL(string: "https://example.slack.com/archives/C012/p1")!, updatedAt: Date())
        let card = PickySessionListViewModel.SessionCard.fixture(
            artifacts: [prArtifact, issueArtifact, differentRepoPR, differentNumberPR, slackArtifact]
        )

        let pr = PickyGitHubPullRequestStatus(number: 42, title: "Fix", url: prURL, state: .open)
        let visible = card.linkBadgeArtifacts(suppressingPullRequest: pr)
        let visibleIDs = visible.map(\.id)

        // The artifact pointing at the same PR is hidden; everything else stays.
        #expect(visibleIDs == ["b", "c", "d", "e"])

        // No PR: every link badge artifact remains.
        #expect(card.linkBadgeArtifacts(suppressingPullRequest: nil).map(\.id) == ["a", "b", "c", "d", "e"])
    }

    @Test func githubRepositoryPathExtractsOwnerAndRepo() throws {
        let card = PickySessionListViewModel.SessionCard.self
        #expect(card.githubRepositoryPath(of: URL(string: "https://github.com/Acme/Repo/pull/1")!) == "acme/repo")
        #expect(card.githubRepositoryPath(of: URL(string: "https://github.com/owner/repo")!) == "owner/repo")
        #expect(card.githubRepositoryPath(of: URL(string: "https://gitlab.com/owner/repo/pull/1")!) == nil)
        #expect(card.githubRepositoryPath(of: URL(string: "https://github.com/owner")!) == nil)
    }

    @Test func hudPanelCanBecomeKeyForFollowUpTextInput() throws {
        let panel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 180),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        defer { panel.close() }

        #expect(panel.canBecomeKey)
        #expect(!panel.canBecomeMain)
        #expect(panel.styleMask.contains(.nonactivatingPanel))
    }

    @Test func hudPanelResignsFocusedControlBeforeHandlingMouseCollapse() throws {
        let panel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 180),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        let probeView = FirstResponderProbeView(frame: NSRect(x: 0, y: 0, width: 20, height: 20))
        let contentView = NSView(frame: panel.contentView?.bounds ?? NSRect(x: 0, y: 0, width: 320, height: 180))
        contentView.addSubview(probeView)
        panel.contentView = contentView
        defer { panel.close() }

        #expect(panel.makeFirstResponder(probeView))
        #expect(panel.firstResponder === probeView)

        #expect(panel.resignFocusedControl())
        #expect(panel.firstResponder !== probeView)
    }

    @Test func hudPanelKeepsFocusedControlWhenClickStaysInsideIt() throws {
        let panel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 180),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        let probeView = FirstResponderProbeView(frame: NSRect(x: 40, y: 40, width: 80, height: 30))
        let contentView = NSView(frame: panel.contentView?.bounds ?? NSRect(x: 0, y: 0, width: 320, height: 180))
        contentView.addSubview(probeView)
        panel.contentView = contentView
        defer { panel.close() }

        #expect(panel.makeFirstResponder(probeView))

        let insideEvent = try #require(NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: NSPoint(x: 60, y: 55),
            modifierFlags: [],
            timestamp: 0,
            windowNumber: panel.windowNumber,
            context: nil,
            eventNumber: 0,
            clickCount: 1,
            pressure: 1
        ))
        #expect(panel.clickHitsFocusedControl(insideEvent))

        let outsideEvent = try #require(NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: NSPoint(x: 10, y: 10),
            modifierFlags: [],
            timestamp: 0,
            windowNumber: panel.windowNumber,
            context: nil,
            eventNumber: 0,
            clickCount: 1,
            pressure: 1
        ))
        #expect(!panel.clickHitsFocusedControl(outsideEvent))
    }

    @MainActor @Test func selectionDefaultsForHudButOnlyExplicitSelectionPersists() {
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "older", status: "completed", updatedAt: "2026-05-01T00:00:01.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "newer", status: "completed", updatedAt: "2026-05-01T00:00:05.000Z"))))

        #expect(viewModel.selectedSession?.id == "newer")
        #expect(selection.selectedSessionID == nil)

        viewModel.select(sessionID: "older")
        #expect(selection.selectedSessionID == "older")
    }

    @MainActor @Test func requestOpenSessionPublishesFreshRequestAndSelectsExistingSession() throws {
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "notified", status: "completed"))))

        viewModel.requestOpenSession(sessionID: "notified")
        let firstRequest = try #require(viewModel.openSessionRequest)
        #expect(firstRequest.sessionID == "notified")
        #expect(firstRequest.action == .open)
        #expect(selection.selectedSessionID == "notified")

        viewModel.requestOpenSession(sessionID: "notified")
        let secondRequest = try #require(viewModel.openSessionRequest)
        #expect(secondRequest.sessionID == "notified")
        #expect(secondRequest.action == .open)
        #expect(secondRequest.id != firstRequest.id)
    }

    @MainActor @Test func requestCloseSessionPublishesTargetedCloseWithoutChangingSelection() throws {
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: selection
        )
        viewModel.apply(.protocolEvent(.fixture(
            eventJSON: events.sessionUpdated(id: "existing-selection", status: "running")
        )))
        viewModel.select(sessionID: "existing-selection")

        viewModel.requestCloseSession(sessionID: "notified", targetDisplayID: 42)

        let request = try #require(viewModel.openSessionRequest)
        #expect(request.sessionID == "notified")
        #expect(request.targetDisplayID == 42)
        #expect(request.action == .close)
        #expect(selection.selectedSessionID == "existing-selection")
    }

    @Test func requestOpenSessionStillPublishesWhenSessionArrivesLater() throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.requestOpenSession(sessionID: "not-yet-loaded")

        #expect(viewModel.openSessionRequest?.sessionID == "not-yet-loaded")
    }

    @MainActor @Test func screenContextTargetDoesNotAttachToComposerFollowUp() async throws {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-screen", status: "completed"))))

        viewModel.toggleScreenContextTarget(sessionID: "pickle-screen")
        #expect(viewModel.screenContextTargetSessionID == "pickle-screen")
        #expect(selection.screenContextTargetSessionID == "pickle-screen")

        try await viewModel.followUp(text: "일반 카드 팔로업", sessionID: "pickle-screen")

        #expect(client.sentCommands.last?.type == .followUp)
        #expect(client.sentCommands.last?.context == nil)
        #expect(viewModel.screenContextTargetSessionID == "pickle-screen")
        #expect(selection.screenContextTargetSessionID == "pickle-screen")
    }

    @MainActor @Test func screenContextTargetDoesNotAttachToComposerSteer() async throws {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-running", status: "running"))))

        viewModel.toggleScreenContextTarget(sessionID: "pickle-running")
        try await viewModel.steer(text: "일반 카드 스티어", sessionID: "pickle-running")

        #expect(client.sentCommands.last?.type == .steer)
        #expect(client.sentCommands.last?.context == nil)
        #expect(viewModel.screenContextTargetSessionID == "pickle-running")
        #expect(selection.screenContextTargetSessionID == "pickle-running")
    }

    @MainActor @Test func toggleScreenContextTargetArmsOneShotByDefault() {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-sticky", status: "completed"))))

        viewModel.toggleScreenContextTarget(sessionID: "pickle-sticky")

        #expect(viewModel.screenContextTargetSessionID == "pickle-sticky")
        #expect(viewModel.screenContextTargetSticky == false)
        #expect(selection.screenContextTargetSticky == false)
    }

    @MainActor @Test func armScreenContextTargetStickyPersistsAcrossDisarmRequests() {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-locked", status: "completed"))))

        viewModel.armScreenContextTarget(sessionID: "pickle-locked", sticky: true)

        #expect(viewModel.screenContextTargetSessionID == "pickle-locked")
        #expect(viewModel.screenContextTargetSticky == true)
        #expect(selection.screenContextTargetSessionID == "pickle-locked")
        #expect(selection.screenContextTargetSticky == true)
    }

    @MainActor @Test func armScreenContextTargetBumpsCollapseToken() {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-token", status: "completed"))))

        let before = viewModel.screenContextArmCollapseToken
        viewModel.toggleScreenContextTarget(sessionID: "pickle-token")
        let afterTap = viewModel.screenContextArmCollapseToken
        viewModel.armScreenContextTarget(sessionID: "pickle-token", sticky: true)
        let afterSticky = viewModel.screenContextArmCollapseToken

        #expect(before != afterTap)
        #expect(afterTap != afterSticky)
    }

    @MainActor @Test func toggleStickyScreenContextTargetPromotesOneShotTarget() {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-menu", status: "completed"))))

        viewModel.toggleScreenContextTarget(sessionID: "pickle-menu")
        viewModel.toggleStickyScreenContextTarget(sessionID: "pickle-menu")

        #expect(viewModel.screenContextTargetSessionID == "pickle-menu")
        #expect(viewModel.screenContextTargetSticky == true)
        #expect(selection.screenContextTargetSticky == true)
    }

    @MainActor @Test func toggleStickyScreenContextTargetClearsCurrentStickyTarget() {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-menu", status: "completed"))))
        viewModel.armScreenContextTarget(sessionID: "pickle-menu", sticky: true)

        viewModel.toggleStickyScreenContextTarget(sessionID: "pickle-menu")

        #expect(viewModel.screenContextTargetSessionID == nil)
        #expect(viewModel.screenContextTargetSticky == false)
        #expect(selection.screenContextTargetSessionID == nil)
        #expect(selection.screenContextTargetSticky == false)
    }

    @MainActor @Test func armingAnotherPickleReplacesStickyTarget() {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-a", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-b", status: "completed"))))

        viewModel.armScreenContextTarget(sessionID: "pickle-a", sticky: true)
        viewModel.toggleScreenContextTarget(sessionID: "pickle-b")

        #expect(viewModel.screenContextTargetSessionID == "pickle-b")
        #expect(viewModel.screenContextTargetSticky == false)
        #expect(selection.screenContextTargetSessionID == "pickle-b")
        #expect(selection.screenContextTargetSticky == false)
    }

    @MainActor @Test func clearScreenContextTargetResetsStickyFlag() {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-clear", status: "completed"))))

        viewModel.armScreenContextTarget(sessionID: "pickle-clear", sticky: true)
        viewModel.clearScreenContextTarget(sessionID: "pickle-clear")

        #expect(viewModel.screenContextTargetSessionID == nil)
        #expect(viewModel.screenContextTargetSticky == false)
        #expect(selection.screenContextTargetSessionID == nil)
        #expect(selection.screenContextTargetSticky == false)
    }

    @Test func archivedSessionsStayHiddenAcrossSnapshots() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "main-1", title: "Main", status: "completed"))))
        try await settle()

        viewModel.archive(sessionID: "pickle-1")
        // setSessionArchived 명령 송신은 Task로 분리돼 archiveStore보다 늦게 도착함.
        // 가장 늦은 효과(client.sentCommands)를 predicate로 잡아야 후속 require가
        // 안전.
        try await wait { client.sentCommands.contains { $0.type == .setSessionArchived } }
        #expect(archiveStore.archivedSessionIDs == ["pickle-1"])
        #expect(viewModel.sessions.map(\.id) == ["main-1"])
        let archiveCommand = try #require(client.sentCommands.first { $0.type == .setSessionArchived })
        #expect(archiveCommand.sessionId == "pickle-1")
        #expect(archiveCommand.archived == true)

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", summary: "Updated"))))
        // 아카이브 카드 lastSummary 갱신이 sessions 재정렬보다 늦게 도착하므로
        // 그 조건을 predicate로 잡아야 안전.
        try await wait { viewModel.archivedSessions.first(where: { $0.id == "pickle-1" })?.lastSummary == "Updated" }
        #expect(viewModel.sessions.map(\.id) == ["main-1"])
        #expect(viewModel.archivedSessions.first(where: { $0.id == "pickle-1" })?.lastSummary == "Updated")
    }

    @MainActor @Test func archivingShellSessionClosesItBeforeMovingTheCardToArchivedState() throws {
        let host = ShellArchiveProcessHost()
        let fontScalePersister = PickyTerminalFontScalePersister(load: { 1 }, save: { _ in })
        var shellSession: PickyShellTerminalSession?
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: FakeArchiveStore(),
            shellTerminalSessionFactory: { session in
                let created = PickyShellTerminalSession(
                    sessionID: session.id,
                    title: session.title,
                    cwd: session.cwd,
                    fontScalePersister: fontScalePersister,
                    processHost: host
                )
                shellSession = created
                return created
            }
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "shell-archive", status: "completed"))))
        let session = try #require(viewModel.sessions.first)
        let allocatedSession = viewModel.shellTerminalSession(for: session)
        allocatedSession.attach()
        var wasActiveWhenTerminated: Bool?
        host.onTerminate = {
            wasActiveWhenTerminated = viewModel.sessions.contains(where: { $0.id == "shell-archive" })
        }

        viewModel.archive(sessionID: "shell-archive")

        #expect(shellSession === allocatedSession)
        #expect(host.startCount == 1)
        #expect(host.terminateCount == 1)
        #expect(wasActiveWhenTerminated == true)
        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.map(\.id) == ["shell-archive"])
    }

    @MainActor @Test func bootstrapCompletionPrunesManualArchiveIDsForRemovedSessions() {
        let archiveStore = FakeArchiveStore()
        archiveStore.manuallyArchivedSessionIDs = ["alive", "ghost"]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "alive", status: "running"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: ["ghost"]))

        #expect(archiveStore.manuallyArchivedSessionIDs == ["alive"])
    }

    @MainActor @Test func sessionSnapshotHydratesArchivedFromDaemonFlagWhenLocalStateEmpty() {
        // Simulates a Picky restart where local UserDefaults `manuallyArchivedSessionIDs`
        // is empty (e.g. cleared, fresh container) but the daemon still has sessions
        // persisted with `archived: true`. Without the snapshot-time hydration, every
        // archived session would resurface in the active dock.
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "archived-1", status: "completed", archived: true))))

        #expect(viewModel.sessions.map(\.id) == [])
        #expect(viewModel.archivedSessions.map(\.id) == ["archived-1"])
        #expect(archiveStore.manuallyArchivedSessionIDs == ["archived-1"])
    }

    @MainActor @Test func emptyBootstrapCompletionDoesNotWipeManualArchiveIDs() {
        // Guards against the regression where a bootstrap that hydrated no
        // sessions (transient or partial) would intersect
        // manuallyArchivedSessionIDs with an empty universe and wipe every
        // archived ID from UserDefaults.
        let archiveStore = FakeArchiveStore()
        archiveStore.manuallyArchivedSessionIDs = ["keep-1", "keep-2"]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )

        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        #expect(archiveStore.manuallyArchivedSessionIDs == ["keep-1", "keep-2"])
    }

    @Test func archiveReleasesChildAfterUndoWindowExpires() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let releaser = FakeChildSessionReleaser()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore,
            childSessionReleaser: releaser,
            archiveCommitDelayNanoseconds: 50_000_000
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        try await settle()

        viewModel.archive(sessionID: "pickle-1")
        #expect(releaser.releasedSessionIDs.isEmpty)

        try await wait { releaser.releasedSessionIDs == ["pickle-1"] }
        #expect(releaser.releasedSessionIDs == ["pickle-1"])
    }

    /// The CLI (or a phone) archives a Pickle without this app's undo window: its projection says archived, the app made no intent
    /// of its own, and the finished Pickle's child is released as soon as it arrives.
    @Test func anArchiveAnotherClientMadeReleasesTheFinishedPicklesChildAtOnce() async throws {
        let client = FakePickyAgentClient()
        let releaser = FakeChildSessionReleaser()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: FakeArchiveStore(),
            childSessionReleaser: releaser,
            archiveCommitDelayNanoseconds: 60_000_000_000
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        try await settle()
        #expect(releaser.releasedSessionIDs.isEmpty)

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "pickle-1", status: "completed", archived: true))))

        try await wait { releaser.releasedSessionIDs == ["pickle-1"] }
        #expect(viewModel.archivedSessions.map(\.id) == ["pickle-1"])
    }

    @Test func archiveKeepsRunningChildAfterUndoWindowExpires() async throws {
        let archiveStore = FakeArchiveStore()
        let releaser = FakeChildSessionReleaser()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore,
            childSessionReleaser: releaser,
            archiveCommitDelayNanoseconds: 50_000_000
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running"))))

        viewModel.archive(sessionID: "pickle-1")

        // The undo window's commit has run (it clears its entry before deciding),
        // so the running Pickle really stayed unreleased after the window.
        try await wait { !viewModel.archiveCoordinator.hasCommit(sessionID: "pickle-1") }
        #expect(!viewModel.archiveCoordinator.hasCommit(sessionID: "pickle-1"))
        #expect(releaser.releasedSessionIDs.isEmpty)
    }

    /// The release decision is made when the undo window expires, not when the archive was requested: a Pickle
    /// that started running again during the window keeps its child.
    @Test func archiveKeepsTheChildOfAPickleThatStartedRunningDuringTheUndoWindow() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let releaser = FakeChildSessionReleaser()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore,
            childSessionReleaser: releaser,
            archiveCommitDelayNanoseconds: 150_000_000
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        try await settle()

        viewModel.archive(sessionID: "pickle-1")
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1",
            title: "Pickle",
            status: "running",
            updatedAt: "2026-05-01T00:00:05.000Z"
        ))))

        // Past the 150ms commit delay, so the commit really ran and chose not to release.
        try await wait {
            !viewModel.archiveCoordinator.hasCommit(sessionID: "pickle-1")
                && viewModel.archivedSessions.first(where: { $0.id == "pickle-1" })?.status == .running
        }
        #expect(!viewModel.archiveCoordinator.hasCommit(sessionID: "pickle-1"))
        #expect(viewModel.archivedSessions.first(where: { $0.id == "pickle-1" })?.status == .running)
        #expect(releaser.releasedSessionIDs.isEmpty)
    }

    @Test func archiveReleasesRunningChildWhenItCompletesAfterUndoWindowExpires() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let releaser = FakeChildSessionReleaser()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore,
            childSessionReleaser: releaser,
            archiveCommitDelayNanoseconds: 50_000_000
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running"))))
        try await settle()

        viewModel.archive(sessionID: "pickle-1")
        try await wait { !viewModel.archiveCoordinator.hasCommit(sessionID: "pickle-1") }
        #expect(!viewModel.archiveCoordinator.hasCommit(sessionID: "pickle-1"))
        #expect(releaser.releasedSessionIDs.isEmpty)

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1",
            title: "Pickle",
            status: "completed",
            updatedAt: "2026-05-01T00:00:05.000Z"
        ))))
        try await wait { releaser.releasedSessionIDs == ["pickle-1"] }

        #expect(releaser.releasedSessionIDs == ["pickle-1"])
    }

    @Test func unarchiveWithinUndoWindowCancelsChildRelease() async throws {
        let archiveStore = FakeArchiveStore()
        let releaser = FakeChildSessionReleaser()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore,
            childSessionReleaser: releaser,
            archiveCommitDelayNanoseconds: 50_000_000
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))

        viewModel.archive(sessionID: "pickle-1")
        viewModel.unarchive(sessionID: "pickle-1")

        // Wait past the 50ms commit delay to prove the scheduled release
        // was truly cancelled by unarchive, not just deferred.
        try await settle()
        #expect(releaser.releasedSessionIDs.isEmpty)
    }

    @Test func unarchiveRestoresSessionAndClearsManualArchiveState() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        try await settle()

        viewModel.archive(sessionID: "pickle-1")
        try await settle()
        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.map(\.id) == ["pickle-1"])

        viewModel.unarchive(sessionID: "pickle-1")
        try await wait { client.sentCommands.contains { $0.type == .setSessionArchived && $0.archived == false } }

        #expect(archiveStore.archivedSessionIDs.isEmpty)
        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        #expect(viewModel.sessions.map(\.id) == ["pickle-1"])
        #expect(viewModel.archivedSessions.isEmpty)
        let unarchiveCommand = try #require(client.sentCommands.last { $0.type == .setSessionArchived })
        #expect(unarchiveCommand.sessionId == "pickle-1")
        #expect(unarchiveCommand.archived == false)
    }

    @Test func deleteArchivedSessionPurgesLocallyAndSendsDaemonCommand() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        try await settle()

        viewModel.archive(sessionID: "pickle-1")
        try await settle()
        #expect(viewModel.archivedSessions.map(\.id) == ["pickle-1"])

        viewModel.deleteArchivedSession(sessionID: "pickle-1")
        try await wait { viewModel.archivedSessions.isEmpty && client.sentCommands.contains { $0.type == .deleteSession } }

        #expect(viewModel.archivedSessions.isEmpty)
        #expect(viewModel.sessions.isEmpty)
        #expect(archiveStore.archivedSessionIDs.isEmpty)
        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        let deleteCommand = try #require(client.sentCommands.last { $0.type == .deleteSession })
        #expect(deleteCommand.sessionId == "pickle-1")
    }

    @Test func deleteAllArchivedSessionsDeletesEveryArchivedRow() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        let terminalIDs: Set<String> = ["completed", "failed", "cancelled", "blocked"]
        let activeIDs: Set<String> = ["queued", "running", "waiting_for_input"]
        for status in terminalIDs.union(activeIDs).sorted() {
            client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: status, title: status, status: status))))
            try await settle()
            viewModel.archive(sessionID: status)
            try await settle()
        }
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "unarchived", title: "Unarchived", status: "completed"))))
        try await settle()

        viewModel.deleteAllArchivedSessions()
        try await wait(until: { viewModel.archivedSessions.isEmpty })

        #expect(viewModel.archivedSessions.isEmpty)
        #expect(viewModel.sessions.map(\.id) == ["unarchived"])
        #expect(archiveStore.archivedSessionIDs.isEmpty)
        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        let deleteCommandIDs = Set(client.sentCommands.filter { $0.type == .deleteSession }.compactMap(\.sessionId))
        #expect(deleteCommandIDs == terminalIDs.union(activeIDs))
    }

    @Test(arguments: ["queued", "running", "waiting_for_input"])
    func deleteArchivedSessionDeletesActiveArchivedRow(status: String) async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: status))))
        try await settle()
        viewModel.archive(sessionID: "pickle-1")
        try await settle()

        viewModel.deleteArchivedSession(sessionID: "pickle-1")
        try await wait(until: { viewModel.archivedSessions.isEmpty })

        #expect(viewModel.archivedSessions.isEmpty)
        #expect(archiveStore.archivedSessionIDs.isEmpty)
        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        #expect(client.sentCommands.contains { $0.type == .deleteSession && $0.sessionId == "pickle-1" })
    }

    @Test func deleteArchivedSessionRetainsRowWhenTransportFails() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        try await settle()
        viewModel.archive(sessionID: "pickle-1")
        try await wait { client.sentCommands.contains { $0.type == .setSessionArchived } }
        client.shouldThrowOnSend = true

        viewModel.deleteArchivedSession(sessionID: "pickle-1")
        try await wait { viewModel.lastError != nil }

        #expect(viewModel.archivedSessions.map(\.id) == ["pickle-1"])
        #expect(archiveStore.archivedSessionIDs == ["pickle-1"])
        #expect(archiveStore.manuallyArchivedSessionIDs == ["pickle-1"])
        #expect(viewModel.lastError != nil)
    }

    @Test func deleteArchivedSessionIgnoresUnarchivedTerminalRow() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: FakeArchiveStore()
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed"))))
        try await settle()

        viewModel.deleteArchivedSession(sessionID: "pickle-1")
        try await settle()

        #expect(viewModel.sessions.map(\.id) == ["pickle-1"])
        #expect(!client.sentCommands.contains { $0.type == .deleteSession })
    }

    @Test func deleteAllArchivedSessionsIsSafeNoOpWhenArchiveIsEmpty() async throws {
        // Header-level "Delete all" should not fire envelopes or mutate state
        // when there are no archived rows — the button is hidden in that
        // case but a misroute (deep link, programmatic call, race) must
        // remain harmless.
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        try await settle()
        #expect(viewModel.archivedSessions.isEmpty)

        viewModel.deleteAllArchivedSessions()
        try await settle()

        #expect(viewModel.archivedSessions.isEmpty)
        #expect(!client.sentCommands.contains { $0.type == .deleteSession })
    }

    // MARK: - Manual dock reorder

    @MainActor @Test func moveSessionSeedsManualOrderAndReorders() {
        let orderStore = FakeManualOrderStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: FakeArchiveStore(),
            manualOrderStore: orderStore
        )
        // Three sessions arrive with createdAt newest → oldest = a > b > c.
        // Default order (no drag yet): sessions = [a, b, c] (newest first).
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "c", title: "C", status: "running", createdAt: "2026-05-01T00:00:00.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "b", title: "B", status: "running", createdAt: "2026-05-01T00:00:10.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "a", title: "A", status: "running", createdAt: "2026-05-01T00:00:20.000Z"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        #expect(viewModel.sessions.map(\.id) == ["a", "b", "c"]) // newest first, no manual order yet
        #expect(orderStore.manualOrder.isEmpty)

        // Visible order = sessions.reversed() = [c, b, a]. Drag the icon at
        // visual idx 2 (a) to visual idx 0. Standard move semantics: visible
        // becomes [a, c, b]. Reversing back to underlying sessions order gives
        // [b, c, a].
        let moved = viewModel.moveSession(sessionID: "a", toVisibleIndex: 0)
        #expect(moved)
        #expect(viewModel.sessions.map(\.id) == ["b", "c", "a"])
        // manualOrder mirrors sessions order (newest position first).
        #expect(orderStore.manualOrder == ["b", "c", "a"])
    }

    @MainActor @Test func moveSessionIsNoOpWhenTargetEqualsCurrentIndex() {
        let orderStore = FakeManualOrderStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: FakeArchiveStore(),
            manualOrderStore: orderStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "a", title: "A", status: "running", createdAt: "2026-05-01T00:00:00.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "b", title: "B", status: "running", createdAt: "2026-05-01T00:00:10.000Z"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        // sessions = [b, a]; visible = [a, b]; b's visible idx = 1.
        let didMove = viewModel.moveSession(sessionID: "b", toVisibleIndex: 1)
        #expect(!didMove)
        // Stays in the no-manual-order baseline.
        #expect(orderStore.manualOrder.isEmpty)
    }

    @MainActor @Test func newSessionLandsOnVisualEndAfterManualReorder() {
        let orderStore = FakeManualOrderStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: FakeArchiveStore(),
            manualOrderStore: orderStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "b", title: "B", status: "running", createdAt: "2026-05-01T00:00:00.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "a", title: "A", status: "running", createdAt: "2026-05-01T00:00:10.000Z"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        // sessions = [a, b]; visible = [b, a]. Reorder a to visible idx 0.
        _ = viewModel.moveSession(sessionID: "a", toVisibleIndex: 0)
        #expect(viewModel.sessions.map(\.id) == ["b", "a"]) // manual order locked

        // A brand new session arrives. It must land at the visually-end slot
        // (= sessions[0]) regardless of where the user dragged existing ones.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "new", title: "New", status: "running", createdAt: "2026-05-01T00:00:20.000Z"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        #expect(viewModel.sessions.map(\.id) == ["new", "b", "a"])
        #expect(orderStore.manualOrder == ["new", "b", "a"])
    }

    @MainActor @Test func archivePrunesManualOrderEntryWhenSessionLeavesUniverse() {
        let orderStore = FakeManualOrderStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: FakeArchiveStore(),
            manualOrderStore: orderStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "b", title: "B", status: "completed", createdAt: "2026-05-01T00:00:00.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "a", title: "A", status: "completed", createdAt: "2026-05-01T00:00:10.000Z"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        _ = viewModel.moveSession(sessionID: "a", toVisibleIndex: 0) // seed + reorder
        #expect(orderStore.manualOrder == ["b", "a"])

        viewModel.archive(sessionID: "a")

        // "a" left the active+archived universe (archive moves it to archived
        // pool which is still in universe — we keep its slot so unarchive
        // restores). Verify the still-active id ordering survives.
        #expect(viewModel.sessions.map(\.id) == ["b"])
        #expect(orderStore.manualOrder.contains("b"))
    }

    @MainActor @Test func resetManualSessionOrderRestoresCreatedAtFallback() {
        let orderStore = FakeManualOrderStore()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: FakeArchiveStore(),
            manualOrderStore: orderStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "b", title: "B", status: "running", createdAt: "2026-05-01T00:00:00.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "a", title: "A", status: "running", createdAt: "2026-05-01T00:00:10.000Z"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        _ = viewModel.moveSession(sessionID: "a", toVisibleIndex: 0)
        #expect(viewModel.sessions.map(\.id) == ["b", "a"]) // locked to manual order

        viewModel.resetManualSessionOrder()

        #expect(orderStore.manualOrder.isEmpty)
        #expect(viewModel.sessions.map(\.id) == ["a", "b"]) // fallback to createdAt desc
    }

    @MainActor @Test func manualOrderStoreSeedsInitialState() {
        let orderStore = FakeManualOrderStore()
        // Persisted manual order from a previous session.
        orderStore.manualOrder = ["c", "a", "b"]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: FakeArchiveStore(),
            manualOrderStore: orderStore
        )
        // Hydrate all three sessions through the bootstrap snapshot stream —
        // mirrors how production delivers the initial state after connect,
        // where manualOrder must be applied wholesale before any per-id
        // pruning would drop entries.
        for (id, title, createdAt) in sessionSeedRows {
            viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
                id: id,
                title: title,
                status: "running",
                summary: id,
                createdAt: createdAt,
                updatedAt: createdAt
            ))))
        }
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        // Order from store wins, not createdAt.
        #expect(viewModel.sessions.map(\.id) == ["c", "a", "b"])
    }

    // MARK: - Dock layout from the Host

    private struct DockHarness {
        let viewModel: PickySessionListViewModel
        let host: DockHostDouble
        let client: FakePickyAgentClient
        let copyStore: FakeDockLayoutCopyStore
        let orderStore: FakeManualOrderStore
    }

    private func makeDockHarness(
        copy: PickyDockLayout = .empty,
        needsExpandMigration: Bool = false,
        hostLayout: PickyDockLayout = .empty,
        hostSeeded: Bool = true,
        manualOrder: [String] = [],
        archiveStore: FakeArchiveStore = FakeArchiveStore()
    ) -> DockHarness {
        let client = FakePickyAgentClient()
        let copyStore = FakeDockLayoutCopyStore(layout: copy, needsExpandMigration: needsExpandMigration)
        let orderStore = FakeManualOrderStore()
        orderStore.manualOrder = manualOrder
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: FakeSelectionStore(),
            archiveStore: archiveStore,
            manualOrderStore: orderStore,
            dockLayoutStore: copyStore
        )
        let host = DockHostDouble(layout: hostLayout, seeded: hostSeeded)
        host.attach(viewModel)
        host.install(on: client)
        return DockHarness(viewModel: viewModel, host: host, client: client, copyStore: copyStore, orderStore: orderStore)
    }

    private func seedSessions(_ rows: [(id: String, title: String, createdAt: String)], into viewModel: PickySessionListViewModel) {
        for (id, title, createdAt) in rows {
            viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
                id: id, title: title, status: "running", summary: id, createdAt: createdAt, updatedAt: createdAt
            ))))
        }
    }

    private func entries(_ ids: String...) -> PickyDockLayout {
        PickyDockLayout(entries: ids.map { .session(id: $0) })
    }

    /// The first screen shows the order the Host holds, not the copy the app had.
    @MainActor @Test func theDockShowsTheHostsStoredOrderOnceItsSnapshotArrives() {
        let h = makeDockHarness(copy: entries("a", "b", "c"), hostLayout: entries("c", "a", "b"))
        #expect(h.viewModel.dockLayout.testShape == ["a", "b", "c"])

        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)

        #expect(h.viewModel.dockLayout.testShape == ["c", "a", "b"])
        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["c", "a", "b"])
        // The copy is kept in step, write-only.
        #expect(h.copyStore.mirroredLayouts.last?.testShape == ["c", "a", "b"])
    }

    @MainActor @Test func aHostThatHoldsNoLayoutYetLeavesTheDockOnTheCopy() {
        let h = makeDockHarness(copy: entries("a", "b"), hostLayout: .empty, hostSeeded: false)
        h.host.connect()
        #expect(h.viewModel.dockLayout.testShape == ["a", "b"])
        #expect(h.copyStore.mirroredLayouts.isEmpty)
    }

    @MainActor @Test func theCopyShowsGroupsExpandedWhileTheMigrationIsOwed() {
        let collapsed = PickyDockLayout(entries: [.group(PickyDockGroup(id: "g", name: "G", memberSessionIDs: ["a"], isCollapsed: true))])
        let h = makeDockHarness(copy: collapsed, needsExpandMigration: true, hostSeeded: false)
        #expect(h.viewModel.dockLayout.groups.first?.isCollapsed == false)
    }

    // MARK: Seeding

    @MainActor @Test func theSeedHandsOverTheCopyOnceWithWhatOnlyTheAppKnows() async throws {
        let archiveStore = FakeArchiveStore()
        let h = makeDockHarness(
            copy: PickyDockLayout(entries: [.session(id: "a"), .group(PickyDockGroup(id: "g", name: "G", memberSessionIDs: ["b"]))]),
            needsExpandMigration: true,
            hostLayout: .empty,
            hostSeeded: false,
            manualOrder: ["c", "b", "a"],
            archiveStore: archiveStore
        )
        h.host.reply = { _ in .layout(PickyDockLayout(entries: [.session(id: "a"), .group(PickyDockGroup(id: "g", name: "G", memberSessionIDs: ["b"])), .session(id: "c"), .session(id: "d")])) }
        h.host.connect()
        // Newest last: d (newest) is archived, c is active, and neither is in the copy.
        seedSessions([("a", "A", "2026-05-01T00:00:00.000Z"), ("b", "B", "2026-05-01T00:00:10.000Z"), ("c", "C", "2026-05-01T00:00:20.000Z")], into: h.viewModel)
        archiveStore.manuallyArchivedSessionIDs = ["d"]
        h.viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "d", title: "D", status: "completed", summary: "d", createdAt: "2026-05-01T00:00:30.000Z", updatedAt: "2026-05-01T00:00:30.000Z"))))

        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await wait { h.copyStore.expandMigrationMarkedDone }

        let seeds = h.host.commands(ofType: .seedDockLayout)
        #expect(seeds.count == 1)
        let seed = try #require(seeds.first)
        #expect(seed.layout?.testShape == ["a", "g[b]"])
        #expect(seed.expandAllGroups == true)
        #expect(seed.legacyManualOrder == ["c", "b", "a"])
        #expect(seed.appendOrder == ["c", "d"])
        // Once the Host holds the layout the dock draws it, and the copy follows.
        #expect(h.viewModel.dockLayout.testShape == ["a", "g[b]", "c", "d"])
        #expect(h.copyStore.mirroredLayouts.last?.testShape == ["a", "g[b]", "c", "d"])

        // A second completion on the same connection does not hand over again.
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await Task.sleep(for: .milliseconds(50))
        #expect(h.host.commands(ofType: .seedDockLayout).count == 1)
    }

    @MainActor @Test func aSeededHostIsNeverSeededAgain() async throws {
        let h = makeDockHarness(copy: entries("stale"), hostLayout: entries("a", "b", "c"), hostSeeded: true)
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await Task.sleep(for: .milliseconds(50))
        #expect(h.host.commands.isEmpty)
        #expect(h.viewModel.dockLayout.testShape == ["a", "b", "c"])
    }

    @MainActor @Test func aSeedTheHostRefusesIsNotRetriedInALoopAndLeavesTheCopyOnScreen() async throws {
        let h = makeDockHarness(copy: entries("a", "b", "c"), hostLayout: .empty, hostSeeded: false)
        h.host.reply = { _ in .reject(code: "invalidCommand", message: "no") }
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await wait { h.host.commands.count == 1 }
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await Task.sleep(for: .milliseconds(50))
        #expect(h.host.commands.count == 1)
        #expect(h.viewModel.dockLayout.testShape == ["a", "b", "c"])
        #expect(!h.copyStore.expandMigrationMarkedDone)
    }

    @MainActor @Test func seedingStartsAgainOnTheNextConnection() async throws {
        let h = makeDockHarness(copy: entries("a"), hostLayout: .empty, hostSeeded: false)
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await wait { h.host.commands.count == 1 }
        h.host.disconnect()
        h.host.connect()
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        try await wait { h.host.commands.count == 2 }
        #expect(h.host.commands.map(\.type) == [.seedDockLayout, .seedDockLayout])
    }

    // MARK: Changes need a Host that holds the layout

    @MainActor @Test func changesAreRefusedBeforeASnapshotAndWhileTheHostHoldsNoLayout() async throws {
        let h = makeDockHarness(copy: entries("a", "b"), hostLayout: entries("a", "b"), hostSeeded: false)
        h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 1))
        h.viewModel.renameDockGroup(id: "g", to: "x")
        #expect(h.viewModel.createDockGroup(name: "G").isEmpty == false)
        h.host.connect()
        h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 1))
        try await Task.sleep(for: .milliseconds(50))
        #expect(h.host.commands.isEmpty)
        // A refused drop leaves the dock where it was.
        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["a", "b"])
    }

    @MainActor @Test func withoutAConnectionADropGoesBack() async throws {
        let h = makeDockHarness(hostLayout: entries("a", "b"))
        h.host.connect()
        h.host.disconnect()
        h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 1))
        try await Task.sleep(for: .milliseconds(30))
        #expect(h.host.commands.isEmpty)
        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["a", "b"])
    }

    // MARK: A drop stays on screen until the Host answers

    private func dockLayoutsPublished(by viewModel: PickySessionListViewModel, during body: () async throws -> Void) async rethrows -> [[String]] {
        var published: [[String]] = []
        let cancellable = viewModel.dockState.$snapshot.dropFirst().sink { published.append($0.dockLayout.testShape) }
        try await body()
        _ = cancellable
        return published
    }

    @MainActor @Test func aDropIsAnAnchoredMoveThatStaysDrawnUntilTheHostEchoesIt() async throws {
        let h = makeDockHarness(hostLayout: entries("a", "b", "c"))
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)
        h.viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))

        let published = try await dockLayoutsPublished(by: h.viewModel) {
            h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 2))
            // No answer yet: the Host's layout is still the old one and the dock already shows the drop.
            #expect(h.viewModel.dockLayout.testShape == ["a", "b", "c"])
            #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["b", "c", "a"])
            try await wait { h.host.commands.count == 1 }
            h.host.reply = { _ in .silence }
        }
        #expect(published.allSatisfy { $0 != ["a", "b", "c"] }, "the old order was published after the drop: \(published)")

        let move = try #require(h.host.commands(ofType: .moveDockSession).first)
        #expect(move.sessionId == "a")
        #expect(move.destination == .topLevel(.end))

        // The Host answers with the same order: the drop ends without a visible change.
        let echoPublished = try await dockLayoutsPublished(by: h.viewModel) {
            h.host.publishEcho(entries("b", "c", "a"), for: move)
            try await wait { h.viewModel.dockCoordinator.pendingMoves.isEmpty }
        }
        #expect(echoPublished.allSatisfy { $0 == ["b", "c", "a"] }, "\(echoPublished)")
        #expect(h.viewModel.dockLayout.testShape == ["b", "c", "a"])
    }

    @MainActor @Test func anUnrelatedSnapshotDuringTheDropDoesNotEndItOrBringBackTheOldOrder() async throws {
        let h = makeDockHarness(hostLayout: entries("a", "b", "c"))
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)

        let published = try await dockLayoutsPublished(by: h.viewModel) {
            h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 1))
            try await wait { h.host.commands.count == 1 }
            // Another client's change, or the Host appending a new Pickle, arrives first.
            h.host.publish(entries("a", "b", "c", "d"))
        }
        // "a" goes after "b" (the entry now at index 1 of what remains is "c": before "c").
        #expect(published.allSatisfy { $0.first != "a" }, "\(published)")
        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["b", "a", "c", "d"])
        #expect(h.viewModel.dockCoordinator.pendingMoves.count == 1)
    }

    @MainActor @Test func aRefusedDropReturnsToTheHostsLayoutWithoutAnErrorBanner() async throws {
        let h = makeDockHarness(hostLayout: entries("a", "b", "c"))
        h.host.reply = { _ in .reject(code: "dockSessionUnknown", message: "gone") }
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)

        h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 2))
        try await wait { h.viewModel.dockCoordinator.pendingMoves.isEmpty && h.host.commands.count == 1 }

        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["a", "b", "c"])
        #expect(h.viewModel.lastError == nil)
    }

    @MainActor @Test func aDropTheHostNeverAnswersEndsAfterTheTimeout() async throws {
        let h = makeDockHarness(hostLayout: entries("a", "b", "c"))
        h.viewModel.dockCoordinator.moveEchoTimeout = 0.05
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)

        h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 2))
        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["b", "c", "a"])
        try await wait { h.viewModel.dockCoordinator.pendingMoves.isEmpty }

        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["a", "b", "c"])
    }

    @MainActor @Test func aDropIsGivenUpWhenTheConnectionEnds() async throws {
        let h = makeDockHarness(hostLayout: entries("a", "b", "c"))
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)
        h.viewModel.moveSessionInDock(sessionID: "a", to: .topLevel(index: 2))
        try await wait { h.host.commands.count == 1 }

        h.host.disconnect()
        try await wait { h.viewModel.dockCoordinator.pendingMoves.isEmpty }

        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["a", "b", "c"])
    }

    @MainActor @Test func aGroupDropIsAnchoredAndKeptDrawnTheSameWay() async throws {
        let h = makeDockHarness(hostLayout: PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "g", name: "G", memberSessionIDs: [])), .session(id: "a"), .session(id: "b"),
        ]))
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)

        h.viewModel.moveDockGroup(id: "g", toTopLevelIndex: 1)
        #expect(h.viewModel.dockState.snapshot.dockLayout.testShape == ["a", "g[]", "b"])
        try await wait { h.host.commands.count == 1 }
        let move = try #require(h.host.commands(ofType: .moveDockGroup).first)
        #expect(move.groupId == "g")
        #expect(move.placement == .before(anchorID: "b"))
    }

    @MainActor @Test func aMoveIntoAGroupAnchorsOnTheMemberAtThatIndexHiddenOnesIncluded() async throws {
        // "hidden" is archived: not visible, but still a member of the layout and a valid neighbour.
        let h = makeDockHarness(hostLayout: PickyDockLayout(entries: [
            .session(id: "a"), .group(PickyDockGroup(id: "g", name: "G", memberSessionIDs: ["hidden", "b"], isCollapsed: false)),
        ]))
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)

        h.viewModel.moveSessionInDock(sessionID: "a", to: .group(id: "g", memberIndex: 1))
        try await wait { h.host.commands.count == 1 }

        #expect(h.host.commands.first?.destination == .group(id: "g", placement: .before(anchorID: "b")))
    }

    // MARK: Menus send intents

    @MainActor @Test func theDocksMenusSendIntentsAndDrawTheHostsAnswer() async throws {
        let h = makeDockHarness(hostLayout: entries("a", "b"))
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)
        h.host.reply = { command in
            switch command.type {
            case .createDockGroup:
                .layout(PickyDockLayout(entries: [.group(PickyDockGroup(id: command.groupId ?? "", name: command.name ?? "", memberSessionIDs: command.memberSessionIds ?? [], isCollapsed: false)), .session(id: "b")]))
            default: .silence
            }
        }

        let groupID = h.viewModel.createDockGroup(name: "Active", withMemberIDs: ["a"], color: .purple)
        try await wait { h.viewModel.dockLayout.group(withID: groupID) != nil }

        let command = try #require(h.host.commands(ofType: .createDockGroup).first)
        #expect(command.groupId == groupID)
        #expect(command.name == "Active")
        #expect(command.memberSessionIds == ["a"])
        #expect(command.colorRaw == PickyDockGroupColor.purple.rawValue)
        #expect(h.viewModel.dockLayout.testShape == ["\(groupID)[a]", "b"])
    }

    @MainActor @Test func renamingRecoloringAndUngroupingSendTheirIntents() async throws {
        let h = makeDockHarness(hostLayout: PickyDockLayout(entries: [.group(PickyDockGroup(id: "g", name: "G", memberSessionIDs: ["a"]))]))
        h.host.connect()
        h.viewModel.renameDockGroup(id: "g", to: "Work")
        h.viewModel.setDockGroupColor(id: "g", color: .red)
        h.viewModel.setDockGroupCollapsed(id: "g", collapsed: true)
        h.viewModel.removeDockGroup(id: "g", keepMembers: true)
        try await wait { h.host.commands.count == 4 }

        let commands = h.host.commands
        #expect(commands.map(\.type) == [.renameDockGroup, .setDockGroupColor, .setDockGroupCollapsedDefault, .removeDockGroup])
        #expect(commands[0].name == "Work")
        #expect(commands[1].colorRaw == PickyDockGroupColor.red.rawValue)
        #expect(commands[2].isCollapsed == true)
        #expect(commands.allSatisfy { $0.groupId == "g" })
    }

    // MARK: Group archive

    @MainActor @Test func deletingAGroupWithItsPicklesArchivesEachMemberThenRemovesTheGroup() async throws {
        let archiveStore = FakeArchiveStore()
        let h = makeDockHarness(
            hostLayout: PickyDockLayout(entries: [.session(id: "a"), .group(PickyDockGroup(id: "g", name: "G", color: .red, memberSessionIDs: ["b", "c"]))]),
            archiveStore: archiveStore
        )
        h.host.reply = { command in command.type == .removeDockGroup ? .layout(self.entries("a", "b", "c")) : .silence }
        h.host.connect()
        seedSessions(sessionSeedRows, into: h.viewModel)

        h.viewModel.removeDockGroup(id: "g", keepMembers: false)
        try await wait { h.host.commands(ofType: .removeDockGroup).count == 1 }

        let archived = Set(h.client.sentCommands.filter { $0.type == .setSessionArchived && $0.archived == true }.compactMap(\.sessionId))
        #expect(archived == ["b", "c"])
        #expect(archiveStore.manuallyArchivedSessionIDs == ["b", "c"])
        // The members keep the group's former slot: the Host ungroups, it does not drop them.
        #expect(h.viewModel.dockLayout.testShape == ["a", "b", "c"])
    }

    // MARK: Pickles waiting for their group





    @MainActor @Test func copyTerminalResumeCommandUsesCapturedPiSessionFileAndCwd() {
        let notifications = PickyNoopNotificationCenter()
        let clipboard = FakeClipboardWriter()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            clipboardWriter: clipboard
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1",
            title: "Pickle",
            status: "running",
            logs: ["pi session: /tmp/pi-session.jsonl"]
        ))))

        viewModel.copyTerminalResumeCommand(sessionID: "pickle-1")

        #expect(clipboard.copied == ["cd '\(testProjectCwd)' && pi --session '/tmp/pi-session.jsonl'"])
        // Resume command intentionally no longer fires a macOS banner; clipboard write is the
        // only visible feedback so users do not get a redundant notification on every copy.
        #expect(!notifications.delivered.contains(where: { $0.title == "Pi resume command copied" }))
        #expect(viewModel.lastError == nil)
    }

    @MainActor @Test func sessionCardExtractsPiSessionFileFromHandoffTranscript() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pinned-pickle",
            title: "Pinned",
            status: "completed",
            logs: ["source transcript:\n## Source Pi session\n- Session file: /tmp/from-handoff.jsonl"]
        ))))

        #expect(viewModel.sessions.first?.piSessionFilePath == "/tmp/from-handoff.jsonl")
    }

    @Test func authoritativeMembershipRemovalDiscardsStateOfRecreatedSessionID() async throws {
        let client = FakePickyAgentClient()
        let draftStore = FakeComposerDraftStore()
        let attachmentStore = FakeComposerAttachmentDraftStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            composerDraftStore: draftStore,
            composerAttachmentDraftStore: attachmentStore
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "recreated", title: "Old", status: "completed", logs: ["pi session: /tmp/recreated.jsonl"]
        ))))
        viewModel.updateComposerDraft("discard me", sessionID: "recreated")
        viewModel.updateComposerAttachmentPaths(["/tmp/attachment.png"], sessionID: "recreated")
        viewModel.requestOpenSession(sessionID: "recreated")

        viewModel.applySessionProjectionBootstrapCompletion(removedSessionIDs: ["recreated"])
        events.forgetSession("recreated")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "recreated", title: "New", status: "running", logs: ["pi session: /tmp/recreated.jsonl"]
        ))))
        for _ in 0..<8 { await Task.yield() }

        #expect(viewModel.sessions.first?.title == "New")
        #expect(viewModel.persistedComposerDraft(for: "recreated").isEmpty)
        #expect(viewModel.persistedComposerAttachmentPaths(for: "recreated").isEmpty)
        #expect(viewModel.openSessionRequest == nil)
    }

    @Test func manualPiSessionSyncRequestsDaemonReconcileForTheSelectedSession() async throws {
        // The card menu's "Sync from Pi session" is the only remaining way to pull an
        // externally driven `pi --session` transcript back into the HUD card.
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter()
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1",
            title: "Pickle",
            status: "completed",
            logs: ["pi session: /tmp/pi-session.jsonl"]
        ))))

        viewModel.syncTerminalSessionOnce(sessionID: "unknown-pickle")
        viewModel.syncTerminalSessionOnce(sessionID: "pickle-1")
        try await wait { client.sentCommands.contains { $0.type == .syncTerminalSession } }

        let syncCommands = client.sentCommands.filter { $0.type == .syncTerminalSession }
        #expect(syncCommands.map(\.sessionId) == ["pickle-1"])
        #expect(viewModel.lastError == nil)
    }

    @MainActor @Test func terminalSyncOutcomeWithImportsSetsBannerState() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.terminalSessionSyncOutcome(
            sessionId: "pickle-1", baselineFound: true, importedMessageCount: 2
        ))))

        #expect(viewModel.sessions.first?.lastTerminalSyncOutcome?.importedMessageCount == 2)
    }

    @MainActor @Test func terminalSyncOutcomeWithBaselineMissingSetsBannerState() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.terminalSessionSyncOutcome(
            sessionId: "pickle-1", baselineFound: false, importedMessageCount: 0
        ))))

        let outcome = try #require(viewModel.sessions.first?.lastTerminalSyncOutcome)
        #expect(outcome.baselineFound == false)
    }

    @MainActor @Test func terminalSyncOutcomeWithNothingNewIsSuppressed() {
        // baselineFound + 0 imports is the silent "nothing changed" case;
        // suppressing it upstream keeps the HUD from showing a banner that
        // just confirms what the user already saw when the terminal closed.
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.terminalSessionSyncOutcome(
            sessionId: "pickle-1", baselineFound: true, importedMessageCount: 0
        ))))

        #expect(viewModel.sessions.first?.lastTerminalSyncOutcome == nil)
    }

    @MainActor @Test func terminalSyncRecoveryFlipsFailedSessionToCompleted() {
        // Regression: agentd patches `status = "completed"` after a terminal-sync recovery,
        // but the HUD's `canTransition` guard used to reject `failed -> completed`, leaving the
        // composer placeholder stuck on "Send a recovery steer or open terminal" even though
        // the terminal session resolved the failure.
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "failed", summary: "Codex error",
            updatedAt: "2026-05-01T00:00:00.000Z",
            piSessionFilePath: "/tmp/pi-session.jsonl"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "completed", summary: "terminal recovery answer",
            updatedAt: "2026-05-01T00:00:10.000Z",
            piSessionFilePath: "/tmp/pi-session.jsonl"
        ))))

        #expect(viewModel.sessions.first?.status == .completed)
    }

    @MainActor @Test func terminalSyncRecoveryFlipsCancelledSessionToCompleted() {
        // Mirrors the failed -> completed recovery path for cancelled sessions: when the user
        // cancels mid-turn, opens the Pi terminal overlay, finishes the work, and closes the
        // overlay, the imported assistant answer should clear the cancelled status in the HUD.
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "cancelled", summary: "Cancelled by user",
            updatedAt: "2026-05-01T00:00:00.000Z",
            piSessionFilePath: "/tmp/pi-session.jsonl"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "completed", summary: "terminal recovery answer",
            updatedAt: "2026-05-01T00:00:10.000Z",
            piSessionFilePath: "/tmp/pi-session.jsonl"
        ))))

        #expect(viewModel.sessions.first?.status == .completed)
    }

    @MainActor @Test func completedSessionDoesNotRegressToFailedFromStaleSnapshot() {
        // The recovery direction is opened up but the reverse is still guarded so a delayed
        // failure snapshot can't undo a real completion that the HUD already rendered.
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "running", piSessionFilePath: "/tmp/pi-session.jsonl"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "completed", summary: "Done",
            updatedAt: "2026-05-01T00:00:10.000Z",
            piSessionFilePath: "/tmp/pi-session.jsonl",
            seq: 2
        ))))
        // The delayed failure frame carries a revision the cursor has already
        // passed, which is how v2 rejects an out-of-order status.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "failed", summary: "Late failure snapshot",
            updatedAt: "2026-05-01T00:00:20.000Z",
            piSessionFilePath: "/tmp/pi-session.jsonl",
            seq: 1
        ))))

        #expect(viewModel.sessions.first?.status == .completed)
    }

    @MainActor @Test func completedSessionShowsNewAsyncAttentionButRejectsOlderSnapshot() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        let attention = #"{"tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":1,"attentionCount":1,"workRevision":2,"canReleaseRuntime":false}"#
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "completed", updatedAt: "2026-05-01T00:00:10.000Z", piSessionFilePath: "/tmp/pi-session.jsonl"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "blocked", summary: "Async execution outcome unknown", updatedAt: "2026-05-01T00:00:11.000Z",
            piSessionFilePath: "/tmp/pi-session.jsonl", asyncWorkSummaryJSON: attention, seq: 2
        ))))
        #expect(viewModel.sessions.first?.status == .blocked)
        #expect(viewModel.sessions.first?.asyncWorkSummary?.attentionCount == 1)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pickle-1", status: "completed", updatedAt: "2026-05-01T00:00:09.000Z", piSessionFilePath: "/tmp/pi-session.jsonl", seq: 1
        ))))
        #expect(viewModel.sessions.first?.status == .blocked)
    }

    @Test func terminalCommandShellQuotesPaths() throws {
        let cliCommand = PickyPiTerminalCommand.makeCliResumeCommand(
            sessionFilePath: "/tmp/pi session's.jsonl",
            cwd: "/Users/example/Project Folder"
        )

        #expect(cliCommand == "cd '/Users/example/Project Folder' && pi --session '/tmp/pi session'\\''s.jsonl'")
    }

    @Test func terminalCommandDefaultsBlankCwdToHomeDirectory() throws {
        #expect(PickyPiTerminalCommand.workingDirectory(from: "  ") == FileManager.default.homeDirectoryForCurrentUser.path)
    }

    @Test func shellTerminalCommandResolvesShellAndWorkingDirectory() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("picky-shell-terminal-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        #expect(PickyShellTerminalCommand.resolvedShell(environment: ["SHELL": "/bin/sh"]) == "/bin/sh")
        #expect(PickyShellTerminalCommand.resolvedShell(environment: ["SHELL": "/definitely/missing-shell"]) == "/bin/bash")
        #expect(PickyShellTerminalCommand.workingDirectory(from: directory.path) == directory.path)
        #expect(PickyShellTerminalCommand.workingDirectory(from: directory.appendingPathComponent("missing").path) == FileManager.default.homeDirectoryForCurrentUser.path)
    }

    @Test func shellTerminalEnvironmentPrependsFinderSafePath() throws {
        let environment = PickyShellTerminalCommand.makeEnvironment([
            "PATH": "/custom/bin",
            "LANG": "ko_KR.UTF-8",
        ])

        #expect(environment.contains("PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/custom/bin"))
        #expect(environment.contains("TERM=xterm-256color"))
        #expect(environment.contains("COLORTERM=truecolor"))
        #expect(environment.contains("LANG=ko_KR.UTF-8"))
        #expect(environment.contains("LC_CTYPE=en_US.UTF-8"))
    }

    @MainActor @Test func extensionUiLogsAreHiddenFromRecentLogPreview() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            status: "running",
            logs: ["visible log", "extension ui: setWidget"]
        ))))

        #expect(viewModel.sessions.first?.logPreview == "visible log")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionLog(sessionId: "session-1", line: "extension ui: notify"))))
        #expect(viewModel.sessions.first?.logPreview == "visible log")

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionLog(sessionId: "session-1", line: "done"))))
        #expect(viewModel.sessions.first?.logPreview == "done")
    }

    @MainActor @Test func sessionCardsExposeLastRequestAndCompactCwd() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            status: "running",
            logs: ["Picky handoff: initial screen check", "steer: summarize the failing case"],
            lastRequest: "summarize the failing case"
        ))))

        let expectedCompactCwd = testProjectCwd.replacingOccurrences(of: NSHomeDirectory(), with: "~", options: .anchored)
        #expect(viewModel.sessions.first?.lastRequestText == "summarize the failing case")
        #expect(viewModel.sessions.first?.compactCwdDescription == expectedCompactCwd)

        // Log copy alone must not change the request; the typed field does.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionLog(sessionId: "session-1", line: "steer: include CWD in the HUD"))))
        #expect(viewModel.sessions.first?.lastRequestText == "summarize the failing case")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(status: "running", lastRequest: "include CWD in the HUD"))))
        #expect(viewModel.sessions.first?.lastRequestText == "include CWD in the HUD")
    }

    @MainActor @Test func liveTransitionToCompletedQueuesDoneFlash() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running"))))
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", updatedAt: "2026-05-01T00:00:05.000Z"))))
        #expect(viewModel.pendingDoneFlashSessionIDs.contains("pickle-1"))

        viewModel.markDoneFlashConsumed(sessionID: "pickle-1")
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)

        // A duplicate .completed update (e.g. a tool/log patch arriving after the terminal
        // status) must not re-queue the flash within the same completion phase.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", summary: "Resent", updatedAt: "2026-05-01T00:00:10.000Z"))))
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)
    }

    @MainActor @Test func unreadDotFollowsTheDaemonMarkAndAReadStaysHiddenUntilTheDaemonClearsIt() async {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running"))))

        // The daemon decides unread; a settled status alone shows no dot.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", updatedAt: "2026-05-01T00:00:05.000Z"))))
        #expect(viewModel.unreadSessionIDs.isEmpty)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", updatedAt: "2026-05-01T00:00:06.000Z", unread: true))))
        #expect(viewModel.unreadSessionIDs == ["pickle-1"])

        viewModel.markSessionRead(sessionID: "pickle-1")
        #expect(viewModel.unreadSessionIDs.isEmpty)
        #expect(viewModel.lastActualConversationCardOpenedID == nil)
        await yieldUntil { client.sentCommands.contains { $0.type == .markSessionRead && $0.sessionId == "pickle-1" } }

        // A frame that still carries the old mark does not bring the dot back
        // while the read is in flight.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", summary: "Tool settled", updatedAt: "2026-05-01T00:00:07.000Z"))))
        #expect(viewModel.unreadSessionIDs.isEmpty)

        // The daemon's clear settles the read, so its next mark is a new dot.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", updatedAt: "2026-05-01T00:00:08.000Z", unread: false))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running", updatedAt: "2026-05-01T00:00:09.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", updatedAt: "2026-05-01T00:00:10.000Z", unread: true))))
        #expect(viewModel.unreadSessionIDs == ["pickle-1"])
    }

    @MainActor @Test func aReadThatNeverReachesTheDaemonShowsTheDotAgain() async {
        let client = FakePickyAgentClient()
        client.shouldThrowOnSend = true
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "failed", updatedAt: "2026-05-01T00:00:05.000Z", unread: true))))

        viewModel.markSessionRead(sessionID: "pickle-1")
        #expect(viewModel.unreadSessionIDs.isEmpty)

        await yieldUntil { viewModel.unreadSessionIDs == ["pickle-1"] }
    }

    @MainActor @Test func actualConversationCardOpenRecordsTargetAndReadsTheSession() async {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", updatedAt: "2026-05-01T00:00:05.000Z", unread: true))))

        viewModel.markConversationCardOpened(sessionID: "pickle-1")

        #expect(viewModel.lastActualConversationCardOpenedID == "pickle-1")
        #expect(viewModel.unreadSessionIDs.isEmpty)
        await yieldUntil { client.sentCommands.contains { $0.type == .markSessionRead && $0.sessionId == "pickle-1" } }
    }

    @MainActor private func yieldUntil(_ predicate: () -> Bool) async {
        for _ in 0..<100 where !predicate() { await Task.yield() }
        #expect(predicate())
    }

    @MainActor @Test func snapshotHydrationDoesNotQueueDoneFlashForHistoricalCompletedSessions() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "historical", title: "Historical", status: "completed", summary: "Already done"))))
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)

        // Snapshot already populated previousStatus = .completed for this session, so a follow-up
        // sessionUpdated still in .completed must not retroactively flash.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "historical", title: "Historical", status: "completed", summary: "Updated", updatedAt: "2026-05-01T00:00:10.000Z"))))
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)
    }

    @MainActor @Test func firstSightCompletedSessionDoesNotFlash() {
        // A brand-new session whose first sessionUpdated already carries .completed (e.g. a
        // synthesized snapshot from the daemon catching up) must not flash, since the user
        // didn't watch it transition. previousStatus is nil for the first sight.
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "first-sight", title: "First sight", status: "completed"))))
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)
    }

    @MainActor @Test func sessionRunsAgainAndCompletesLiveQueuesNewDoneFlash() {
        // After a follow-up sends the session back to .running and it completes again, the new
        // live transition should queue a fresh flash. This mirrors the completion notification
        // dedupe reset in resetTerminalNotificationKeysIfNeeded.
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", updatedAt: "2026-05-01T00:00:05.000Z"))))
        viewModel.markDoneFlashConsumed(sessionID: "pickle-1")
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "running", summary: "Working", updatedAt: "2026-05-01T00:00:10.000Z"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "pickle-1", title: "Pickle", status: "completed", summary: "Done again", updatedAt: "2026-05-01T00:00:20.000Z"))))

        #expect(viewModel.pendingDoneFlashSessionIDs.contains("pickle-1"))
    }

    // v2 derives dock membership from `manuallyArchivedSessionIDs` only, and a
    // bootstrap snapshot never overrides a local archive intent, so there is no
    // separate auto-archive set left for a snapshot to clear.
    @MainActor @Test func runtimeDetachedRestoredSessionsStayVisibleAcrossBootstrapSnapshots() {
        let archiveStore = FakeArchiveStore()
        archiveStore.archivedSessionIDs = ["lost-runtime", "manual-completed"]
        archiveStore.manuallyArchivedSessionIDs = ["manual-completed"]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "lost-runtime",
            title: "Old Pickle",
            status: "blocked",
            summary: "Runtime not attached after daemon restart; start a new task or resume support is required"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "manual-completed",
            title: "Manual archive",
            status: "completed",
            summary: "Done"
        ))))

        #expect(viewModel.sessions.map(\.id) == ["lost-runtime"])
        #expect(viewModel.archivedSessions.map(\.id) == ["manual-completed"])

        viewModel.archive(sessionID: "lost-runtime")
        #expect(archiveStore.archivedSessionIDs == ["lost-runtime", "manual-completed"])
        #expect(archiveStore.manuallyArchivedSessionIDs == ["lost-runtime", "manual-completed"])

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "lost-runtime",
            title: "Old Pickle",
            status: "blocked",
            summary: "Runtime not attached after daemon restart; start a new task or resume support is required",
            updatedAt: "2026-05-01T00:00:01.000Z"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "manual-completed",
            title: "Manual archive",
            status: "completed",
            summary: "Done"
        ))))
        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.map(\.id) == ["lost-runtime", "manual-completed"])
    }

    @MainActor @Test func runtimeDetachedFollowUpFailureStaysVisible() {
        let archiveStore = FakeArchiveStore()
        archiveStore.archivedSessionIDs = ["followup-detached"]
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "followup-detached",
            title: "Detached Pickle",
            status: "blocked",
            summary: "Runtime session is not attached after daemon restart; this runtime cannot resume saved Pi sessions, so start a new task or open the Pi terminal overlay"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionLog(
            sessionId: "followup-detached",
            line: "steer rejected: Runtime session is not attached after daemon restart; this runtime cannot resume saved Pi sessions, so start a new task or open the Pi terminal overlay"
        ))))

        #expect(viewModel.sessions.map(\.id) == ["followup-detached"])
        #expect(viewModel.sessions.first?.status == .blocked)
        #expect(viewModel.sessions.first?.isRuntimeDetached == true)
        #expect(viewModel.archivedSessions.isEmpty)
    }

    @MainActor @Test func textSteerTargetsSelectedSessionAndRejectsEmptyInput() async throws {
        let client = FakePickyAgentClient()
        let selection = FakeSelectionStore()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter(), selectionStore: selection)
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-follow", status: "completed", updatedAt: "2026-05-01T00:00:05.000Z"))))

        try await viewModel.steer(text: "  continue here  ")
        #expect(client.sentCommands.last?.type == .steer)
        #expect(client.sentCommands.last?.sessionId == "session-follow")
        #expect(client.sentCommands.last?.text == "continue here")
        await #expect(throws: PickySessionListViewModelError.emptyFollowUp) {
            try await viewModel.steer(text: "   ")
        }
    }

    @Test func textSteerRejectsArchivedExplicitSession() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "archived-pickle", status: "completed"))))
        try await settle()

        viewModel.archive(sessionID: "archived-pickle")
        try await wait { client.sentCommands.contains { $0.type == .setSessionArchived } }
        let commandCountAfterArchive = client.sentCommands.count

        await #expect(throws: PickySessionListViewModelError.archivedSession) {
            try await viewModel.steer(text: "  stale steer  ", sessionID: "archived-pickle")
        }
        #expect(viewModel.lastError == L10n.t("hud.session.error.archived"))
        #expect(client.sentCommands.count == commandCountAfterArchive)
        #expect(client.sentCommands.last?.type == .setSessionArchived)
    }

    @Test func textFollowUpRejectsArchivedExplicitSession() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = FakeArchiveStore()
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archiveStore
        )
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "archived-pickle", status: "completed"))))
        try await settle()

        viewModel.archive(sessionID: "archived-pickle")
        try await wait { client.sentCommands.contains { $0.type == .setSessionArchived } }
        let commandCountAfterArchive = client.sentCommands.count

        await #expect(throws: PickySessionListViewModelError.archivedSession) {
            try await viewModel.followUp(text: "  stale follow-up  ", sessionID: "archived-pickle")
        }
        #expect(viewModel.lastError == L10n.t("hud.session.error.archived"))
        #expect(client.sentCommands.count == commandCountAfterArchive)
        #expect(client.sentCommands.last?.type == .setSessionArchived)
    }

    @MainActor @Test func pinnedCompletedSessionAcceptsFollowUpCommand() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "pinned-completed",
            title: "Pinned completed Pi session",
            status: "completed",
            summary: "Pinned completed Pi session",
            updatedAt: "2026-05-01T00:00:05.000Z",
            pinned: true
        ))))

        try await viewModel.followUp(text: "  continue from pinned card  ", sessionID: "pinned-completed")

        #expect(client.sentCommands.last?.type == .followUp)
        #expect(client.sentCommands.last?.sessionId == "pinned-completed")
        #expect(client.sentCommands.last?.text == "continue from pinned card")
        #expect(viewModel.sessions.first?.pinned == true)
        #expect(viewModel.sessions.first?.lastRequestText == "continue from pinned card")
    }

    @MainActor @Test func openReviewHandsTheReviewWindowTheFolderAndAFollowUpSender() async throws {
        let client = FakePickyAgentClient()
        let presenter = RecordingReviewPresenter()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "review-pickle",
            title: "Review me",
            status: "running",
            cwd: "/tmp/review-pickle"
        ))))

        viewModel.openReview(sessionID: "review-pickle", request: .changes(.branch), presenter: presenter)
        viewModel.openReview(sessionID: "unknown-pickle", request: .automatic, presenter: presenter)

        #expect(presenter.opened.count == 1)
        let opened = try #require(presenter.opened.first)
        #expect(opened.request == .changes(.branch))
        #expect(opened.context.sessionID == "review-pickle")
        #expect(opened.context.cwd == "/tmp/review-pickle")
        #expect(opened.context.title == "Review me")
        #expect(opened.context.isRunning())

        try await opened.context.send("Please address the review")

        #expect(client.sentCommands.last?.type == .followUp)
        #expect(client.sentCommands.last?.sessionId == "review-pickle")
        #expect(client.sentCommands.last?.text == "Please address the review")
    }

    @Test func slashCommandAutocompleteRequestsCachesAndFiltersCommands() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands", piSessionFilePath: "/tmp/pi-session.jsonl"))))

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.contains { $0.type == .listSlashCommands } }
        var slashRequests = client.sentCommands.filter { $0.type == .listSlashCommands }
        #expect(slashRequests.count == 1)
        #expect(slashRequests.last?.sessionId == "session-commands")

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await settle()
        slashRequests = client.sentCommands.filter { $0.type == .listSlashCommands }
        #expect(slashRequests.count == 1)

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: slashRequests[0].id))))
        try await wait { viewModel.hasLoadedSlashCommands(sessionID: "session-commands") }

        #expect(viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))
        #expect(viewModel.slashCommandSuggestions(for: "/tr", sessionID: "session-commands").map(\.name) == ["tree"])
        #expect(viewModel.slashCommandSuggestions(for: "/dep", sessionID: "session-commands").map(\.name) == ["deploy"])
        #expect(viewModel.slashCommandSuggestions(for: "/skill:cont", sessionID: "session-commands").map(\.name) == ["skill:context7-cli"])
        #expect(viewModel.slashCommandSuggestions(for: "/deploy now", sessionID: "session-commands").isEmpty)
        #expect(PickySlashCommandAutocompletePolicy.completionText(for: viewModel.slashCommandsBySessionID["session-commands"]![0]) == "/deploy ")
    }

    @Test func slashCommandCacheInvalidatesWhenSessionCwdOrPiSessionFileChanges() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "session-commands",
            cwd: "/tmp/old-product",
            piSessionFilePath: "/tmp/old-pi.jsonl"
        ))))
        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { !client.sentCommands.filter { $0.type == .listSlashCommands }.isEmpty }
        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: client.sentCommands.filter { $0.type == .listSlashCommands }.last?.id))))
        try await wait { viewModel.hasLoadedSlashCommands(sessionID: "session-commands") }
        #expect(viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "session-commands",
            updatedAt: "2026-05-01T00:00:05.000Z",
            cwd: "/tmp/new-product",
            piSessionFilePath: "/tmp/old-pi.jsonl"
        ))))
        try await wait { !viewModel.hasLoadedSlashCommands(sessionID: "session-commands") }
        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))
        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        #expect(client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2)

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: client.sentCommands.filter { $0.type == .listSlashCommands }.last?.id))))
        try await settle()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "session-commands",
            updatedAt: "2026-05-01T00:00:10.000Z",
            cwd: "/tmp/new-product",
            piSessionFilePath: "/tmp/new-pi.jsonl"
        ))))
        try await wait { !viewModel.hasLoadedSlashCommands(sessionID: "session-commands") }
        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))
        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 3 }
        #expect(client.sentCommands.filter { $0.type == .listSlashCommands }.count == 3)
    }

    @Test func slashCommandCacheInvalidatesWhenRuntimeReattachLogArrives() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands"))))
        try await settle()
        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { !client.sentCommands.filter { $0.type == .listSlashCommands }.isEmpty }
        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: client.sentCommands.filter { $0.type == .listSlashCommands }.last?.id))))
        try await wait { viewModel.hasLoadedSlashCommands(sessionID: "session-commands") }
        #expect(viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "session-commands",
            updatedAt: "2026-05-01T00:00:05.000Z",
            logs: ["runtime reattached from pi session: /tmp/pi.jsonl"],
            piSessionFilePath: "/tmp/pi.jsonl"
        ))))
        try await wait { !viewModel.hasLoadedSlashCommands(sessionID: "session-commands") }

        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))
        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        #expect(client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2)
    }

    @Test func slashCommandSnapshotDiscardsStaleResponseWhenNewerSnapshotArrivesFirst() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands", cwd: "/tmp/old"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }
        let oldRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands", cwd: "/tmp/next"))))
        try await settle()
        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        let newRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: newRequestId, commandNames: ["new-command"]))))
        try await wait { viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["new-command"] }
        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: oldRequestId, commandNames: ["old-command"]))))
        try await settle()

        #expect(viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["new-command"])
    }

    @Test func slashCommandResourcesReloadedBumpsEpochAndReRequestsOnlyPreviouslyRequestedSession() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands"))))
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-unrequested"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }
        let staleRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionResourcesReloaded(sessionId: "session-commands"))))
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        let refreshedRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionResourcesReloaded(sessionId: "session-unrequested"))))
        try await settle()

        #expect(client.sentCommands.filter { $0.type == .listSlashCommands && $0.sessionId == "session-commands" }.count == 2)
        #expect(client.sentCommands.filter { $0.type == .listSlashCommands && $0.sessionId == "session-unrequested" }.isEmpty)
        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: staleRequestId, commandNames: ["old-command"]))))
        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: refreshedRequestId, commandNames: ["new-command"]))))
        try await wait { viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["new-command"] }
    }

    /// After `/new` the daemon rebinds the Pi session and refuses queries carrying the generation the composer
    /// fetched before (2026-12-07: every `/` in that Pickle showed no suggestions until the composer remounted).
    /// The refusal goes to the composer that asked, which fetches the new generation, and is not shown as an error.
    @Test func staleAutocompleteGenerationRefusalReachesTheAskingComposer() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        var received: [PickyAutocompleteClientEvent] = []
        let observer = viewModel.autocompleteEvents.sink { received.append($0) }
        defer { observer.cancel() }
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands"))))
        try await settle()

        let queryID = viewModel.queryAutocomplete(
            sessionID: "session-commands", generation: 2, lines: ["/"], cursorLine: 0, cursorCol: 1,
            draftRevision: 1, draftFingerprint: "draft-1"
        )
        try await wait { client.sentCommands.contains { $0.id == queryID } }
        client.emit(.protocolEvent(.fixture(eventJSON: """
        {"id":"event-stale","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:02.000Z","type":"error","code":"stale_autocomplete_generation","message":"Stale autocomplete generation for session session-commands: expected 4, received 2","commandId":"\(queryID)"}
        """)))

        try await wait { received.contains(.generationStale(commandID: queryID)) }
        #expect(viewModel.lastError == nil)
    }

    @Test func slashCommandCwdChangeDiscardsInFlightSnapshotFromPreviousEpoch() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands", cwd: "/tmp/old"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }
        let staleRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands", updatedAt: "2026-05-01T00:00:05.000Z", cwd: "/tmp/new"))))
        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: staleRequestId, commandNames: ["old-command"]))))
        try await settle()

        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))
    }

    @Test func slashCommandInvalidationAutoRefiresWhileRequestIsInFlightSoUIRecoversWithoutReopen() async throws {
        // Reproduces the "Loading commands…" stuck state on a just-launched Pickle: the first
        // listSlashCommands request is still in flight when the runtime attaches and broadcasts a
        // pi-session log line that bumps the slash command epoch. Without auto-refire the in-flight
        // snapshot would be silently dropped on epoch mismatch and the composer would stay stuck
        // on "Loading commands…" until the HUD was closed and reopened.
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }
        let staleRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionLog(
            sessionId: "session-commands",
            line: "runtime reattached from pi session: /tmp/pi.jsonl"
        ))))

        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        let freshRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        #expect(staleRequestId != freshRequestId)

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: staleRequestId, commandNames: ["stale-command"]))))
        try await settle()
        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: freshRequestId, commandNames: ["fresh-command"]))))
        try await wait { viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["fresh-command"] }
        #expect(viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))
    }

    @Test func refreshSlashCommandsIfStillLoadingReRequestsWithoutStarvingSlowInFlightSnapshot() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }
        let slowRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id

        viewModel.refreshSlashCommandsIfStillLoading(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        let pollingRequestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        #expect(slowRequestId != pollingRequestId)

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: slowRequestId, commandNames: ["slow-command"]))))
        try await wait { viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["slow-command"] }

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: pollingRequestId, commandNames: ["polling-command"]))))
        try await settle()
        #expect(viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["slow-command"])
    }

    @Test func slashCommandSnapshotWithoutRequestIdHydratesCurrentInFlightRequest() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: nil, commandNames: ["legacy-command"]))))
        try await wait { viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["legacy-command"] }
    }

    @Test func slashCommandSnapshotWithoutRequestIdAfterInvalidationDropsStaleEpochBeforeAcceptingCurrentEpoch() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands", cwd: "/tmp/old"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }

        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands", updatedAt: "2026-05-01T00:00:05.000Z", cwd: "/tmp/new"))))
        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: nil, commandNames: ["stale-legacy-command"]))))
        try await settle()
        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "session-commands"))

        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: nil, commandNames: ["fresh-legacy-command"]))))
        try await wait { viewModel.slashCommandsBySessionID["session-commands"]?.map(\.name) == ["fresh-legacy-command"] }
    }

    @Test func refreshSlashCommandsIfStillLoadingIsNoOpWhenCommandsAlreadyLoaded() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-commands"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "session-commands")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1 }
        let requestId = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        client.emit(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(requestId: requestId, commandNames: ["loaded"]))))
        try await wait { viewModel.hasLoadedSlashCommands(sessionID: "session-commands") }

        viewModel.refreshSlashCommandsIfStillLoading(sessionID: "session-commands")
        try await settle()
        #expect(client.sentCommands.filter { $0.type == .listSlashCommands }.count == 1)
    }

    @Test func slashCommandPublishedMirrorSyncsAfterSnapshotInvalidationAndPrune() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "keep-session", cwd: "/tmp/keep"))))
        client.emit(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "remove-session", cwd: "/tmp/old"))))
        try await settle()

        viewModel.ensureSlashCommandsLoaded(sessionID: "keep-session")
        viewModel.ensureSlashCommandsLoaded(sessionID: "remove-session")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        let requests = client.sentCommands.filter { $0.type == .listSlashCommands }
        let keepRequestID = requests.first { $0.sessionId == "keep-session" }!.id
        let removeRequestID = requests.first { $0.sessionId == "remove-session" }!.id

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(
            sessionId: "keep-session",
            requestId: keepRequestID,
            commandNames: ["keep-loaded"]
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(
            sessionId: "remove-session",
            requestId: removeRequestID,
            commandNames: ["remove-loaded"]
        ))))
        #expect(viewModel.slashCommandsBySessionID["keep-session"]?.map(\.name) == ["keep-loaded"])
        #expect(viewModel.slashCommandsBySessionID["remove-session"]?.map(\.name) == ["remove-loaded"])

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "remove-session",
            updatedAt: "2026-05-01T00:00:05.000Z",
            cwd: "/tmp/new"
        ))))
        #expect(viewModel.slashCommandsBySessionID["remove-session"] == nil)

        viewModel.ensureSlashCommandsLoaded(sessionID: "remove-session")
        try await wait { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 3 }
        let refreshedRemoveRequestID = client.sentCommands.filter { $0.type == .listSlashCommands }.last!.id
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.slashCommandsSnapshot(
            sessionId: "remove-session",
            requestId: refreshedRemoveRequestID,
            commandNames: ["remove-reloaded"]
        ))))
        #expect(viewModel.slashCommandsBySessionID["remove-session"]?.map(\.name) == ["remove-reloaded"])

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "keep-session"))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: ["remove-session"]))
        #expect(viewModel.slashCommandsBySessionID["keep-session"]?.map(\.name) == ["keep-loaded"])
        #expect(viewModel.slashCommandsBySessionID["remove-session"] == nil)
        #expect(Set(viewModel.slashCommandsBySessionID.keys) == ["keep-session"])
    }

    @Test func slashCommandAutocompleteUsesCursorPositionWithinLeadingCommandToken() {
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/plafix bug", cursorLocation: 4) == "pla")
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/deploy now", cursorLocation: 7) == "deploy")
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/deploy now", cursorLocation: nil) == nil)
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/", cursorLocation: 1) == "")
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/hello world", cursorLocation: 1) == "")
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/pla\nrest", cursorLocation: 4) == "pla")
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/pla한글 뒤", cursorLocation: 6) == "pla한글")
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/pla😀 뒤", cursorLocation: 5) == nil)
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/pla😀 뒤", cursorLocation: 6) == "pla😀")
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/deploy", cursorLocation: 0) == nil)
        #expect(PickySlashCommandAutocompletePolicy.query(in: "/deploy", cursorLocation: 99) == nil)
    }

    @Test func slashCommandAutocompleteSelectionWrapsWithArrowNavigation() {
        #expect(PickySlashCommandAutocompletePolicy.clampedSelectionIndex(10, suggestionCount: 3) == 2)
        #expect(PickySlashCommandAutocompletePolicy.clampedSelectionIndex(-2, suggestionCount: 3) == 0)
        #expect(PickySlashCommandAutocompletePolicy.movedSelectionIndex(current: 0, suggestionCount: 3, direction: .down) == 1)
        #expect(PickySlashCommandAutocompletePolicy.movedSelectionIndex(current: 2, suggestionCount: 3, direction: .down) == 0)
        #expect(PickySlashCommandAutocompletePolicy.movedSelectionIndex(current: 0, suggestionCount: 3, direction: .up) == 2)
        #expect(PickySlashCommandAutocompletePolicy.movedSelectionIndex(current: 2, suggestionCount: 0, direction: .up) == 0)
    }

    @Test func slashCommandAutocompleteKeepsMoreSuggestionsThanVisibleRowsForNavigation() {
        let commands = (0..<8).map { index in
            PickySlashCommand(name: "command-\(index)", description: nil, source: .builtin)
        }

        let suggestions = PickySlashCommandAutocompletePolicy.suggestions(
            for: "/command",
            cursorLocation: nil,
            commands: commands
        )

        #expect(suggestions.map(\.name) == commands.map(\.name))
    }

    @Test func autocompletePanelHeightShowsUpToFourRowsAndKeepsOverflowScrollable() {
        #expect(PickyComposerAutocompletePanelView.panelHeight(forSuggestionCount: 0) == 0)
        #expect(PickyComposerAutocompletePanelView.panelHeight(forSuggestionCount: 1) == 32)
        #expect(PickyComposerAutocompletePanelView.panelHeight(forSuggestionCount: 4) == 107)
        #expect(
            PickyComposerAutocompletePanelView.panelHeight(forSuggestionCount: 8)
                == PickyComposerAutocompletePanelView.panelHeight(forSuggestionCount: 4)
        )
    }

    @Test func autocompletePopupIsPlacedEntirelyAboveTheComposer() {
        let composerBounds = CGRect(x: 12, y: 80, width: 360, height: 64)
        let popupSize = CGSize(width: 360, height: 107)

        let origin = PickyComposerAutocompletePlacementPolicy.popupOrigin(
            composerBounds: composerBounds,
            popupSize: popupSize
        )

        #expect(origin.x == composerBounds.minX)
        #expect(origin.y + popupSize.height == composerBounds.minY - DS.Spacing.xs)
    }

    @MainActor @Test func textSteerCanTargetCancelledSessionByExplicitID() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-cancelled", status: "cancelled", summary: "Cancelled", updatedAt: "2026-05-01T00:00:05.000Z"))))

        try await viewModel.steer(text: "  다시 진행해줘  ", sessionID: "session-cancelled")

        #expect(client.sentCommands.last?.type == .steer)
        #expect(client.sentCommands.last?.sessionId == "session-cancelled")
        #expect(client.sentCommands.last?.text == "다시 진행해줘")
        #expect(viewModel.sessions.first?.status == .cancelled)
        #expect(viewModel.sessions.first?.lastRequestText == "다시 진행해줘")
    }

    @MainActor @Test func continueAfterRuntimeFailureSendsShortLocalizedPromptViaSteer() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-runtime-failure", status: "failed", updatedAt: "2026-05-01T00:00:05.000Z"))))

        try await viewModel.continueAfterRuntimeFailure(sessionID: "session-runtime-failure")

        #expect(client.sentCommands.last?.type == .steer)
        #expect(client.sentCommands.last?.sessionId == "session-runtime-failure")
        #expect(client.sentCommands.last?.text == L10n.t("hud.error.retry.continuePrompt"))
    }

    @MainActor @Test func retryAfterRuntimeRaceResendsLastRequestViaSteer() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-race", status: "running", updatedAt: "2026-05-01T00:00:05.000Z"))))

        // Mirrors the real flow: the user sends a follow-up that the supervisor delivers
        // to Pi, which then fails with the activeRun race. The viewmodel records the text
        // before the failure surfaces, so `lastRequestText` is what the Retry chip will resend.
        try await viewModel.followUp(text: "엥 리뷰 리퀘스트 했어?", sessionID: "session-race")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-race", status: "failed", summary: "Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.", updatedAt: "2026-05-01T00:00:06.000Z"))))

        let commandCountBeforeRetry = client.sentCommands.count
        try await viewModel.retryAfterRuntimeRace(sessionID: "session-race")

        #expect(client.sentCommands.count == commandCountBeforeRetry + 1)
        #expect(client.sentCommands.last?.type == .steer)
        #expect(client.sentCommands.last?.sessionId == "session-race")
        #expect(client.sentCommands.last?.text == "엥 리뷰 리퀘스트 했어?")
    }

    @MainActor @Test func retryAfterRuntimeRaceWithoutPreviousRequestThrows() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "session-empty", status: "failed", summary: "Agent is already processing a prompt.", updatedAt: "2026-05-01T00:00:05.000Z"))))

        let commandCountBeforeRetry = client.sentCommands.count
        await #expect(throws: PickySessionListViewModelError.emptyFollowUp) {
            try await viewModel.retryAfterRuntimeRace(sessionID: "session-empty")
        }
        #expect(client.sentCommands.count == commandCountBeforeRetry)
    }

    @MainActor @Test func notifyMainToggleSendsCommandAndUpdatesSession() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "session-notify",
            status: "completed",
            updatedAt: "2026-05-01T00:00:05.000Z",
            notifyMainOnCompletion: true
        ))))

        try await viewModel.setNotifyMainOnCompletion(sessionID: "session-notify", enabled: false)

        #expect(client.sentCommands.last?.type == .setNotifyMainOnCompletion)
        #expect(client.sentCommands.last?.sessionId == "session-notify")
        #expect(client.sentCommands.last?.enabled == false)
        #expect(viewModel.sessions.first?.notifyMainOnCompletion == false)
    }

    @MainActor @Test func notifyMacOSToggleSendsCommandAndUpdatesSession() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "session-notify-macos",
            status: "running",
            updatedAt: "2026-05-01T00:00:05.000Z",
            notifyMacOSOnCompletion: false
        ))))

        try await viewModel.setNotifyMacOSOnCompletion(sessionID: "session-notify-macos", enabled: true)

        #expect(client.sentCommands.last?.type == .setNotifyMacOSOnCompletion)
        #expect(client.sentCommands.last?.sessionId == "session-notify-macos")
        #expect(client.sentCommands.last?.enabled == true)
        #expect(viewModel.sessions.first?.notifyMacOSOnCompletion == true)
    }

    @Test func reportBuilderAndPrExtractionUseOnlyExplicitUrls() async throws {
        let session = PickyAgentSession.fixture(lastSummary: "Opened https://github.com/acme/repo/pull/42", status: .completed)
        let markdown = PickyArtifactReportBuilder().markdown(for: session)
        #expect(markdown.contains("Status: `completed`"))
        #expect(markdown.contains("https://github.com/acme/repo/pull/42"))
        #expect(PickyArtifactReportBuilder.githubPullRequestURLs(in: "will make a PR later").isEmpty)
    }

    @Test func markdownReportRendererParsesReportBlocks() throws {
        let markdown = """
        # Report

        Intro **done**
        - `bash`: 2
        ```
        line 1
        line 2
        ```
        """
        let renderer = PickyReportMarkdownRenderer()

        #expect(renderer.blocks(from: markdown) == [
            .heading(level: 1, text: "Report"),
            .paragraph("Intro **done**"),
            .bullet("`bash`: 2"),
            .codeBlock("line 1\nline 2"),
        ])
        #expect(String(renderer.inlineAttributedString(for: "**Done**").characters) == "Done")
    }

    @Test func markdownRenderersTreatHTMLLineBreakTagsAsLineBreaks() throws {
        let markdown = """
        | Step | Note |
        |---|---|
        | 1 | first<br>second |
        <br>
        After `<br>` stays
        ```
        <br>
        ```
        """
        let renderer = PickyReportMarkdownRenderer()

        #expect(renderer.blocks(from: markdown) == [
            .table(headers: ["Step", "Note"], rows: [["1", "first<br>second"]], alignments: [.leading, .leading]),
            .paragraph("After `<br>` stays"),
            .codeBlock("<br>"),
        ])
        #expect(String(renderer.inlineAttributedString(for: "first<br>second<BR />third").characters)
            == "first\nsecond\nthird")
        #expect(String(renderer.inlineAttributedString(for: "Keep `<br>` literal").characters) == "Keep <br> literal")
        // Conversation paragraphs and bubble table cells use the AppKit inline path.
        #expect(PickyMarkdownInlineTextView.buildAttributedString(from: [.paragraph("first<br/>second")]).string
            == "first\nsecond")
    }

    @Test func markdownReportRendererKeepsShorterFenceInsideLongerCodeBlock() throws {
        let markdown = """
        ````console
        before
        ```
        after
        ````
        """

        #expect(PickyReportMarkdownRenderer().blocks(from: markdown) == [
            .codeBlock("before\n```\nafter"),
        ])
    }

    @Test func markdownReportRendererParsesQuotesAndBubblesKeepTheirSource() {
        let markdown = """
        Intro
        > First line
        >
        >Second paragraph
        After
        """
        let blocks = PickyReportMarkdownRenderer().blocks(from: markdown)

        #expect(blocks == [
            .paragraph("Intro"),
            .quote("First line\n\nSecond paragraph"),
            .paragraph("After"),
        ])
        #expect(PickyReportMarkdownRenderer.Block.quotedSource("First line\n\nSecond paragraph") == "> First line\n>\n> Second paragraph")
    }

    @Test func markdownReportRendererParsesGithubStyleTables() throws {
        let markdown = """
        Before

        | # | Category | Concern | Response |
        |---|---|---|---|
        | 1 | 동작 동일성 | `admin`과 web 값이 다를 수 있음 | 추가 검토 |
        | 2 | 회귀 안전성 | fallback ID 테스트 부족 | `Date.now()` 고정 |

        After
        """
        let renderer = PickyReportMarkdownRenderer()

        #expect(renderer.blocks(from: markdown) == [
            .paragraph("Before"),
            .table(
                headers: ["#", "Category", "Concern", "Response"],
                rows: [
                    ["1", "동작 동일성", "`admin`과 web 값이 다를 수 있음", "추가 검토"],
                    ["2", "회귀 안전성", "fallback ID 테스트 부족", "`Date.now()` 고정"],
                ],
                alignments: [.leading, .leading, .leading, .leading]
            ),
            .paragraph("After"),
        ])
    }

    @Test func reportOutlineUsesDistinctRowIDsAndStableBlockTargetsForFirstThreeHeadingLevels() throws {
        let blocks = PickyReportBlockPresentation.blocks(from: """
        # Overview
        Intro
        ## Findings
        ### Accessibility
        #### Detail excluded from outline
        """)

        let outline = PickyReportOutlineEntry.entries(from: blocks)

        #expect(outline.map(\.title) == ["Overview", "Findings", "Accessibility"])
        #expect(outline.map(\.level) == [1, 2, 3])
        #expect(outline.map(\.targetBlockID) == [blocks[0].id, blocks[2].id, blocks[3].id])
        #expect(Set(outline.map(\.id)).isDisjoint(with: Set(outline.map(\.targetBlockID))))
        #expect(blocks[0].id == PickyReportBlockPresentation.blocks(from: "# Overview").first?.id)
    }

    @Test func reportOutlinePresentationOverlaysBeforeItWouldReduceTheReadingColumnBelow500Points() {
        #expect(PickyReportOutlineLayoutPolicy.presentationMode(forViewerWidth: 620) == .overlay)
        #expect(PickyReportOutlineLayoutPolicy.presentationMode(forViewerWidth: 740) == .overlay)
        #expect(PickyReportOutlineLayoutPolicy.presentationMode(forViewerWidth: 741) == .pushed)
        #expect(PickyReportOutlineLayoutPolicy.readingColumnWidth(forPushedViewerWidth: 741) == 500)
    }

    @Test func reportViewerModelRestoresAndPersistsLastOutlineVisibility() {
        var storedVisibility = true
        var savedValues: [Bool] = []
        let persister = PickyReportOutlineVisibilityPersister(
            load: { storedVisibility },
            save: { value in
                storedVisibility = value
                savedValues.append(value)
            }
        )
        let model = PickyReportViewerModel(
            title: "Report",
            fileURL: URL(fileURLWithPath: "/tmp/report.md"),
            markdown: "# Report",
            outlineVisibilityPersister: persister
        )

        #expect(model.isOutlinePresented)

        model.toggleOutline()
        #expect(!model.isOutlinePresented)
        #expect(storedVisibility == false)

        model.toggleOutline()
        model.dismissOutline()
        #expect(!model.isOutlinePresented)
        #expect(savedValues == [false, true, false])
    }

    @Test func reportSearchStateFindsPlainTextAndWrapsBetweenMatchingBlocks() throws {
        let blocks = PickyReportBlockPresentation.blocks(from: """
        # Risk register
        The first risk is contrast.
        ## Follow-up
        Another RISK needs a visual check.
        """)
        var state = PickyReportSearchState()

        state.update(query: "risk", in: blocks)
        #expect(state.matches == [blocks[0].id, blocks[1].id, blocks[3].id])
        #expect(state.currentMatchID == blocks[0].id)

        state.selectNext()
        #expect(state.currentMatchID == blocks[1].id)
        state.selectNext()
        state.selectNext()
        #expect(state.currentMatchID == blocks[0].id)
        state.selectPrevious()
        #expect(state.currentMatchID == blocks[3].id)

        state.update(query: "", in: blocks)
        #expect(state.matches.isEmpty)
        #expect(state.currentMatchID == nil)
    }

    @MainActor @Test func openReportByMessageIDOpensThatSpecificMessageNotJustTheLatest() async throws {
        // The HUD bubble's hover icon needs to be able to expand any message in
        // the conversation, not just the most recent agent reply. Verify that
        // passing a specific messageID opens that message (here: the first of
        // two appended replies) and uses a per-message file name + title.
        let generatedRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-msg-report-\(UUID().uuidString)", isDirectory: true)
        let presenter = FakeReportPresenter()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            reportPresenter: presenter,
            generatedReportDirectory: generatedRoot
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "msg-session", title: "Multi reply", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "msg-session", messageId: "msg-1", text: "# First", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "msg-session", messageId: "msg-2", text: "# Second", seq: 2))))

        try await viewModel.openReport(sessionID: "msg-session", messageID: "msg-1")

        let call = try #require(presenter.calls.first)
        #expect(call.document.id == "msg-session:message:msg-1")
        #expect(call.document.sessionID == "msg-session")
        #expect(call.document.summary == "First")
        #expect(call.identity.title == "Multi reply")
        #expect(call.document.fileURL.lastPathComponent == "response-msg-1.md")
        #expect(call.document.markdown == "# First")
        #expect(FileManager.default.fileExists(atPath: call.document.fileURL.path))
    }

    @MainActor @Test func openSubagentRunResponseOpensFullRunResultInDedicatedReport() async throws {
        let generatedRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-subagent-report-\(UUID().uuidString)", isDirectory: true)
        let presenter = FakeReportPresenter()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            reportPresenter: presenter,
            generatedReportDirectory: generatedRoot
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "subagent-session", title: "Investigate", status: "completed"))))
        let run = PickySubagentRun(
            runId: 12,
            agent: "reviewer",
            task: "Review the implementation",
            displayTask: nil,
            status: .done,
            errorClass: nil,
            startedAt: nil,
            elapsedMs: nil,
            batchId: nil,
            pipelineId: nil,
            pipelineStepIndex: nil,
            resultPreview: "Full response",
            resultText: "# Review\n\nNo regressions found.",
            model: nil,
            invocationId: "tool-1"
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSubagentRunsUpdated(
            sessionId: "subagent-session",
            runs: [run],
            seq: 1
        ))))

        try await viewModel.openSubagentRunResponse(sessionID: "subagent-session", invocationID: "tool-1", runId: 12)

        let call = try #require(presenter.calls.first)
        #expect(call.document.id == "subagent-session:subagent-run:tool-1:12")
        #expect(call.document.sessionID == "subagent-session")
        #expect(call.document.title.contains("reviewer #12"))
        #expect(call.identity.title == "Investigate")
        #expect(call.document.fileURL.lastPathComponent == "subagent-run-tool-1-12.md")
        #expect(call.document.markdown == "# Review\n\nNo regressions found.")
        #expect(FileManager.default.fileExists(atPath: call.document.fileURL.path))
    }

    @MainActor @Test func openLatestAgentResponseReportOpensNewestAgentTextOnly() async throws {
        let generatedRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-latest-response-report-\(UUID().uuidString)", isDirectory: true)
        let presenter = FakeReportPresenter()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            reportPresenter: presenter,
            generatedReportDirectory: generatedRoot
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "latest-response-session", title: "Latest", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "latest-response-session", messageId: "msg-1", text: "# First", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "latest-response-session", messageId: "msg-2", text: "# Second", seq: 2))))

        #expect(viewModel.sessions.first?.latestAgentResponseReportMessageID == "msg-2")
        #expect(viewModel.sessions.first?.hasLatestAgentResponseReport == true)

        try await viewModel.openLatestAgentResponseReport(sessionID: "latest-response-session")

        let call = try #require(presenter.calls.first)
        #expect(call.document.id == "latest-response-session:message:msg-2")
        #expect(call.identity.title == "Latest")
        #expect(call.document.fileURL.lastPathComponent == "response-msg-2.md")
        #expect(call.document.markdown == "# Second")
    }

    @MainActor @Test func openReportShowsSidePanelAndTogglesOrSwapsWithoutOpeningWindows() async throws {
        // Cmd+R and the bubble icon open the side panel beside the HUD card.
        // The same message closes it again; another message swaps its content.
        // No report window opens while the panel can be placed.
        let presenter = FakeReportPresenter()
        let host = FakeReportSidePanelHost()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            reportPresenter: presenter,
            generatedReportDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("picky-panel-report-\(UUID().uuidString)", isDirectory: true)
        )
        viewModel.reportSidePanelHost = host
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "panel-session", title: "Panel", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "panel-session", messageId: "msg-1", text: "# First", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "panel-session", messageId: "msg-2", text: "# Second", seq: 2))))

        try await viewModel.openLatestAgentResponseReport(sessionID: "panel-session")
        #expect(host.presented.map(\.id) == ["panel-session:message:msg-2"])

        try await viewModel.openReport(sessionID: "panel-session", messageID: "msg-1")
        #expect(host.presented.map(\.id) == ["panel-session:message:msg-2", "panel-session:message:msg-1"])
        #expect(host.presentedReportDocumentID == "panel-session:message:msg-1")

        try await viewModel.openReport(sessionID: "panel-session", messageID: "msg-1")
        #expect(host.dismissCount == 1)
        #expect(host.presentedReportDocumentID == nil)
        #expect(host.presented.count == 2)
        #expect(presenter.calls.isEmpty)
    }

    @MainActor @Test(arguments: [
        // No card shows the Pickle: the window is the expected place, so it says nothing.
        (PickyReportSidePanelOutcome.noCard, PickyReportWindowNotice?.none),
        // The card is open but has no room beside it: the user expected the
        // panel, so the window says why it opened instead.
        (PickyReportSidePanelOutcome.noRoom, PickyReportWindowNotice?.some(.noRoomBesideCard)),
    ])
    func openReportFallsBackToPickleWindowWhenSidePanelCannotBePlaced(
        outcome: PickyReportSidePanelOutcome,
        expectedNotice: PickyReportWindowNotice?
    ) async throws {
        let presenter = FakeReportPresenter()
        let host = FakeReportSidePanelHost()
        host.outcome = outcome
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            reportPresenter: presenter,
            generatedReportDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("picky-fallback-report-\(UUID().uuidString)", isDirectory: true)
        )
        viewModel.reportSidePanelHost = host
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "fallback-session", title: "Fallback", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "fallback-session", messageId: "msg-1", text: "# Only", seq: 1))))

        try await viewModel.openLatestAgentResponseReport(sessionID: "fallback-session")

        #expect(host.presented.isEmpty)
        let call = try #require(presenter.calls.first)
        #expect(call.document.id == "fallback-session:message:msg-1")
        #expect(call.identity.title == "Fallback")
        #expect(call.notice == expectedNotice)
    }

    @MainActor @Test func detachingSidePanelReportOpensItInPickleWindowWithDockGroupIdentity() async throws {
        // "Open in Window" closes the panel and puts the same message in the
        // Pickle's window, colored and named like the Pickle's dock group.
        let presenter = FakeReportPresenter()
        let host = FakeReportSidePanelHost()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            reportPresenter: presenter,
            generatedReportDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("picky-detach-report-\(UUID().uuidString)", isDirectory: true)
        )
        viewModel.reportSidePanelHost = host
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "detach-session", title: "Login fix", status: "completed"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "detach-session", messageId: "msg-1", text: "# Cause\n\nCookie name changed.", seq: 1))))
        let dockHost = DockHostDouble(layout: PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "group-web", name: "web", color: .teal, memberSessionIDs: ["detach-session"], isCollapsed: false))
        ]))
        dockHost.attach(viewModel)
        dockHost.connect()

        try await viewModel.openReport(sessionID: "detach-session", messageID: "msg-1")
        let document = try #require(host.presented.first)
        viewModel.detachReportToWindow(document)

        #expect(host.dismissCount == 1)
        let call = try #require(presenter.calls.first)
        #expect(call.document == document)
        #expect(call.identity == PickyReportPickleIdentity(title: "Login fix", groupName: "web", color: .teal))
    }

    @MainActor @Test func openReportByMessageIDThrowsWhenMessageHasNoMarkdownContent() async throws {
        // Activity-only or empty messages shouldn't be openable as reports. The
        // hover icon avoids invoking this path for such messages, but the API
        // itself should still fail safely if called.
        let presenter = FakeReportPresenter()
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            reportPresenter: presenter
        )
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "empty-msg-session", title: "Empty", status: "completed"))))

        await #expect(throws: PickySessionListViewModelError.missingReport) {
            try await viewModel.openReport(sessionID: "empty-msg-session", messageID: "non-existent")
        }
        #expect(presenter.calls.isEmpty)
    }

    @Test func reportBuilderToolSummaryUsesOnlyToolCallCounts() async throws {
        let session = PickyAgentSession.fixture(
            lastSummary: "Done",
            status: .completed,
            tools: [
                PickyToolActivity(toolCallId: "tool-1", name: "bash", status: "succeeded", preview: "tests passed", startedAt: nil, endedAt: nil),
                PickyToolActivity(toolCallId: "tool-2", name: "bash", status: "failed", preview: "error output", startedAt: nil, endedAt: nil),
                PickyToolActivity(toolCallId: "tool-3", name: "read", status: "succeeded", preview: "file contents", startedAt: nil, endedAt: nil)
            ]
        )
        let markdown = PickyArtifactReportBuilder().markdown(for: session)

        #expect(markdown.contains("## Tool summary\n- `bash`: 2\n- `read`: 1"))
        #expect(!markdown.contains("tests passed"))
        #expect(!markdown.contains("error output"))
        #expect(!markdown.contains("succeeded"))
        #expect(!markdown.contains("failed"))
    }

    @Test func artifactPathValidatorRejectsTraversalAndMissingFiles() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-artifact-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = root.appendingPathComponent("report.md")
        try "# ok".write(to: file, atomically: true, encoding: .utf8)
        let validator = PickyArtifactPathValidator(appSupportRoot: root)

        #expect(try validator.validateReadableFile(path: file.path) == file.standardizedFileURL)
        #expect(throws: PickyArtifactOpeningError.escapedAppSupportRoot("/tmp/evil.md")) {
            try validator.validateReadableFile(path: "/tmp/evil.md")
        }
        #expect(throws: PickyArtifactOpeningError.missingFile(root.appendingPathComponent("missing.md").path)) {
            try validator.validateReadableFile(path: root.appendingPathComponent("missing.md").path)
        }
    }

    @Test func initialTranscriptSubmitsCreateTaskThroughClient() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        let context = PickyContextPacket(
            id: "context-1",
            source: "text",
            capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
            transcript: "hello",
            selectedText: nil,
            cwd: nil,
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: []
        )

        try await viewModel.submit(transcript: "hello", context: context)

        #expect(client.submitted.first?.context.id == "context-1")
        #expect(client.submitted.first?.transcript == "hello")
    }

    @Test func sessionCardMirrorsConversationFieldsFromAgentSession() throws {
        let createdAt = Date(timeIntervalSince1970: 1_800_000_000)
        let message = PickySessionMessage.fixture(id: "m-1", kind: .agentText, text: "hello")
        let queueItem = PickyQueueItem(text: "next", enqueuedAt: createdAt)
        let activity = PickyActivitySummary(edit: 1, bash: 2, thinking: 3, other: 4)
        let session = PickyAgentSession(
            id: "conversation-session",
            title: "Conversation",
            status: .running,
            createdAt: createdAt,
            updatedAt: createdAt,
            lastSummary: "Started",
            logs: [],
            tools: [],
            artifacts: [],
            changedFiles: [],
            messages: [message],
            queuedSteers: [queueItem],
            queuedFollowUps: [PickyQueueItem(text: "follow", enqueuedAt: createdAt)],
            steeringMode: .all,
            followUpMode: .all,
            activitySummary: activity
        )

        let card = PickySessionListViewModel.SessionCard.fromAgentSession(session)

        #expect(card.messages == [message])
        #expect(card.queuedSteers == [queueItem])
        #expect(card.queuedFollowUps.map(\.text) == ["follow"])
        #expect(card.steeringMode == .all)
        #expect(card.followUpMode == .all)
        #expect(card.activitySummary == activity)
    }

    @MainActor @Test func sessionMessageIncrementalEventsAppendReplaceRemoveAndIgnoreStaleSeq() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "conversation-session"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "conversation-session", messageId: "m-1", text: "first", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageReplaced(sessionId: "conversation-session", messageId: "m-1", text: "updated", seq: 2))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "conversation-session", messageId: "m-stale", text: "stale", seq: 2))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageRemoved(sessionId: "conversation-session", messageId: "m-1", seq: 3))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "conversation-session", messageId: "m-old", text: "old", seq: 1))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.messages.isEmpty)
    }

    @MainActor @Test func sessionMessagesImportedAppendsBatchInOneUpdateIgnoresStaleSeqAndUpsertsDuplicates() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "import-session"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "import-session", messageId: "m-hud", text: "hud message", seq: 1))))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessagesImported(
            sessionId: "import-session",
            entries: [("m-pi-1", "pi turn 1"), ("m-hud", "duplicate of hud"), ("m-pi-2", "pi turn 2")],
            seq: 2
        ))))
        let card = try #require(viewModel.sessions.first)
        #expect(card.messages.map(\.id) == ["m-hud", "m-pi-1", "m-pi-2"])
        // v2 `messagesImport` upserts: a repeated id refreshes the text in place
        // instead of appending a second copy or shifting order.
        #expect(card.messages.first?.text == "duplicate of hud")

        // A stale-seq replay of the same import must be dropped by the incremental guard.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessagesImported(
            sessionId: "import-session",
            entries: [("m-pi-3", "stale import")],
            seq: 2
        ))))
        #expect(viewModel.sessions.first?.messages.map(\.id) == ["m-hud", "m-pi-1", "m-pi-2"])
    }

    @MainActor @Test func commandReceiptMessageDecodesAndAppends() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "command-session"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.commandReceiptMessageAppended(sessionId: "command-session", messageId: "cmd-1", command: "/c", status: "failed", detail: "unmerged paths", seq: 1))))

        let message = try #require(viewModel.sessions.first?.messages.first)
        #expect(message.kind == .commandReceipt)
        #expect(message.text == "/c")
        #expect(message.commandReceipt == PickyCommandReceipt(command: "/c", status: .failed, detail: "unmerged paths"))
    }

    @MainActor @Test func sessionSnapshotResetsIncrementalSeqAfterDaemonRestart() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "restart-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "restart-session", messageId: "old-high-seq", text: "old high seq", seq: 10))))
        #expect(viewModel.sessions.first?.messages.map(\.text) == ["old high seq"])

        // After an agentd restart the daemon sends a fresh snapshot for the same session id, but
        // its in-memory incremental seq counter starts over at 1. The snapshot is authoritative and
        // must reset the Swift-side watermark so the new seq=1 event is not dropped as stale.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(id: "restart-session", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "restart-session", messageId: "new-low-seq", text: "new low seq", seq: 1))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.messages.map(\.text) == ["new low seq"])
    }

    // `queueSet` carries both modes on every frame in v2, so a later queue
    // change cannot silently drop the mode the user picked.
    @MainActor @Test func sessionQueueUpdatedAppliesModesAndKeepsThemAcrossQueueChanges() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "queue-session"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "queue-session", steering: ["steer"], followUp: ["follow"], steeringMode: "all", followUpMode: "all", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "queue-session", steering: ["steer-2"], followUp: [], steeringMode: "all", followUpMode: "all", seq: 2))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.queuedSteers.map(\.text) == ["steer-2"])
        #expect(card.queuedFollowUps.isEmpty)
        #expect(card.steeringMode == .all)
        #expect(card.followUpMode == .all)
    }

    @MainActor @Test func sessionQueueUpdatedProjectsQueuedScreenContextEvidence() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "queue-screen-session"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(
            sessionId: "queue-screen-session",
            steering: [EventJSON.QueueItem("inspect this", attachedImagesCount: 2)],
            followUp: ["later"],
            seq: 1
        ))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.queuedSteers.first?.attachedImagesCount == 2)
        #expect(card.queuedFollowUps.first?.attachedImagesCount == nil)
    }

    @MainActor @Test func sessionUpdatedAfterIncrementalEventDoesNotResetConversationRenderState() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "live-conversation", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "live-conversation", messageId: "m-1", text: "rendered answer", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "live-conversation", steering: [], followUp: ["queued follow-up"], steeringMode: nil, followUpMode: nil, seq: 2))))

        // Full lifecycle snapshots must preserve the live incremental projection.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "live-conversation", status: "completed", summary: "Done", updatedAt: "2026-05-01T00:00:05.000Z"))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.status == .completed)
        #expect(card.messages.map(\.text) == ["rendered answer"])
        #expect(card.queuedFollowUps.map(\.text) == ["queued follow-up"])
    }

    @MainActor @Test func sessionMetaUpdatedPreservesIncrementalConversationStateAndAppliesStatus() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "live-conversation", status: "running"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "live-conversation", messageId: "m-1", text: "rendered answer", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "live-conversation", steering: [], followUp: ["queued follow-up"], steeringMode: nil, followUpMode: nil, seq: 2))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.tool(sessionId: "live-conversation", toolCallId: "t-1", name: "bash", status: "succeeded", preview: "ran tests"))))

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(id: "live-conversation", status: "completed", summary: "Done", updatedAt: "2026-05-01T00:00:05.000Z"))))

        let card = try #require(viewModel.sessions.first)
        #expect(card.status == .completed)
        #expect(card.lastSummary == "Done")
        #expect(card.messages.map(\.text) == ["rendered answer"])
        #expect(card.queuedFollowUps.map(\.text) == ["queued follow-up"])
        #expect(card.tools.map(\.toolCallId) == ["t-1"])
    }

    @MainActor @Test func sessionMetaUpdatedBeforeHydrationNeverEmitsTerminalBannerAfterSnapshot() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(
            id: "terminal-race",
            status: "completed",
            summary: "Done",
            updatedAt: "2026-05-01T00:00:06.000Z"
        ))))
        #expect(viewModel.sessions.isEmpty)

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "terminal-race",
            status: "completed",
            summary: "Done",
            updatedAt: "2026-05-01T00:00:05.000Z"
        ))))

        #expect(notifications.delivered.filter { $0.identifier == "terminal-race:completed" }.isEmpty)
    }

    @MainActor @Test func sessionMetaUpdatedBeforeHydrationDiscardsStaleTerminalAfterNewerRunningSnapshot() throws {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(
            id: "retransition",
            status: "completed",
            summary: "Done",
            updatedAt: "2026-05-01T00:00:03.000Z"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(
            id: "retransition",
            status: "running",
            summary: "Resumed",
            updatedAt: "2026-05-01T00:00:04.000Z"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "retransition",
            status: "running",
            summary: "Resumed",
            updatedAt: "2026-05-01T00:00:05.000Z"
        ))))

        let card = try #require(viewModel.sessions.first { $0.id == "retransition" })
        #expect(card.status == .running)
        #expect(notifications.delivered.filter { $0.identifier == "retransition:completed" }.isEmpty)
    }

    @MainActor @Test func completeSnapshotDiscardsPendingTerminalForRemovedSession() throws {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(
            id: "orphan",
            status: "completed",
            summary: "Done",
            updatedAt: "2026-05-01T00:00:03.000Z"
        ))))
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "orphan",
            status: "running",
            summary: "Fresh run",
            updatedAt: "2026-05-01T00:01:00.000Z"
        ))))

        let card = try #require(viewModel.sessions.first { $0.id == "orphan" })
        #expect(card.status == .running)
        #expect(notifications.delivered.filter { $0.identifier == "orphan:completed" }.isEmpty)
    }

    @MainActor @Test func deletingSessionDiscardsPendingTerminalForThatID() throws {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(
            id: "deleted",
            status: "completed",
            summary: "Done",
            updatedAt: "2026-05-01T00:00:03.000Z"
        ))))
        viewModel.finalizeDeletedArchivedSession(sessionID: "deleted")
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "deleted",
            status: "running",
            summary: "Fresh run",
            updatedAt: "2026-05-01T00:01:00.000Z"
        ))))

        let card = try #require(viewModel.sessions.first { $0.id == "deleted" })
        #expect(card.status == .running)
        #expect(notifications.delivered.filter { $0.identifier == "deleted:completed" }.isEmpty)
    }

    @MainActor @Test func deletingAnArchivedPickleForgetsItsUnsentReview() {
        var forgotten: [String] = []
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            forgetReviewDraft: { forgotten.append($0) }
        )

        viewModel.finalizeDeletedArchivedSession(sessionID: "deleted")

        #expect(forgotten == ["deleted"])
    }

    @MainActor @Test func sessionUpdatedBeforeHydrationNeverEmitsTerminalBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "terminal-race",
            status: "completed",
            summary: "Done"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "terminal-race",
            status: "completed",
            summary: "Done",
            updatedAt: "2026-05-01T00:00:05.000Z"
        ))))

        #expect(notifications.delivered.filter { $0.identifier == "terminal-race:completed" }.isEmpty)
    }

    @MainActor @Test func sessionMetaUpdatedAfterHydrationNeverEmitsTerminalBanner() {
        let notifications = PickyNoopNotificationCenter()
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))
        let viewModel = PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: notifications,
            notificationPreferencesProvider: preferences
        )

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "terminal-race",
            status: "running"
        ))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(
            id: "terminal-race",
            status: "completed",
            summary: "Done",
            updatedAt: "2026-05-01T00:00:05.000Z"
        ))))

        #expect(notifications.delivered.filter { $0.identifier == "terminal-race:completed" }.isEmpty)
    }

    @MainActor @Test func sessionMetaUpdatedBeforeHydrationDoesNotCreateAnEmptyConversation() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())

        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMetaUpdated(id: "not-hydrated", status: "completed", summary: "Done"))))

        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.isEmpty)
    }

    @MainActor @Test func sessionUpdatedWithNewPiSessionFileResetsIncrementalConversationState() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "replaced-session", status: "completed", piSessionFilePath: "/tmp/old-pi.jsonl"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "replaced-session", messageId: "m-1", text: "old answer", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "replaced-session", steering: [], followUp: ["old follow-up"], steeringMode: nil, followUpMode: nil, seq: 2))))

        // The daemon republishes the whole projection when a Pickle moves to a
        // fresh Pi session; that snapshot is what discards the old transcript.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "replaced-session",
            title: "New Pickle · picky",
            status: "waiting_for_input",
            summary: "Ready for instructions",
            updatedAt: "2026-05-01T00:00:05.000Z",
            piSessionFilePath: "/tmp/new-pi.jsonl"
        ))))

        let card = try #require(viewModel.sessions.first)
        // The daemon's English placeholder is shown with the app's own word for it.
        #expect(card.title == "\(L10n.t("pickle.placeholderTitle")) · picky")
        #expect(card.status == .waiting_for_input)
        #expect(card.lastSummary == "Ready for instructions")
        #expect(card.messages.isEmpty)
        #expect(card.queuedFollowUps.isEmpty)
        #expect(card.piSessionFilePath == "/tmp/new-pi.jsonl")
    }

    @MainActor @Test func freshPiSessionResetClearsConversationEvenIfDiagnosticLogAlreadyUpdatedPath() throws {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "replaced-session", status: "completed", piSessionFilePath: "/tmp/old-pi.jsonl"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionMessageAppended(sessionId: "replaced-session", messageId: "m-1", text: "old answer", seq: 1))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionQueueUpdated(sessionId: "replaced-session", steering: [], followUp: ["old follow-up"], steeringMode: nil, followUpMode: nil, seq: 2))))

        // PiSdkRuntime used to emit the new `pi session:` diagnostic before the replacement
        // snapshot. The log event pre-updated the card's piSessionFilePath, so the subsequent
        // empty replacement snapshot looked like an ordinary transient sessionUpdated and the HUD
        // preserved stale Earlier history.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionLog(sessionId: "replaced-session", line: "pi session: /tmp/new-pi.jsonl"))))
        // The daemon republishes the whole projection when a Pickle moves to a
        // fresh Pi session; that snapshot is what discards the old transcript.
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionSnapshot(
            id: "replaced-session",
            title: "New Pickle · picky",
            status: "waiting_for_input",
            summary: "Ready for instructions",
            updatedAt: "2026-05-01T00:00:05.000Z",
            piSessionFilePath: "/tmp/new-pi.jsonl"
        ))))

        let card = try #require(viewModel.sessions.first)
        // The daemon's English placeholder is shown with the app's own word for it.
        #expect(card.title == "\(L10n.t("pickle.placeholderTitle")) · picky")
        #expect(card.status == .waiting_for_input)
        #expect(card.lastSummary == "Ready for instructions")
        #expect(card.messages.isEmpty)
        #expect(card.queuedFollowUps.isEmpty)
        #expect(card.logPreview.isEmpty)
        #expect(card.piSessionFilePath == "/tmp/new-pi.jsonl")
    }

    @MainActor @Test func sessionActivityUpdatedMirrorsSummary() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(id: "activity-session"))))
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionActivityUpdated(sessionId: "activity-session", edit: 2, bash: 3, thinking: 4, other: 5, seq: 1))))

        #expect(viewModel.sessions.first?.activitySummary == PickyActivitySummary(edit: 2, bash: 3, thinking: 4, other: 5))
    }

    @MainActor @Test func appliesProjectionBootstrapAfterProtocolCutover() {
        let viewModel = PickySessionListViewModel(client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        viewModel.apply(.protocolEvent(.fixture(eventJSON: events.sessionUpdated(
            id: "session-001",
            title: "Current v1 projection",
            status: "running"
        ))))

        for eventJSON in [
            #"{"id":"projection-transaction","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionTransaction","sessionId":"session-001","epoch":"epoch-001","baseRevision":4,"revision":5,"mutations":[{"type":"metaPatch","patch":{"status":"completed"}}]}"#,
            #"{"id":"projection-snapshot","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionSnapshot","sessionId":"session-001","epoch":"epoch-001","revision":5,"complete":false,"omittedFields":["messages"],"projection":{"id":"session-001","title":"Dormant v2 projection","status":"completed","createdAt":"2026-08-24T00:00:00.000Z","updatedAt":"2026-08-24T00:00:00.000Z"}}"#,
        ] {
            viewModel.apply(.protocolEvent(.fixture(eventJSON: eventJSON)))
        }

        #expect(viewModel.sessions.count == 1)
        #expect(viewModel.sessions.first?.title == "Dormant v2 projection")
        #expect(viewModel.sessions.first?.status == .completed)
    }

    @Test func clearQueueSendsClearQueueCommandEnvelope() async throws {
        let client = FakePickyAgentClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        try await viewModel.clearQueue(sessionID: "queue-session", kind: .all)

        let command = try #require(client.sentCommands.last)
        #expect(command.type == .clearQueue)
        #expect(command.sessionId == "queue-session")
        #expect(command.kind == .all)
    }
}

@MainActor

/// Fixed-deadline pause. PREFER `wait(until:)` for new tests — settle() exists
/// only for the two legacy patterns that polling cannot express:
///
///   1. Negative wait: prove that some state stays unchanged after a known
///      timer elapses (e.g. "running pickle is NOT released after the 50ms
///      archive-commit delay"). The asserted condition is true the entire
///      time, so polling would return immediately and skip the timer entirely.
///
///   2. Setup drain: flush an emit + AsyncStream + reducer chain to seed the
///      view model before exercising *another* async behavior (NotificationCenter
///      target, archive timer, terminal sync command, slash-command request).
///      The test's real subject under test is the second async channel; the
///      transport drain here is incidental, so a single fixed pause is
///      simpler than a predicate.
///
/// Do NOT use settle() to wait for a positive state change — that is the exact
/// pattern Phase 5 removed, and re-introducing it brings the original timing
/// flake back. Use `wait(until:)` instead.
private func settle() async throws {
    try await Task.sleep(nanoseconds: 200_000_000)
}

/// Polls `predicate` on the @MainActor until it returns true or `deadline`
/// elapses. Replaces fixed-time `settle()` waits whose intent is "wait for
/// X to become true" — deterministic when the underlying async dispatch is
/// faster than the deadline, and never longer than necessary. On timeout it
/// returns without throwing so the caller's `#expect` surfaces a clear
/// assertion failure instead of a generic timeout.
@MainActor
private func wait(
    until predicate: () -> Bool,
    deadline: Duration = .milliseconds(1500),
    poll: Duration = .milliseconds(2)
) async throws {
    let start = ContinuousClock.now
    while !predicate() {
        if ContinuousClock.now - start >= deadline { return }
        try await Task.sleep(for: poll)
    }
}

/// Builds projection v2 protocol envelopes behind the v1 call-site shape.
/// One instance per test (Swift Testing makes a fresh suite value for every
/// test) owns the per-session revision cursor: the first frame for a session
/// installs a snapshot and later frames patch it, exactly like the daemon.
@MainActor
private final class EventJSON {
    private let builder = PickyProjectionEventFixtures()

    // MARK: - Session metadata

    func sessionUpdated(
        id: String = "session-1",
        title: String = "Investigate current screen",
        status: String = "running",
        summary: String = "Started",
        createdAt: String = "2026-05-01T00:00:00.000Z",
        updatedAt: String = "2026-05-01T00:00:00.000Z",
        logs: [String] = [],
        cwd: String = testProjectCwd,
        piSessionFilePath: String? = nil,
        notifyMainOnCompletion: Bool? = nil,
        notifyMacOSOnCompletion: Bool? = nil,
        pinned: Bool? = nil,
        lastRequest: String? = nil,
        asyncWorkSummaryJSON: String? = nil,
        agentCycleJSON: String? = nil,
        unread: Bool? = nil,
        seq: Int? = nil
    ) -> String {
        let scalars = scalarFields(
            id: id,
            title: title,
            status: status,
            summary: summary,
            createdAt: createdAt,
            updatedAt: updatedAt,
            cwd: cwd,
            piSessionFilePath: piSessionFilePath,
            notifyMainOnCompletion: notifyMainOnCompletion,
            notifyMacOSOnCompletion: notifyMacOSOnCompletion,
            pinned: pinned,
            lastRequest: lastRequest,
            asyncWorkSummaryJSON: asyncWorkSummaryJSON,
            agentCycleJSON: agentCycleJSON,
            unread: unread
        )
        if !builder.hasSnapshottedSession(id) {
            return builder.snapshotEventJSON(
                id: "event-\(id)-\(status)",
                sessionID: id,
                projectionJSON: projectionJSON(scalars: scalars, logs: logs),
                timestamp: updatedAt
            )
        }
        // The daemon owns `thinkingPreview` and the pending extension UI
        // request: a whole-session update that carries neither means both are
        // over, so clear them explicitly instead of leaving stale text pinned.
        var mutations = [
            PickyProjectionEventFixtures.metaPatchMutation("\(scalars),\"thinkingPreview\":null"),
            "{\"type\":\"extensionUiRequestSet\",\"request\":null}",
        ]
        if !logs.isEmpty { mutations.append(logsSetMutation(logs)) }
        return builder.transactionEventJSON(
            id: "event-\(id)-\(status)",
            sessionID: id,
            mutations: mutations,
            seq: seq,
            timestamp: updatedAt
        )
    }

    /// An authoritative membership removal wipes the session; the daemon's next
    /// publication for that id is a fresh snapshot, not a patch.
    func forgetSession(_ id: String) {
        builder.forgetSession(id)
    }

    func sessionMetaUpdated(
        id: String = "session-1",
        title: String = "Investigate current screen",
        status: String = "running",
        summary: String = "Started",
        createdAt: String = "2026-05-01T00:00:00.000Z",
        updatedAt: String = "2026-05-01T00:00:00.000Z",
        cwd: String = testProjectCwd
    ) -> String {
        // A metadata patch never carries the conversation, so it stays a
        // transaction even for a session this builder has not snapshotted:
        // the view model then has no projection to patch, matching the v1
        // "meta ignored before hydration" contract.
        let fields = """
        "id":\(encode(id)),"title":\(encode(title)),"status":\(encode(status)),"cwd":\(encode(cwd)),\
        "createdAt":\(encode(createdAt)),"updatedAt":\(encode(updatedAt)),"lastSummary":\(encode(summary))
        """
        return builder.transactionEventJSON(
            id: "meta-\(id)-\(status)",
            sessionID: id,
            mutations: [PickyProjectionEventFixtures.metaPatchMutation(fields)],
            timestamp: updatedAt
        )
    }

    func sessionSnapshot(
        id: String = "session-1",
        title: String = "Investigate current screen",
        status: String = "running",
        summary: String = "Started",
        createdAt: String = "2026-05-01T00:00:00.000Z",
        updatedAt: String = "2026-05-01T00:00:00.000Z",
        logs: [String] = [],
        piSessionFilePath: String? = nil,
        archived: Bool? = nil
    ) -> String {
        var scalars = scalarFields(
            id: id,
            title: title,
            status: status,
            summary: summary,
            createdAt: createdAt,
            updatedAt: updatedAt,
            cwd: testProjectCwd,
            piSessionFilePath: piSessionFilePath,
            notifyMainOnCompletion: nil,
            notifyMacOSOnCompletion: nil,
            pinned: nil,
            lastRequest: nil,
            asyncWorkSummaryJSON: nil
        )
        if let archived { scalars += ",\"archived\":\(archived)" }
        return builder.snapshotEventJSON(
            id: "snapshot-\(id)-\(status)",
            sessionID: id,
            projectionJSON: projectionJSON(scalars: scalars, logs: logs),
            timestamp: updatedAt
        )
    }

    func sessionUpdatedWithPending(
        id: String = "session-1",
        requestId: String = "ui-form",
        status: String = "waiting_for_input",
        summary: String = "Waiting for input",
        updatedAt: String = "2026-05-01T00:00:02.000Z"
    ) -> String {
        let request = """
        {"id":\(encode(requestId)),"sessionId":\(encode(id)),"method":"askUserQuestion","title":"Continue?",\
        "prompt":"Pick one","options":null,"questions":[{"id":"choice","type":"radio","prompt":"Choice",\
        "options":[{"value":"a","label":"A"}],"required":true}],"createdAt":\(encode(updatedAt))}
        """
        let scalars = """
        "id":\(encode(id)),"title":"Investigate current screen","status":\(encode(status)),"cwd":\(encode(testProjectCwd)),\
        "createdAt":"2026-05-01T00:00:00.000Z","updatedAt":\(encode(updatedAt)),"lastSummary":\(encode(summary))
        """
        if !builder.hasSnapshottedSession(id) {
            return builder.snapshotEventJSON(
                id: "event-\(id)-pending",
                sessionID: id,
                projectionJSON: "{\(scalars),\"pendingExtensionUiRequest\":\(request)}",
                timestamp: updatedAt
            )
        }
        return builder.transactionEventJSON(
            id: "event-\(id)-pending",
            sessionID: id,
            mutations: [
                PickyProjectionEventFixtures.metaPatchMutation(scalars),
                "{\"type\":\"extensionUiRequestSet\",\"request\":\(request)}",
            ],
            timestamp: updatedAt
        )
    }

    func sessionUpdatedWithThinking(
        id: String = "session-1",
        status: String = "running",
        summary: String = "Started",
        thinkingPreview: String,
        updatedAt: String = "2026-05-01T00:00:01.000Z"
    ) -> String {
        let fields = """
        "status":\(encode(status)),"updatedAt":\(encode(updatedAt)),"lastSummary":\(encode(summary)),\
        "thinkingPreview":\(encode(thinkingPreview))
        """
        return builder.transactionEventJSON(
            id: "event-\(id)-thinking",
            sessionID: id,
            mutations: [PickyProjectionEventFixtures.metaPatchMutation(fields)],
            timestamp: updatedAt
        )
    }

    // MARK: - Owned collections

    func sessionLog(sessionId: String, line: String) -> String {
        builder.transactionEventJSON(
            id: "event-log",
            sessionID: sessionId,
            mutations: [PickyProjectionEventFixtures.logAppendMutation(line)],
            timestamp: "2026-05-01T00:00:03.000Z"
        )
    }

    func tool(sessionId: String, toolCallId: String, name: String, status: String, preview: String) -> String {
        let tool = """
        {"toolCallId":\(encode(toolCallId)),"name":\(encode(name)),"status":\(encode(status)),\
        "preview":\(encode(preview)),"startedAt":"2026-05-01T00:00:02.000Z","endedAt":null}
        """
        return builder.transactionEventJSON(
            id: "event-tool-\(status)",
            sessionID: sessionId,
            mutations: ["{\"type\":\"toolUpsert\",\"tool\":\(tool)}"],
            timestamp: "2026-05-01T00:00:03.000Z"
        )
    }

    func sessionMessageAppended(sessionId: String, messageId: String, text: String, seq: Int) -> String {
        builder.transactionEventJSON(
            id: "event-message-append-\(seq)",
            sessionID: sessionId,
            mutations: ["{\"type\":\"messageAppend\",\"message\":\(agentMessageJSON(messageId: messageId, text: text))}"],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    func sessionMessageOfKindAppended(sessionId: String, messageId: String, text: String, seq: Int, kind: String = "user_text") -> String {
        let message = """
        {"id":\(encode(messageId)),"kind":\(encode(kind)),"createdAt":"2026-05-01T00:00:04.000Z",\
        "originatedBy":"user","text":\(encode(text))}
        """
        return builder.transactionEventJSON(
            id: "event-user-message-append-\(seq)",
            sessionID: sessionId,
            mutations: ["{\"type\":\"messageAppend\",\"message\":\(message)}"],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    func sessionMessagesImported(sessionId: String, entries: [(messageId: String, text: String)], seq: Int) -> String {
        let messages = entries.map { entry in
            """
            {"id":\(encode(entry.messageId)),"kind":"agent_text","createdAt":"2026-05-01T00:00:04.000Z",\
            "originatedBy":"pi_extension","text":\(encode(entry.text))}
            """
        }.joined(separator: ",")
        return builder.transactionEventJSON(
            id: "event-messages-imported-\(seq)",
            sessionID: sessionId,
            mutations: ["{\"type\":\"messagesImport\",\"messages\":[\(messages)]}"],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    func sessionMessageReplaced(sessionId: String, messageId: String, text: String, seq: Int) -> String {
        builder.transactionEventJSON(
            id: "event-message-replace-\(seq)",
            sessionID: sessionId,
            mutations: [
                """
                {"type":"messageReplace","messageId":\(encode(messageId)),\
                "message":\(agentMessageJSON(messageId: messageId, text: text))}
                """,
            ],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    func sessionMessageRemoved(sessionId: String, messageId: String, seq: Int) -> String {
        builder.transactionEventJSON(
            id: "event-message-remove-\(seq)",
            sessionID: sessionId,
            mutations: ["{\"type\":\"messageRemove\",\"messageId\":\(encode(messageId))}"],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    func commandReceiptMessageAppended(
        sessionId: String,
        messageId: String,
        command: String,
        status: String,
        detail: String? = nil,
        seq: Int
    ) -> String {
        let encodedDetail = detail.map { ",\"detail\":\(encode($0))" } ?? ""
        let message = """
        {"id":\(encode(messageId)),"kind":"command_receipt","createdAt":"2026-05-01T00:00:04.000Z",\
        "text":\(encode(command)),"commandReceipt":{"command":\(encode(command)),"status":\(encode(status))\(encodedDetail)}}
        """
        return builder.transactionEventJSON(
            id: "event-command-receipt-\(seq)",
            sessionID: sessionId,
            mutations: ["{\"type\":\"messageAppend\",\"message\":\(message)}"],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    /// A queued steer/follow-up. String literals keep text-only call sites
    /// unchanged; `attachedImagesCount` covers the screen-context queues.
    struct QueueItem: ExpressibleByStringLiteral {
        let text: String
        let attachedImagesCount: Int?

        init(_ text: String, attachedImagesCount: Int? = nil) {
            self.text = text
            self.attachedImagesCount = attachedImagesCount
        }

        init(stringLiteral value: String) {
            self.init(value)
        }
    }

    func sessionQueueUpdated(
        sessionId: String,
        steering: [QueueItem],
        followUp: [QueueItem],
        steeringMode: String? = nil,
        followUpMode: String? = nil,
        heldInputsJSON: String = "[]",
        seq: Int
    ) -> String {
        // v2 `queueSet` owns both modes, so an unspecified mode keeps the
        // daemon default instead of the previous card value.
        let mutation = """
        {"type":"queueSet","queuedSteers":\(queueItemsJSON(steering)),"queuedFollowUps":\(queueItemsJSON(followUp)),\
        "scheduledMessages":[],"heldInputs":\(heldInputsJSON),"steeringMode":\(encode(steeringMode ?? "one-at-a-time")),\
        "followUpMode":\(encode(followUpMode ?? "one-at-a-time"))}
        """
        return builder.transactionEventJSON(
            id: "event-queue-\(seq)",
            sessionID: sessionId,
            mutations: [mutation],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    func sessionSubagentRunsUpdated(sessionId: String, runs: [PickySubagentRun], seq: Int) -> String {
        builder.transactionEventJSON(
            id: "event-subagent-runs-\(seq)",
            sessionID: sessionId,
            mutations: [PickyProjectionEventFixtures.subagentRunsSetMutation(runs)],
            seq: seq,
            timestamp: "2026-07-14T01:00:00.000Z"
        )
    }

    func sessionActivityUpdated(sessionId: String, edit: Int, bash: Int, thinking: Int, other: Int, seq: Int) -> String {
        builder.transactionEventJSON(
            id: "event-activity-\(seq)",
            sessionID: sessionId,
            mutations: [
                """
                {"type":"activitySet","activitySummary":{"edit":\(edit),"bash":\(bash),"thinking":\(thinking),"other":\(other)}}
                """,
            ],
            seq: seq,
            timestamp: "2026-05-01T00:00:04.000Z"
        )
    }

    func sessionTodoStateUpdated(
        sessionId: String = "session-1",
        seq: Int,
        cleared: Bool = false,
        taskStatus: String = "in_progress"
    ) -> String {
        let todoState = cleared
            ? "null"
            : """
            {"tasks":[{"id":"todo-1","content":"Implement HUD","status":\(encode(taskStatus)),\
            "activeForm":"Implementing HUD"}],"updatedAt":"2026-07-14T01:00:00.000Z"}
            """
        return builder.transactionEventJSON(
            id: "event-todo-\(seq)",
            sessionID: sessionId,
            mutations: ["{\"type\":\"todoSet\",\"todoState\":\(todoState)}"],
            seq: seq,
            timestamp: "2026-07-14T01:00:00.000Z"
        )
    }

    // MARK: - Non-projection events

    func slashCommandsSnapshot(
        sessionId: String = "session-commands",
        requestId: String?,
        commandNames: [String] = ["deploy", "fix-tests", "skill:context7-cli"]
    ) -> String {
        let encodedRequestId = requestId.map { ",\"requestId\":\(encode($0))" } ?? ""
        let commands = commandNames.enumerated().map { index, name in
            let source: String
            switch index {
            case 1: source = "prompt"
            case 2: source = "skill"
            default: source = "extension"
            }
            return "{\"name\":\(encode(name)),\"description\":\(encode(name)),\"source\":\"\(source)\"}"
        }.joined(separator: ",")
        return """
        {"id":"event-slash-commands","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:00.000Z","type":"slashCommandsSnapshot","sessionId":\(encode(sessionId))\(encodedRequestId),"commands":[\(commands)]}
        """
    }

    func sessionResourcesReloaded(sessionId: String = "session-commands") -> String {
        """
        {"id":"event-resources-reloaded","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:01.000Z","type":"sessionResourcesReloaded","sessionId":"\(sessionId)"}
        """
    }

    func extensionUiRequest() -> String {
        """
        {"id":"event-ui","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:02.000Z","type":"extensionUiRequest","request":{"id":"ui-1","sessionId":"session-1","method":"confirm","title":"Confirm","prompt":"Proceed?","options":null,"createdAt":"2026-05-01T00:00:02.000Z"}}
        """
    }

    func askUserQuestionRequest() -> String {
        """
        {"id":"event-ui-form","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:02.000Z","type":"extensionUiRequest","request":{"id":"ui-form","sessionId":"session-1","method":"askUserQuestion","title":"Confirm memory","description":"Pick what to save","questions":[{"id":"scope","type":"radio","prompt":"Scope?","options":[{"value":"user","label":"User"},{"value":"project","label":"Project"}],"default":"project"},{"id":"items","type":"checkbox","prompt":"Items?","options":[{"value":"rule","label":"Rule"}],"default":["rule"],"allowOther":true},{"id":"note","type":"text","prompt":"Note","required":false}],"createdAt":"2026-05-01T00:00:02.000Z"}}
        """
    }

    func setEditorTextRequest(text: String) -> String {
        """
        {"id":"event-ui-editor-text","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:02.000Z","type":"extensionUiRequest","request":{"id":"ui-editor-text","sessionId":"session-1","method":"set_editor_text","text":\(encode(text)),"createdAt":"2026-05-01T00:00:02.000Z"}}
        """
    }

    func sessionRewound(sessionId: String, editorText: String?, removedIds: [String], removedMessageCount: Int? = nil, undoAvailable: Bool? = nil) -> String {
        let encodedEditorText = editorText.map { encode($0) } ?? "null"
        let encodedRemovedIds = PickyProjectionEventFixtures.encodeStrings(removedIds)
        let count = removedMessageCount.map { ",\"removedMessageCount\":\($0)" } ?? ""
        let undo = undoAvailable.map { ",\"undoAvailable\":\($0)" } ?? ""
        return """
        {"id":"event-session-rewound","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:04.000Z","type":"sessionRewound","sessionId":"\(sessionId)","editorText":\(encodedEditorText),"removedIds":\(encodedRemovedIds)\(count)\(undo)}
        """
    }

    func sessionRewindUndone(sessionId: String, restoredIds: [String]) -> String {
        """
        {"id":"event-session-rewind-undone","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:05.000Z","type":"sessionRewindUndone","sessionId":"\(sessionId)","restoredIds":\(PickyProjectionEventFixtures.encodeStrings(restoredIds))}
        """
    }

    func terminalSessionSyncOutcome(
        sessionId: String = "session-1",
        baselineFound: Bool,
        importedMessageCount: Int,
        activeLastMessageId: String? = nil,
        baselinePiMessageId: String? = nil
    ) -> String {
        let active = activeLastMessageId.map { ",\"activeLastMessageId\":\"\($0)\"" } ?? ""
        let baseline = baselinePiMessageId.map { ",\"baselinePiMessageId\":\"\($0)\"" } ?? ""
        return """
        {"id":"event-tso-\(sessionId)-\(importedMessageCount)","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:04.000Z","type":"terminalSessionSyncOutcome","sessionId":"\(sessionId)","baselineFound":\(baselineFound),"importedMessageCount":\(importedMessageCount)\(active)\(baseline)}
        """
    }

    // MARK: - Payload helpers

    /// Patch-safe scalar metadata. Owned collections stay out of `metaPatch`,
    /// which rejects unknown keys.
    private func scalarFields(
        id: String,
        title: String,
        status: String,
        summary: String,
        createdAt: String,
        updatedAt: String,
        cwd: String,
        piSessionFilePath: String?,
        notifyMainOnCompletion: Bool?,
        notifyMacOSOnCompletion: Bool?,
        pinned: Bool?,
        lastRequest: String?,
        asyncWorkSummaryJSON: String?,
        agentCycleJSON: String? = nil,
        unread: Bool? = nil
    ) -> String {
        var fields = """
        "id":\(encode(id)),"title":\(encode(title)),"status":\(encode(status)),"cwd":\(encode(cwd)),\
        "createdAt":\(encode(createdAt)),"updatedAt":\(encode(updatedAt)),"lastSummary":\(encode(summary))
        """
        if let piSessionFilePath { fields += ",\"piSessionFilePath\":\(encode(piSessionFilePath))" }
        if let notifyMainOnCompletion { fields += ",\"notifyMainOnCompletion\":\(notifyMainOnCompletion)" }
        if let notifyMacOSOnCompletion { fields += ",\"notifyMacOSOnCompletion\":\(notifyMacOSOnCompletion)" }
        if let pinned { fields += ",\"pinned\":\(pinned)" }
        if let lastRequest { fields += ",\"lastRequest\":{\"source\":\"steer\",\"text\":\(encode(lastRequest))}" }
        if let asyncWorkSummaryJSON { fields += ",\"asyncWorkSummary\":\(asyncWorkSummaryJSON)" }
        if let agentCycleJSON { fields += ",\"agentCycle\":\(agentCycleJSON)" }
        // The daemon owns the mark: `true` sets it, `false` sends the clear.
        if let unread { fields += unread ? ",\"unread\":true" : ",\"unread\":null" }
        return fields
    }

    private func projectionJSON(scalars: String, logs: [String]) -> String {
        """
        {\(scalars),"logs":\(PickyProjectionEventFixtures.encodeStrings(logs)),"tools":[],"artifacts":[],"changedFiles":[]}
        """
    }

    private func logsSetMutation(_ logs: [String]) -> String {
        "{\"type\":\"logsSet\",\"logs\":\(PickyProjectionEventFixtures.encodeStrings(logs))}"
    }

    private func agentMessageJSON(messageId: String, text: String) -> String {
        """
        {"id":\(encode(messageId)),"kind":"agent_text","createdAt":"2026-05-01T00:00:04.000Z",\
        "originatedBy":"main_agent","text":\(encode(text)),"question":null,"cancelledAt":null,\
        "report":null,"errorContext":null,"errorMessage":null}
        """
    }

    private func queueItemsJSON(_ queueItems: [QueueItem]) -> String {
        let items = queueItems.map { item in
            let attached = item.attachedImagesCount.map { ",\"attachedImagesCount\":\($0)" } ?? ""
            return "{\"text\":\(encode(item.text)),\"enqueuedAt\":\"2026-05-01T00:00:04.000Z\"\(attached)}"
        }
        return "[\(items.joined(separator: ","))]"
    }

    private func encode(_ value: String) -> String {
        PickyProjectionEventFixtures.encodeString(value)
    }
}

private extension PickySessionMessage {
    static func fixture(id: String, kind: PickySessionMessageKind, text: String?) -> PickySessionMessage {
        PickySessionMessage(
            id: id,
            kind: kind,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            originatedBy: .mainAgent,
            text: text,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            errorContext: nil,
            errorMessage: nil
        )
    }
}

private extension PickySessionListViewModel.SessionCard {
    static func fixture(artifacts: [PickyArtifact]) -> PickySessionListViewModel.SessionCard {
        PickySessionListViewModel.SessionCard(
            id: "session-links",
            title: "Link task",
            status: .completed,
            cwd: "/tmp/project",
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            updatedAt: Date(timeIntervalSince1970: 1_800_000_100),
            lastSummary: "Done", thinkingPreview: nil, logPreview: "", lastRequestText: nil, lastRequestAt: nil,
            tools: [], artifacts: artifacts, changedFiles: [], messages: [], queuedSteers: [], queuedFollowUps: [],
            steeringMode: .oneAtATime, followUpMode: .oneAtATime, activitySummary: .zero,
            pendingExtensionUiRequest: nil, piSessionFilePath: nil, notifyMainOnCompletion: nil,
            pinned: false, archived: false
        )
    }
}

private func sessionProjectionRemovedJSON(sessionID: String) -> String {
    #"{"id":"host-event-removed","protocolVersion":"\#(pickyAgentProtocolVersion)","timestamp":"2026-10-22T12:00:00.000Z","type":"sessionProjectionRemoved","sessionId":"\#(sessionID)"}"#
}

private extension PickyEventEnvelope {
    static func fixture(eventJSON: String) -> PickyEventEnvelope {
        try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(eventJSON.utf8))
    }
}

private extension PickyAgentSession {
    static func fixture(
        lastSummary: String,
        status: PickySessionStatus,
        tools: [PickyToolActivity] = [PickyToolActivity(toolCallId: "tool-1", name: "bash", status: "succeeded", preview: "tests passed", startedAt: nil, endedAt: nil)]
    ) -> PickyAgentSession {
        PickyAgentSession(
            id: "session-report",
            title: "Report task",
            status: status,
            cwd: "/tmp/project",
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            updatedAt: Date(timeIntervalSince1970: 1_800_000_100),
            lastSummary: lastSummary, logs: [], tools: tools, artifacts: [], changedFiles: [], pendingExtensionUiRequest: nil
        )
    }
}

@MainActor
private final class RecordingReviewPresenter: PickyReviewPresenting {
    private(set) var opened: [(context: PickyReviewSessionContext, request: PickyReviewOpenRequest)] = []

    func openReview(context: PickyReviewSessionContext, request: PickyReviewOpenRequest) {
        opened.append((context, request))
    }
}
