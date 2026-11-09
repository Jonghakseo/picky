//
//  PickyGithubPullRequestStore.swift
//  Picky
//
//  The app's side of the pull requests the Host follows (docs/github-connector-plan.md 5). The Host finds each Pickle's pull
//  request, reads its reviews and CI, and runs the popover's actions; this store keeps what it sends (`githubPullRequestsUpdated`,
//  `githubPullRequestDetail`, `githubActionResult`) per session and sends the user's choices back as commands. The app never runs
//  `gh` and never sees a token.
//
//  One observable model per session. A chip, a dock row, or a popover reads only its own session's model, so another Pickle's
//  review never redraws them (the context line's performance contract, docs/perf-profiling.md). The Hub card reads the list.
//
//  The browser opens only for a button that says so, and only for the pull request's own page.
//

import AppKit
import Combine
import Foundation
import Observation
import SwiftUI

/// What one Pickle shows of its pull requests, and what its popover is doing.
@MainActor
@Observable
final class PickyGithubSessionModel {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    let sessionID: String
    fileprivate(set) var summaries: [PickyGithubPullRequestSummary] = []
    /// What the user unlinked from this Pickle: the context details list them with "다시 연결".
    fileprivate(set) var unlinked: [PickyGithubUnlinkedPullRequest] = []
    /// The threads and failing jobs, read once for the pull request whose popover is open.
    fileprivate(set) var detail: PickyGithubPullRequestDetail?
    fileprivate(set) var action: PickyGithubActionState = .idle
    /// Reviewers the user asked again from this popover.
    fileprivate(set) var requestedAgain: Set<String> = []
    /// The activity the user chose 나중에 for; the popover's box stays collapsed until another one arrives.
    fileprivate(set) var laterActivityAt: Date?
    /// The activity (its `at`, per pull request `id`) the user has seen by opening the popover: the chip's dot stays off for it,
    /// while the popover's box still offers to hand it over. Another activity brings the dot back. Kept for this app run only.
    fileprivate(set) var seenActivityAt: [String: Date] = [:]
    /// The card's "PR 지켜보기" switch. Off, the chip shows no new-activity mark.
    fileprivate(set) var watching = true
    /// Why the last "피클에게 맡기기" did not arrive (the Host's words), until the next try or the next answer. Empty means unknown.
    fileprivate(set) var handOffFailure: String?
    /// Why the Host refused the last change of the auto-management section (its switch, response style, or note): its words, until the
    /// next try or the next time the popover opens. Empty means the Host gave none.
    fileprivate(set) var autoManageFailure: String?
    /// Why the last "다시 연결" of a pull request (its `id`) was refused, until the next try.
    fileprivate(set) var relinkFailures: [String: String] = [:]

    init(sessionID: String) {
        self.sessionID = sessionID
    }

    /// The pull request the chip shows.
    var primary: PickyGithubPullRequestSummary? { PickyGithubPullRequestSelection.primary(of: summaries) }

    /// A human review, a human comment, or a CI failure the user has not handled: the blue dot on the chip and the dock row.
    var hasUnreadActivity: Bool {
        watching && summaries.contains { !$0.isUnreadable && !isActivitySeen($0) && $0.activity != nil }
    }

    /// The user already opened the popover while this activity was there.
    func isActivitySeen(_ summary: PickyGithubPullRequestSummary) -> Bool {
        guard let at = summary.activity?.at else { return false }
        return seenActivityAt[summary.id] == at
    }

    var popoverInputs: PickyGithubPopoverPresentation.Inputs {
        .init(detail: detail, action: action, requestedAgain: requestedAgain, laterActivityAt: laterActivityAt, handOffFailure: handOffFailure, autoManageFailure: autoManageFailure, watching: watching, now: Date())
    }
}

@MainActor
@Observable
final class PickyGithubPullRequestStore {
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        var log: (String) -> Void
        var openURL: (URL) -> Void = { url in
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
            NSWorkspace.shared.open(url)
        }
        /// Opens Hub > Integrations (the GitHub card), from a popover whose "PR 지켜보기" switch is off.
        var openIntegrations: () -> Void = {}

        /// Sends nothing: for a Hub that has no connection (unit tests, renders).
        static let inert = Environment(send: { _ in }, log: { _ in })
    }

    /// One row of the Hub card's list.
    struct FollowedRow: Equatable, Identifiable {
        let sessionID: String
        let summary: PickyGithubPullRequestSummary
        let hasUnreadActivity: Bool
        var id: String { "\(sessionID)|\(summary.id)" }
    }

    /// The user unlinked a pull request: the HUD shows the undo toast.
    struct UnlinkNotice: Equatable {
        let sessionID: String
        let repo: String
        let number: Int
    }

    /// The Host refused the toast's undo: the HUD shows the toast again, in error tone, with the Host's reason (empty when it gave none).
    struct RelinkFailureNotice: Equatable {
        let sessionID: String
        let number: Int
        let reason: String
    }

    /// The card's switch, as the Host last sent it.
    private(set) var watching = true
    /// Counts every change to which sessions follow what, for views that list them (the Hub card).
    private(set) var listRevision = 0

    @ObservationIgnored let unlinkNotices = PassthroughSubject<UnlinkNotice, Never>()
    @ObservationIgnored let relinkFailureNotices = PassthroughSubject<RelinkFailureNotice, Never>()
    @ObservationIgnored private let environment: Environment
    /// The response styles the popover picks from and the hand-off menu lists. The Hub card edits them through the same store.
    @ObservationIgnored let styles: PickyGithubResponseStyleStore
    @ObservationIgnored private var models: [String: PickyGithubSessionModel] = [:]
    @ObservationIgnored private var lastRevision = -1
    /// The sessions the app shows, as last asked for. Sent again after a reconnect.
    @ObservationIgnored private var tracked: [String]?
    /// Sessions whose popover is open, with the pull request it reads.
    @ObservationIgnored private var openPopovers: [String: (repo: String, number: Int)] = [:]
    /// Actions waiting for the Host's `githubActionResult`.
    @ObservationIgnored private var pendingActions: [String: (sessionID: String, kind: PickyGithubActionKind, login: String?)] = [:]
    /// Hand-offs, auto-management changes, and relinks waiting for the Host's `ack` or `error`, by command id.
    @ObservationIgnored private var pendingHandOffs: [String: String] = [:]
    @ObservationIgnored private var pendingAutoManage: [String: String] = [:]
    @ObservationIgnored private var pendingRelinks: [String: (sessionID: String, repo: String, number: Int, reportsInToast: Bool)] = [:]
    @ObservationIgnored private var sendTail: Task<Void, Never> = Task {}
    @ObservationIgnored private var observation: Task<Void, Never>?

    init(environment: Environment, styles: PickyGithubResponseStyleStore? = nil) {
        self.environment = environment
        self.styles = styles ?? PickyGithubResponseStyleStore(environment: .inert)
    }

    /// A store that sends through `client` and follows its events. Subscribe before the connection starts: the Host sends the
    /// whole picture as soon as the app registers.
    convenience init(
        client: any PickyAgentClient,
        log: @escaping (String) -> Void,
        openIntegrations: @escaping () -> Void = {},
        styles: PickyGithubResponseStyleStore? = nil
    ) {
        self.init(environment: .init(send: { [client] in try await client.send($0) }, log: log, openIntegrations: openIntegrations), styles: styles)
        let events = client.events
        observation = Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .connected: self.connected()
                case .disconnected: self.disconnected()
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .githubPullRequestsUpdated(let update): self.apply(update)
                    case .githubPullRequestDetail(let detail): self.apply(detail)
                    case .githubActionResult(let result): self.apply(result)
                    case .error(let error): _ = self.handleError(commandID: error.commandId, message: error.message)
                    case .ack(let ack): self.settle(commandID: ack.commandId)
                    default: break
                    }
                case .sessionProjectionBootstrapCompletion, .recoverableError: break
                }
            }
        }
    }

    // MARK: - What views read

    /// The session's model, made on first ask. Making one changes nothing a view observes.
    func model(for sessionID: String) -> PickyGithubSessionModel {
        if let model = models[sessionID] { return model }
        let model = PickyGithubSessionModel(sessionID: sessionID)
        model.watching = watching
        models[sessionID] = model
        return model
    }

    /// The Pickles that follow a pull request, for the Hub card. New activity first, then open pull requests.
    var followedRows: [FollowedRow] {
        _ = listRevision
        let rows = models.values.compactMap { model -> FollowedRow? in
            guard let summary = model.primary else { return nil }
            return FollowedRow(sessionID: model.sessionID, summary: summary, hasUnreadActivity: model.hasUnreadActivity)
        }
        return rows.sorted { lhs, rhs in
            if lhs.hasUnreadActivity != rhs.hasUnreadActivity { return lhs.hasUnreadActivity }
            let lhsOpen = lhs.summary.state == .open, rhsOpen = rhs.summary.state == .open
            if lhsOpen != rhsOpen { return lhsOpen }
            return lhs.id < rhs.id
        }
    }

    // MARK: - Host connection and events

    /// The connection to the Host came up (or came back).
    func connected() {
        lastRevision = -1
        // The Host forgot this connection's list and open popovers: say them again.
        if let tracked { sendTracked(tracked) }
        for (sessionID, pullRequest) in openPopovers {
            send(.githubPullRequestDetail(sessionId: sessionID, repo: pullRequest.repo, number: pullRequest.number, open: true), label: "detail open")
        }
    }

    /// The connection to the Host went away.
    func disconnected() {
        lastRevision = -1
        // No answer will come for what was waiting.
        for (_, pending) in pendingActions {
            guard let model = models[pending.sessionID], case .working = model.action else { continue }
            model.action = .idle
        }
        pendingActions.removeAll()
        pendingHandOffs.removeAll()
        pendingAutoManage.removeAll()
        pendingRelinks.removeAll()
    }

    func apply(_ update: PickyGithubPullRequestsUpdate) {
        guard update.revision >= lastRevision else { return }
        lastRevision = update.revision
        if watching != update.watching {
            watching = update.watching
            for model in models.values where model.watching != watching { model.watching = watching }
        }
        var touched = false
        let named = Set(update.sessions.map(\.sessionId))
        if update.full {
            // A full picture replaces everything: a session it does not name follows nothing.
            for (id, model) in models where !named.contains(id) {
                touched = clear(model) || touched
            }
        }
        for entry in update.sessions {
            let model = self.model(for: entry.sessionId)
            if model.summaries != entry.pullRequests {
                model.summaries = entry.pullRequests
                touched = true
            }
            // Activity that arrives while the popover is open is seen as it comes.
            if let open = openPopovers[entry.sessionId],
               let summary = entry.pullRequests.first(where: { $0.repo == open.repo && $0.number == open.number }) {
                Self.markSeen(summary, in: model)
            }
            if model.unlinked != entry.unlinked {
                model.unlinked = entry.unlinked
                touched = true
            }
            // A reviewer who answered the new request (or whose request was taken back) is no longer "asked again" by this popover.
            let stillAsked = Self.stillAskedAgain(model.requestedAgain, in: entry.pullRequests)
            if stillAsked != model.requestedAgain { model.requestedAgain = stillAsked }
            // What the Host lists as unlinked no longer carries a refused relink.
            let unlinkedIDs = Set(entry.unlinked.map(\.id))
            if model.relinkFailures.keys.contains(where: { !unlinkedIDs.contains($0) }) {
                model.relinkFailures = model.relinkFailures.filter { unlinkedIDs.contains($0.key) }
            }
            // The detail belongs to one pull request; when it is no longer followed, so does it go.
            if let detail = model.detail, !entry.pullRequests.contains(where: { $0.repo == detail.repo && $0.number == detail.number }) {
                model.detail = nil
            }
        }
        if update.full { dropIdleModels() }
        if touched { listRevision &+= 1 }
    }

    /// The logins of `asked` that the popover still shows as "다시 요청했어요": a review is still asked of them, and the review they
    /// gave was on an older commit. Once either stops being true the Host's own state says it.
    static func stillAskedAgain(_ asked: Set<String>, in summaries: [PickyGithubPullRequestSummary]) -> Set<String> {
        asked.filter { login in
            summaries.contains { summary in
                summary.requestedReviewers.contains(login) && summary.reviewers.contains { $0.login == login && $0.reviewedBeforeHead }
            }
        }
    }

    /// A full picture is the moment to forget a Pickle that follows nothing: its model is empty, no dock row shows it, and no
    /// popover or action is waiting on it. A shown session keeps its model, so a view holding it is never left with a stale one.
    private func dropIdleModels() {
        let shown = Set(tracked ?? [])
        for (id, model) in models where model.summaries.isEmpty && model.unlinked.isEmpty && model.detail == nil
            && model.action == .idle && !shown.contains(id) && openPopovers[id] == nil {
            models.removeValue(forKey: id)
        }
    }

    private func clear(_ model: PickyGithubSessionModel) -> Bool {
        guard !model.summaries.isEmpty || !model.unlinked.isEmpty else { return false }
        model.summaries = []
        model.unlinked = []
        model.detail = nil
        return true
    }

    func apply(_ detail: PickyGithubPullRequestDetail) {
        guard let model = models[detail.sessionId],
              let primary = model.primary, primary.repo == detail.repo, primary.number == detail.number else { return }
        if model.detail != detail { model.detail = detail }
    }

    func apply(_ result: PickyGithubActionResult) {
        let pending = pendingActions.removeValue(forKey: result.commandId)
        guard let model = models[result.sessionId] else { return }
        if result.ok {
            // A merge that went through but could not delete the remote branch: the Host's reason stays in the popover.
            let note = result.message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            model.action = result.kind == .merge && !note.isEmpty ? .notice(.merge, message: note) : .idle
            if result.kind == .addReviewer, let login = pending?.login { model.requestedAgain.insert(login) }
        } else {
            model.action = .failed(result.kind, message: result.message)
        }
    }

    /// An `error` answered one of the pull request commands. Returns true when it was one of ours, so nothing else reacts to it.
    func handleError(commandID: String?, message: String) -> Bool {
        guard PickyGithubCommandID.ownsPullRequest(commandID), let commandID else { return false }
        environment.log("github pull request command refused command=\(commandID)")
        if let pending = pendingActions.removeValue(forKey: commandID), let model = models[pending.sessionID] {
            model.action = .failed(pending.kind, message: message)
        }
        if let sessionID = pendingHandOffs.removeValue(forKey: commandID), let model = models[sessionID] {
            model.handOffFailure = message
        }
        if let sessionID = pendingAutoManage.removeValue(forKey: commandID), let model = models[sessionID] {
            model.autoManageFailure = message
        }
        if let pending = pendingRelinks.removeValue(forKey: commandID) { reportRelinkFailure(pending, reason: message) }
        return true
    }

    /// The toast's undo says so in a toast; the details row's "다시 연결" says so under its own row.
    private func reportRelinkFailure(_ pending: (sessionID: String, repo: String, number: Int, reportsInToast: Bool), reason: String) {
        if pending.reportsInToast {
            relinkFailureNotices.send(RelinkFailureNotice(sessionID: pending.sessionID, number: pending.number, reason: reason))
        } else if let model = models[pending.sessionID] {
            model.relinkFailures["\(pending.repo)#\(pending.number)"] = reason
        }
    }

    /// The Host took a command: what waited for its answer is done.
    func settle(commandID: String) {
        pendingHandOffs.removeValue(forKey: commandID)
        pendingAutoManage.removeValue(forKey: commandID)
        pendingRelinks.removeValue(forKey: commandID)
    }

    // MARK: - What the app tells the Host

    /// The sessions the dock shows. The Host follows the pull request of each and keeps the answers up to date.
    func track(sessionIDs: [String]) {
        let ids = Array(Set(sessionIDs)).sorted()
        guard ids != tracked else { return }
        tracked = ids
        sendTracked(ids)
    }

    private func sendTracked(_ ids: [String]) {
        send(.githubTrackSessions(ids), label: "track sessions")
    }

    /// The popover opened: the Host reads this pull request every 30 seconds while it stays open and answers with the detail.
    func popoverOpened(sessionID: String, summary: PickyGithubPullRequestSummary) {
        let model = self.model(for: sessionID)
        switch model.action {
        case .failed, .notice: model.action = .idle
        default: break
        }
        model.handOffFailure = nil
        model.autoManageFailure = nil
        openPopovers[sessionID] = (summary.repo, summary.number)
        Self.markSeen(summary, in: model)
        send(.githubPullRequestDetail(sessionId: sessionID, repo: summary.repo, number: summary.number, open: true), label: "detail open")
    }

    private static func markSeen(_ summary: PickyGithubPullRequestSummary, in model: PickyGithubSessionModel) {
        guard let at = summary.activity?.at, model.seenActivityAt[summary.id] != at else { return }
        model.seenActivityAt[summary.id] = at
    }

    func popoverClosed(sessionID: String) {
        guard let pullRequest = openPopovers.removeValue(forKey: sessionID) else { return }
        send(.githubPullRequestDetail(sessionId: sessionID, repo: pullRequest.repo, number: pullRequest.number, open: false), label: "detail close")
    }

    /// "나중에": the popover's box collapses. The chip's dot went off when the popover opened.
    func collapseActivity(sessionID: String, summary: PickyGithubPullRequestSummary) {
        model(for: sessionID).laterActivityAt = summary.activity?.at
    }

    /// "피클에게 맡기기". With neither argument the Host uses the PR's own style (or the default one), plus the PR's note. `styleID`
    /// picks another style from the menu; `instruction` is a one-off text ("직접 써서 맡기기…") that is sent instead of any style, with
    /// no note. A Host that could not reach the Pickle says so, and the popover shows its words.
    func handOff(sessionID: String, summary: PickyGithubPullRequestSummary, styleID: String? = nil, instruction: String? = nil) {
        let model = self.model(for: sessionID)
        model.handOffFailure = nil
        let command = PickyCommandEnvelope.githubHandOff(
            sessionId: sessionID, repo: summary.repo, number: summary.number, styleId: instruction == nil ? styleID : nil, instruction: instruction
        )
        pendingHandOffs[command.id] = sessionID
        send(command, label: "hand off", onFailure: { [weak self] in
            self?.pendingHandOffs.removeValue(forKey: command.id)
            model.handOffFailure = ""
        })
    }

    /// "이 PR 자동관리", the style it hands over with, and the PR's own note. A nil `on` leaves the switch and a pause the safety net made
    /// alone: a style or note change is sent that way, so it never restarts a paused PR. Only `on: true` (the switch, or "다시 시작") ends
    /// the pause. A nil `styleID` or `note` leaves it as it was, an empty `note` clears it. The note and the style are sent whatever the
    /// switch says: the note rides on every hand-off of the PR, by hand too. A refusal is kept for the section's one-line failure.
    func setAutoManage(sessionID: String, summary: PickyGithubPullRequestSummary, on: Bool? = nil, styleID: String? = nil, note: String? = nil) {
        let model = self.model(for: sessionID)
        model.autoManageFailure = nil
        let command = PickyCommandEnvelope.githubSetAutoManage(
            sessionId: sessionID, repo: summary.repo, number: summary.number, on: on, styleId: styleID, note: note
        )
        pendingAutoManage[command.id] = sessionID
        send(command, label: "auto manage", onFailure: { [weak self] in
            self?.pendingAutoManage.removeValue(forKey: command.id)
            model.autoManageFailure = ""
        })
    }

    /// The popover's "편집" beside the chosen style: Hub > Integrations opens with that style's editor.
    func editStyle(styleID: String) {
        styles.requestEditor(.style(id: styleID))
        environment.openIntegrations()
    }

    /// "PR과의 연결 끊기". Nothing changes on GitHub, so there is no question; the undo toast is the way back.
    func unlink(sessionID: String, summary: PickyGithubPullRequestSummary) {
        popoverClosed(sessionID: sessionID)
        send(.githubUnlink(sessionId: sessionID, repo: summary.repo, number: summary.number), label: "unlink")
        unlinkNotices.send(UnlinkNotice(sessionID: sessionID, repo: summary.repo, number: summary.number))
    }

    /// "다시 연결" and the toast's undo. A refusal is kept for the details row of that pull request, or, for the toast's undo
    /// (`reportsInToast`), shown as a toast: the row it came from is gone from the screen by then.
    func relink(sessionID: String, repo: String, number: Int, reportsInToast: Bool = false) {
        let model = self.model(for: sessionID)
        model.relinkFailures.removeValue(forKey: "\(repo)#\(number)")
        let command = PickyCommandEnvelope.githubRelink(sessionId: sessionID, repo: repo, number: number)
        let pending = (sessionID: sessionID, repo: repo, number: number, reportsInToast: reportsInToast)
        pendingRelinks[command.id] = pending
        send(command, label: "relink", onFailure: { [weak self] in
            guard let self, self.pendingRelinks.removeValue(forKey: command.id) != nil else { return }
            self.reportRelinkFailure(pending, reason: "")
        })
    }

    /// "GitHub에서 열기": opens the pull request and turns the chip's dot off. The Host clears the new activity, except what
    /// auto-management has not handed to the Pickle yet; that stays and goes with its batch.
    func openOnGitHub(sessionID: String, summary: PickyGithubPullRequestSummary) {
        guard PickyGithubLinkPolicy.allows(summary.url, as: .githubPage) else {
            environment.log("github link not opened: \(PickyGithubLinkPolicy.describe(summary.url))")
            return
        }
        if summary.activity != nil {
            Self.markSeen(summary, in: model(for: sessionID))
            send(.githubDismissActivity(sessionId: sessionID, repo: summary.repo, number: summary.number), label: "dismiss activity")
        }
        environment.openURL(summary.url)
    }

    /// A thread or a failed job: opens its page and leaves the new activity alone. Only an https page the policy allows opens.
    func open(_ url: URL, as kind: PickyGithubLinkPolicy.Kind = .githubPage) {
        guard PickyGithubLinkPolicy.allows(url, as: kind) else {
            environment.log("github link not opened: \(PickyGithubLinkPolicy.describe(url))")
            return
        }
        environment.openURL(url)
    }

    func openIntegrations() {
        environment.openIntegrations()
    }

    /// The popover's merge, auto-merge, branch update, and review request. Only the Host's answer ends `.working`.
    ///
    /// A merge or auto-merge sends `headSha`, the commit the user confirmed, and no other: the summary's own commit may have moved
    /// since the box opened, and the Host hands the sent one to `gh` as `--match-head-commit`. Without one it falls back to the
    /// summary's commit (callers that never showed a commit, such as tests of other behavior).
    func run(
        sessionID: String,
        summary: PickyGithubPullRequestSummary,
        kind: PickyGithubActionKind,
        method: PickyGithubMergeMethod? = nil,
        headSha: String? = nil,
        deleteBranch: Bool? = nil,
        rebase: Bool? = nil,
        login: String? = nil
    ) {
        let model = self.model(for: sessionID)
        if case .working = model.action { return }
        let needsHead = kind == .merge || kind == .enableAutoMerge
        let command = PickyCommandEnvelope.githubAction(
            sessionId: sessionID, repo: summary.repo, number: summary.number, kind: kind,
            method: method, headSha: needsHead ? (headSha ?? summary.headSha) : nil, deleteBranch: deleteBranch, rebase: rebase, login: login
        )
        model.action = .working(kind, login: login)
        pendingActions[command.id] = (sessionID, kind, login)
        send(command, label: "action", onFailure: { [weak self] in
            self?.pendingActions.removeValue(forKey: command.id)
            model.action = .failed(kind, message: nil)
        })
    }

    // MARK: - Sending

    private func send(_ command: PickyCommandEnvelope, label: String, onFailure: (() -> Void)? = nil) {
        let previous = sendTail
        let work = Task { @MainActor [send = environment.send] in
            await previous.value
            try await send(command)
        }
        sendTail = Task { _ = try? await work.value }
        Task { @MainActor [weak self] in
            do {
                try await work.value
            } catch {
                guard let self else { return }
                self.environment.log("github pull request \(label) not sent: \(error)")
                onFailure?()
            }
        }
    }

    /// Waits until every command handed to the connection so far was sent.
    func settleForTesting() async { await sendTail.value }
}

// MARK: - Environment

private struct PickyGithubPullRequestStoreKey: EnvironmentKey {
    static let defaultValue: PickyGithubPullRequestStore? = nil
}

extension EnvironmentValues {
    /// The Host's followed pull requests, for the PR chip and the dock rows. nil in tests and previews.
    var pickyGithubPullRequestStore: PickyGithubPullRequestStore? {
        get { self[PickyGithubPullRequestStoreKey.self] }
        set { self[PickyGithubPullRequestStoreKey.self] = newValue }
    }
}
