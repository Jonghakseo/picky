import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyRunningTaskFooterTests {
    @Test func onlyUnfinishedOrUnresolvedWorkKeepsTheFooterVisible() throws {
        let fixture = Fixture()
        let hosts = [false, true].map { compact in
            makeHost(PickyRunningTaskFooterView(store: fixture.store,
                maxListHeight: 120, compact: compact, bottomSpacing: DS.Spacing.space2).frame(width: 422))
        }
        // The footer reports work that has not finished, plus results and states the
        // daemon still cannot confirm. Finished-and-delivered work leaves no band.
        let visible = ["running", "queued", "stopping", "processing", "pending", "unknown",
                       "failed", "reconciling", "omitted"]
        for state in visible + ["handled", "settled-failure", "empty", "omitted-quiet"] {
            var task = PickyAsyncTaskShelfFixtures.task("bash")
            switch state {
            case "queued": task.execution = .queued
            case "stopping": task.execution = .cancelling
            case "processing", "pending", "handled": task.execution = .succeeded
            case "failed", "settled-failure": task.execution = .failed
            default: task.execution = .running
            }
            task.presence = ["processing", "pending", "handled", "failed", "settled-failure"].contains(state)
                ? .settled : state == "unknown" ? .unknown : .active
            fixture.session.asyncTasks = ["empty", "omitted", "omitted-quiet"].contains(state) ? [] : [task]
            // A failure stays visible on its own unresolved delivery, not because
            // the daemon happens to report attention somewhere else.
            fixture.session.completionTickets = ["processing", "pending", "handled", "failed"].contains(state)
                ? [PickyAsyncTaskShelfFixtures.ticket(task, state: state == "processing" ? .processing
                    : state == "handled" ? .handled : state == "failed" ? .failed : .pending)] : []
            fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(
                active: ["running", "queued", "stopping", "reconciling", "omitted"].contains(state) ? 1 : 0,
                pending: ["processing", "pending"].contains(state) ? 1 : 0,
                unknown: state == "unknown" ? 1 : 0, attention: state == "failed" ? 1 : 0,
                tracking: state == "reconciling" ? .reconciling : .ready)
            try fixture.publish(omitted: state.hasPrefix("omitted") ? ["asyncTasks", "completionTickets"] : [])
            for host in hosts {
                host.layoutSubtreeIfNeeded()
                #expect(visible.contains(state) ? host.fittingSize.height >= 28 : host.fittingSize.height == 0,
                    "\(state) must not hide live work or leave an empty footer band")
            }
        }
    }

    /// An open footer whose work all finished disappears. The next background work
    /// must bring it back collapsed, not open where the user left it.
    @Test func footerReturnsCollapsedAfterItsWorkFinished() throws {
        let fixture = Fixture()
        let task = PickyAsyncTaskShelfFixtures.task("bash")
        func publish(running: Bool) throws {
            fixture.session.asyncTasks = running ? [task] : []
            fixture.session.completionTickets = []
            fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(active: running ? 1 : 0)
            try fixture.publish()
        }
        try publish(running: true)
        let host = makeExpandedHost(fixture)
        #expect(host.fittingSize.height >= 56, "Starts open with its row mounted")

        try publish(running: false)
        host.layoutSubtreeIfNeeded()
        #expect(host.fittingSize.height == 0)

        try publish(running: true)
        host.layoutSubtreeIfNeeded()
        #expect(host.fittingSize.height >= 28)
        #expect(host.fittingSize.height < 56, "New work shows only the collapsed header")
    }

    @Test func runningBatchKeepsFinishedMembersWithTheirOwnStates() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            try fixture.installGroup(["verifier", "reviewer", "challenger"])
            fixture.finish(child: 2, execution: .succeeded)
            fixture.finish(child: 3, execution: .succeeded)
            try fixture.publish()
            let host = makeExpandedHost(fixture)
            let model = try footerModel(fixture)
            let group = try #require(model.groups.first)
            // The reported bug: members that finished first disappeared from a running batch.
            #expect(model.groups.count == 1)
            #expect(group.children.map(\.title) == ["verifier", "reviewer", "challenger"])
            #expect(group.countsText == "Running 1 · Completed 2")
            expectRowsMounted(host, model)
            // The header is translated chrome, never a raw catalog key.
            #expect(L10n.t("hud.backgroundWork.title") == "Background work")
            #expect(!allText(model).contains("hud."), "Footer text: \(allText(model))")
            #expect(!allText(model).contains("Private delegation instructions"))
            #expect(!allText(model).contains("subagent batch"))
        }
    }

    @Test func mixedWorkKeepsEachGroupSeparateWithoutASharedTotal() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            try fixture.installGroup(["verifier", "reviewer"])
            fixture.finish(child: 2, execution: .succeeded)
            var command = PickyAsyncTaskShelfFixtures.task("logs", title: "Collect logs")
            command.createdAt = Date(timeIntervalSinceNow: -30)
            fixture.session.asyncTasks?.append(command)
            fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(active: 2)
            try fixture.publish()
            let host = makeExpandedHost(fixture)
            let model = try footerModel(fixture)
            let batch = try #require(model.groups.first { $0.title == "Subagents" })
            #expect(batch.countsText == "Running 1 · Completed 1")
            let standalone = try #require(model.groups.first { $0.title == "Collect logs" },
                "The standalone command keeps its own row: \(model.groups.map(\.title))")
            #expect(!standalone.isGroup)
            // Agents and commands are never summed into one background-work total.
            #expect(model.groups.count == 2)
            #expect(!model.groups.contains { $0.countsText.contains("Running 2") })
            expectRowsMounted(host, model)
        }
    }

    /// The daemon never resends a whole session for ordinary progress: it sends
    /// `asyncTaskDetailSet` and `metaPatch` transactions. This drives the mounted
    /// footer through that routing instead of a sequence of snapshots.
    @Test func liveV2TransactionsMoveTheSameFooterFromRunningThroughResultHandling() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture(routesProtocolEvents: true)
            try fixture.installGroup(["verifier", "reviewer"])
            let host = makeExpandedHost(fixture)
            let started = try footerModel(fixture)
            #expect(started.groups.first?.children.map(\.title) == ["verifier", "reviewer"])

            fixture.finish(child: 2, execution: .succeeded)
            try fixture.routeDetail()
            host.layoutSubtreeIfNeeded()
            let partial = try footerModel(fixture)
            #expect(partial.groups.first?.countsText == "Running 1 · Completed 1")

            // Every execution finished, but the result has not reached the agent yet.
            fixture.finish(child: 1, execution: .succeeded)
            fixture.finish(child: 0, execution: .succeeded)
            fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(
                try #require(fixture.session.asyncTasks?.first), state: .processing)]
            try fixture.routeDetail()
            try fixture.routeSummary(PickyAsyncTaskShelfFixtures.summary(active: 0, pending: 1))
            host.layoutSubtreeIfNeeded()
            let processing = try footerModel(fixture)
            let group = try #require(processing.groups.first)
            #expect(group.result == .processing)
            let result = try #require(group.result)
            #expect(L10n.t(result.labelKey) == "Processing result")
            #expect(processing.status.text == "Processing result")
            #expect(group.countsText == "Completed 2")
            #expect(group.children.map(\.title) == ["verifier", "reviewer"])
            #expect(host.fittingSize.height >= 28, "Result handling keeps the footer open")

            fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(
                try #require(fixture.session.asyncTasks?.first), state: .handled)]
            try fixture.routeDetail()
            try fixture.routeSummary(PickyAsyncTaskShelfFixtures.summary(active: 0))
            host.layoutSubtreeIfNeeded()
            #expect(PickyBackgroundWorkFooterPresentation.model(for: fixture.store) == nil)
            #expect(host.fittingSize.height == 0, "Handled work leaves no footer and no padding")
        }
    }

    @Test func aSettledFailureStaysHiddenWhileUnrelatedWorkNeedsAttention() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            // An older batch failed and its result was already handled.
            var old = PickyAsyncTaskShelfFixtures.task("old", kind: "subagent_group",
                title: "subagent batch", execution: .failed, presence: .settled)
            old.invocationId = "older-invocation"
            var oldChild = PickyAsyncTaskShelfFixtures.task("old-child", root: "old", kind: "subagent",
                execution: .failed, presence: .settled)
            oldChild.details = ["runId": .number(1)]
            // Unrelated current work the daemon reports as needing attention.
            let current = PickyAsyncTaskShelfFixtures.task("logs", title: "Collect daemon logs")
            fixture.session.asyncTasks = [old, oldChild, current]
            fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(old, state: .handled)]
            fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(active: 1, attention: 1)
            try fixture.publish()
            let host = makeExpandedHost(fixture)
            let model = try footerModel(fixture)
            #expect(model.groups.map(\.title) == ["Collect daemon logs"])
            let text = allText(model)
            #expect(!text.localizedCaseInsensitiveContains("Failed"), "A handled older failure must not reappear: \(text)")
            #expect(!text.contains("Subagents"), "A handled older failure must not reappear: \(text)")
            // The daemon's own unresolved attention still has to reach the user.
            #expect(model.note == .attention)
            let note = try #require(model.note)
            #expect(L10n.t(note.key).localizedCaseInsensitiveContains("needs attention"))
            expectRowsMounted(host, model)
        }
    }

    @Test func anInvocationFailureStaysVisibleWhenEveryAgentCompleted() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            try fixture.installGroup(["verifier", "reviewer"])
            fixture.finish(child: 1, execution: .succeeded)
            fixture.finish(child: 2, execution: .succeeded)
            // The batch itself failed after its agents finished, and the result
            // has not been confirmed.
            fixture.finish(child: 0, execution: .failed)
            fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(
                try #require(fixture.session.asyncTasks?.first), state: .unknown)]
            fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(active: 0, attention: 1)
            try fixture.publish()
            let host = makeExpandedHost(fixture)
            let model = try footerModel(fixture)
            let group = try #require(model.groups.first)
            #expect(group.countsText == "Completed 2")
            // The batch root is reported as a state beside the counts, never as one more agent.
            #expect(group.rootIssue == .failed, "The invocation failure must not hide behind finished agents")
            #expect(L10n.t(PickyBackgroundWorkState.failed.labelKey) == "Failed")
            #expect(!group.countsText.contains("Failed"))
            #expect(group.children.count == 2)
            #expect(group.result == .unverified)
            let result = try #require(group.result)
            #expect(L10n.t(result.labelKey) == "Result delivery needs verification")
            expectRowsMounted(host, model)
        }
    }

    @Test func settledRowsReportProviderDurationAndStayFixedAcrossUnrelatedUpdates() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            try fixture.installGroup(["verifier", "reviewer"])
            // Only the first agent's executor reported timing; the other stays blank.
            fixture.finish(child: 1, execution: .succeeded, elapsedMs: 90_000)
            fixture.finish(child: 2, execution: .succeeded)
            fixture.finish(child: 0, execution: .succeeded)
            fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(
                try #require(fixture.session.asyncTasks?.first), state: .processing)]
            fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(active: 0, pending: 1)
            try fixture.publish()
            let host = makeExpandedHost(fixture)
            #expect(durations(try footerModel(fixture)) == ["1:30"])

            // An unrelated lifecycle update bumps updatedAt; a finished duration must not move.
            for index in fixture.session.asyncTasks?.indices ?? (0..<0) {
                fixture.session.asyncTasks?[index].updatedAt = Date(timeIntervalSinceNow: 600)
                fixture.session.asyncTasks?[index].providerRevision += 1
            }
            try fixture.publish()
            host.layoutSubtreeIfNeeded()
            #expect(durations(try footerModel(fixture)) == ["1:30"])

            // Corrupt provider metadata is discarded, not rendered or converted.
            fixture.session.asyncTasks?[1].details?["elapsedMs"] = .number(1e25)
            try fixture.publish()
            host.layoutSubtreeIfNeeded()
            #expect(durations(try footerModel(fixture)).isEmpty)
            #expect(host.fittingSize.height >= 28, "The work itself stays visible")
        }
    }

    @Test func liveElapsedTimeAppearsOnlyAfterTheProviderReportsAStart() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            try fixture.installGroup(["verifier"])
            // `createdAt` includes reservation and queue wait, so it is not a start.
            #expect(rowTimings(try footerModel(fixture)) == [PickyBackgroundWorkTiming.none])

            let formatter = ISO8601DateFormatter()
            let startedAt = Date(timeIntervalSince1970: 1_775_000_000)
            fixture.session.asyncTasks?[1].details?["startedAt"] =
                .string(formatter.string(from: startedAt))
            try fixture.publish()
            let timings = rowTimings(try footerModel(fixture))
            #expect(timings.count == 1)
            guard case .elapsed(let since)? = timings.first else {
                Issue.record("A reported start must produce a live elapsed time: \(timings)")
                return
            }
            #expect(since == startedAt)
        }
    }

    @Test func missingRunMetadataKeepsTheAgentVisibleWithoutItsInstructions() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            try fixture.installGroup(["worker", "reviewer"])
            try fixture.publish(omitted: ["subagentRuns"])
            let host = makeExpandedHost(fixture)
            let pending = try footerModel(fixture)
            #expect(host.fittingSize.height >= 28, "Late metadata must not hide running agents")
            #expect(!allText(pending).contains("Private delegation instructions"), "Footer text: \(allText(pending))")
            #expect(pending.groups.first?.children.map(\.title) == ["Agent", "Agent"],
                "Unnamed agents stay visible")

            try fixture.publish()
            host.layoutSubtreeIfNeeded()
            #expect(try footerModel(fixture).groups.first?.children.map(\.title) == ["worker", "reviewer"])
        }
    }

    /// Re-entry omits the task detail while the daemon still reports counts. The
    /// counts cannot distinguish a failure from an unverified execution, so the
    /// footer must ask for verification instead of declaring work failed.
    @Test func canonicalCountsWithoutDetailReportVerificationInsteadOfFailure() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture()
            fixture.session.asyncTasks = []
            fixture.session.completionTickets = []
            fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(active: 0, unknown: 1, attention: 1)
            try fixture.publish(omitted: ["asyncTasks", "completionTickets"])
            let model = try footerModel(fixture)
            #expect(model.status.state == .unknown, "Counts alone are not a confirmed failure")

            let host = makeExpandedHost(fixture)
            #expect(host.fittingSize.height >= 28, "Canonical attention stays visible without detail")
            #expect(model.status.text == "Status needs verification")
            #expect(!allText(model).localizedCaseInsensitiveContains("failed"), "Footer text: \(allText(model))")
        }
    }

    @Test func unverifiedDeliveryIsNotReportedAsAConfirmedFailure() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            for (ticket, expected, rejected) in [(PickyCompletionState.unknown, "verification", "failed"),
                                                 (.failed, "failed", "verification")] {
                let fixture = Fixture()
                try fixture.installGroup(["verifier"])
                fixture.finish(child: 1, execution: .succeeded)
                fixture.finish(child: 0, execution: .succeeded)
                fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(
                    try #require(fixture.session.asyncTasks?.first), state: ticket)]
                fixture.session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary(active: 0, attention: 1)
                try fixture.publish()
                let text = allText(try footerModel(fixture)).lowercased()
                #expect(text.contains(expected), "\(ticket) delivery: \(text)")
                #expect(!text.contains(rejected), "\(ticket) delivery: \(text)")
            }
        }
    }

    /// A cancelled response can leave model-bound results that only a follow-up
    /// consumes. The wait is named "resume" only while the canonical status says
    /// the session is waiting; everything else keeps the ordinary pending label.
    @Test func cancelledResponseWithPendingResultsAwaitsResumeOnlyWhileTheSessionWaits() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            @MainActor func status(_ session: PickySessionStatus, outcome: PickyAgentCycle.Outcome? = .cancelled,
                        pending: Int = 1, active: Int = 0, attention: Int = 0, question: Bool = false,
                        ticket: PickyCompletionState = .pending, detailOmitted: Bool = false) throws -> String {
                var summary = PickyAsyncTaskShelfFixtures.summary(active: active, pending: pending, attention: attention)
                summary.episode = outcome.map { .init(id: "episode", settled: false, finalizedCycleId: "cycle", outcome: $0) }
                let task = PickyAsyncTaskShelfFixtures.task("bash",
                    execution: active > 0 ? .running : .succeeded,
                    presence: active > 0 ? .active : .settled)
                let detail: PickyProjectionSectionState<PickyAsyncTaskDetail> = detailOmitted ? .unavailable
                    : .loaded(PickyAsyncTaskDetail(tasks: [task],
                        tickets: [PickyAsyncTaskShelfFixtures.ticket(task, state: ticket)]))
                return try #require(PickyBackgroundWorkFooterPresentation.model(
                    summary: summary, detail: detail, runs: { [] }, runtimeInstanceId: "runtime",
                    sessionStatus: session, extensionQuestionPending: question)).status.text
            }
            for omitted in [false, true] {
                #expect(try status(.waiting_for_input, detailOmitted: omitted) == "Awaiting resume")
                // A follow-up already responding, a question, a finished episode and
                // live work are not resume waits, even with the old cancelled episode.
                #expect(try status(.running, detailOmitted: omitted) == "Result awaiting handling")
                #expect(try status(.waiting_for_input, question: true, detailOmitted: omitted) == "Result awaiting handling")
                #expect(try status(.waiting_for_input, outcome: .completed, detailOmitted: omitted) == "Result awaiting handling")
                #expect(try status(.waiting_for_input, outcome: nil, detailOmitted: omitted) == "Result awaiting handling")
            }
            #expect(try status(.waiting_for_input, active: 1) == "Running")
            // Failures keep priority over the quiet resume label.
            let failed = try status(.waiting_for_input, attention: 1, ticket: .failed)
            #expect(failed.contains("Result delivery failed"), "\(failed)")
            #expect(!failed.contains("Awaiting resume"), "\(failed)")
        }
    }

    @Test func expandedResultRowNamesTheResumeWait() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = Fixture(routesProtocolEvents: true)
            let task = PickyAsyncTaskShelfFixtures.task("bash", execution: .succeeded, presence: .settled)
            fixture.session.asyncTasks = [task]
            fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(task, state: .pending)]
            var summary = PickyAsyncTaskShelfFixtures.summary(active: 0, pending: 1)
            summary.episode = .init(id: "episode", settled: false, finalizedCycleId: "cycle", outcome: .cancelled)
            fixture.session.asyncWorkSummary = summary
            try fixture.publish()
            let host = makeExpandedHost(fixture)

            // Real v2 metadata transactions update the same mounted footer.
            try fixture.routeStatus(.waiting_for_input)
            let waiting = allText(try footerModel(fixture))
            #expect(waiting.localizedCaseInsensitiveContains("resume"), "Footer text: \(waiting)")
            #expect(!waiting.localizedCaseInsensitiveContains("handling"), "Footer text: \(waiting)")

            try fixture.routeStatus(.running)
            let responding = allText(try footerModel(fixture))
            #expect(responding.localizedCaseInsensitiveContains("handling"), "Footer text: \(responding)")
            #expect(!responding.localizedCaseInsensitiveContains("resume"), "Footer text: \(responding)")

            fixture.session.completionTickets = [PickyAsyncTaskShelfFixtures.ticket(task, state: .handled)]
            try fixture.routeDetail()
            try fixture.routeSummary(PickyAsyncTaskShelfFixtures.summary(active: 0))
            try fixture.routeStatus(.completed)
            host.layoutSubtreeIfNeeded()
            #expect(host.fittingSize.height == 0, "Handled results leave no resume prompt")
        }
    }

    private static let expandedListHeight: CGFloat = 180

    private func makeExpandedHost(_ fixture: Fixture) -> NSHostingView<some View> {
        let host = makeHost(PickyRunningTaskFooterView(store: fixture.store,
            maxListHeight: Self.expandedListHeight, initiallyExpanded: true).frame(width: 422))
        host.setFrameSize(host.fittingSize)
        host.layoutSubtreeIfNeeded()
        return host
    }

    /// Offscreen hosts resolve `Text("key")` through the environment locale, so
    /// they must carry the same localization root the app installs. Without it a
    /// test renders whichever language the developer's Mac happens to use.
    private func makeHost<Content: View>(_ view: Content) -> NSHostingView<LocalizedFooterTestRoot<Content>> {
        let host = NSHostingView(rootView: LocalizedFooterTestRoot(content: view))
        host.appearance = NSAppearance(named: .aqua)
        return host
    }

    /// Production localization root plus an opaque backdrop, so the host renders
    /// the same in either system appearance.
    struct LocalizedFooterTestRoot<Content: View>: View {
        let content: Content

        var body: some View {
            LocalizedHostingRoot { content.background(DS.Colors.surface1) }
        }
    }

    /// The model the mounted footer renders, built through the production path.
    private func footerModel(_ fixture: Fixture) throws -> PickyBackgroundWorkFooterModel {
        try #require(PickyBackgroundWorkFooterPresentation.model(for: fixture.store),
            "The footer must be visible for this state")
    }

    /// Every row is at least 28pt, so the mounted list can never be shorter than
    /// its rows (up to the list's own scroll cap) plus the header.
    private func expectRowsMounted(_ host: NSView, _ model: PickyBackgroundWorkFooterModel) {
        let rows = model.groups.reduce(0) { total, group in
            total + (group.isGroup ? 1 + group.children.count : 1) + (group.result == nil ? 0 : 1)
        } + (model.note == nil ? 0 : 1)
        host.layoutSubtreeIfNeeded()
        let minimum = 28 + min(CGFloat(rows) * 28, Self.expandedListHeight)
        #expect(host.fittingSize.height >= minimum, "\(rows) rows must all be mounted")
    }

    /// Every string the footer shows for this model, in English: header status,
    /// group lines, row titles and state labels, result and note rows.
    private func allText(_ model: PickyBackgroundWorkFooterModel) -> String {
        var lines = [model.status.text]
        for group in model.groups {
            lines.append(group.title)
            lines.append(group.countsText)
            if let issue = group.rootIssue { lines.append(L10n.t(issue.labelKey)) }
            if !group.isGroup { lines.append(L10n.t(group.state.labelKey)) }
            for child in group.children {
                lines.append(child.title)
                lines.append(L10n.t(child.state.labelKey))
            }
            if let result = group.result { lines.append(L10n.t(result.labelKey)) }
        }
        if let note = model.note { lines.append(L10n.t(note.key)) }
        return lines.joined(separator: "\n")
    }

    private func rowTimings(_ model: PickyBackgroundWorkFooterModel) -> [PickyBackgroundWorkTiming] {
        model.groups.flatMap { group in
            group.isGroup ? group.children.map(\.timing) : [group.timing]
        }
    }

    /// Finished durations the footer prints, such as "1:30".
    private func durations(_ model: PickyBackgroundWorkFooterModel) -> [String] {
        rowTimings(model).compactMap { timing in
            guard case .fixed(let interval) = timing else { return nil }
            return PickyBackgroundWorkFooterPresentation.durationText(interval)
        }
    }

    @MainActor private final class Fixture {
        let storage = PickyRegistrySessionProjectionStorage()
        var store: PickySessionStore { storage.registry.sessionStore(sessionID: "session") }
        var session = PickyAgentSession(id: "session", title: "Running footer", status: .running,
            cwd: "/tmp/project", createdAt: Date(timeIntervalSince1970: 1), updatedAt: Date(timeIntervalSince1970: 2),
            logs: [], tools: [], artifacts: [], changedFiles: [])
        private var revision = 0
        private let events = PickyProjectionEventFixtures(epoch: "running-footer-tests")
        /// Present only for tests that drive the footer through the production
        /// protocol-event path, where the revision cursor lives in the view model.
        private let viewModel: PickySessionListViewModel?

        init(routesProtocolEvents: Bool = false) {
            viewModel = routesProtocolEvents ? PickySessionListViewModel(
                client: FakePickyAgentClient(),
                notificationCenter: PickyNoopNotificationCenter(),
                notificationPreferencesProvider: PickyStubNotificationPreferences(),
                sessionProjectionStorage: storage) : nil
        }

        /// One `asyncTaskDetailSet` transaction, the progress-only frame the
        /// daemon sends while a batch runs.
        func routeDetail() throws {
            try route([PickyProjectionEventFixtures.asyncTaskDetailSetMutation(PickyAsyncTaskDetail(
                tasks: session.asyncTasks ?? [], tickets: session.completionTickets ?? []))])
        }

        /// One ordinary `metaPatch` transaction carrying the canonical counts.
        func routeSummary(_ summary: PickyAsyncWorkSummary) throws {
            session.asyncWorkSummary = summary
            try route([PickyProjectionEventFixtures.asyncWorkSummaryPatchMutation(summary)])
        }

        func routeStatus(_ status: PickySessionStatus) throws {
            session.status = status
            try route([PickyProjectionEventFixtures.metaPatchMutation("\"status\":\"\(status.rawValue)\"")])
        }

        private func route(_ mutations: [String]) throws {
            let viewModel = try #require(self.viewModel, "This fixture does not route protocol events")
            viewModel.apply(.protocolEvent(events.transactionEnvelope(
                sessionID: session.id, mutations: mutations)))
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        }

        func installGroup(_ agents: [String]) throws {
            // The provider reports the batch root with the same `subagent` kind as its
            // agents; the legacy group aliases survive only in historical sessions.
            var root = PickyAsyncTaskShelfFixtures.task("group", kind: "subagent", title: "subagent batch")
            root.invocationId = "invocation"
            root.createdAt = Date(timeIntervalSinceNow: -60)
            session.asyncTasks = [root] + agents.enumerated().map { index, _ in
                var child = PickyAsyncTaskShelfFixtures.task("child-\(index)", root: "group", kind: "subagent")
                child.createdAt = root.createdAt
                child.details = ["runId": .number(Double(index + 1))]
                return child
            }
            // Same runId in an older invocation must not supply the current agent type.
            let records = [["runId": 1, "agent": "unrelated", "task": "Private delegation instructions",
                            "status": "running", "invocationId": "older-invocation"]] +
                agents.enumerated().map { index, agent in
                    ["runId": index + 1, "agent": agent, "task": "Private delegation instructions",
                     "status": "running", "invocationId": "invocation"] as [String: Any]
                }
            session.subagentRuns = try JSONDecoder.pickyAgentProtocolDecoder().decode([PickySubagentRun].self,
                from: JSONSerialization.data(withJSONObject: records))
            session.completionTickets = []
            session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary()
            try publish()
        }

        /// Index 0 is the batch root; its agents start at 1.
        func finish(child index: Int, execution: PickyExecutionState, elapsedMs: Double? = nil) {
            session.asyncTasks?[index].execution = execution
            session.asyncTasks?[index].presence = .settled
            if let elapsedMs {
                session.asyncTasks?[index].details?["elapsedMs"] = .number(elapsedMs)
            }
        }

        func publish(omitted: [String] = []) throws {
            revision = events.nextSnapshotRevision(sessionID: session.id)
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            var projection = try #require(JSONSerialization.jsonObject(with: encoder.encode(session)) as? [String: Any])
            for field in omitted { projection.removeValue(forKey: field) }
            let data = try JSONSerialization.data(withJSONObject: ["sessionId": session.id, "epoch": "running-footer-tests",
                "revision": revision, "complete": omitted.isEmpty, "omittedFields": omitted, "projection": projection])
            let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
            if let viewModel {
                // The cursor that validates later transactions lives behind this entry point.
                viewModel.apply(.protocolEvent(PickyEventEnvelope(id: "snapshot-\(revision)",
                    protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
                    event: .sessionProjectionSnapshot(snapshot))))
                #expect(storage.registry.existingSessionStore(sessionID: session.id) != nil)
            } else {
                #expect(storage.applyProjectionSnapshot(snapshot, archived: false) != nil)
            }
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        }
    }
}
