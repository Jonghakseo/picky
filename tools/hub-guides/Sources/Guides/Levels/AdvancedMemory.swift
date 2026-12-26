// memory-cleanup: the Hub Memory page with automatic cleanup on and suggestions waiting, then the review of those
// suggestions. The page section, the cleanup card, and the review dialog are production views; the memories and the
// cleanup state are what the primary daemon would answer.
import AppKit
import SwiftUI
@testable import Picky

/// Answers the Memory page's list and cleanup-state commands with fixed values and drops everything else.
final class AdvMemoryClient: PickyAgentClient, @unchecked Sendable {
    private let lock = NSLock()
    private var subscribers: [AsyncStream<PickyClientEvent>.Continuation] = []
    private let snapshot: PickyMemorySnapshot
    private let state: PickyMemoryDreamingState

    init(snapshot: PickyMemorySnapshot, state: PickyMemoryDreamingState) {
        self.snapshot = snapshot
        self.state = state
    }

    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuation in lock.withLock { subscribers.append(continuation) } }
    }

    func connect() async {}

    func submit(_: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "adv-memory", message: "guide")
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        let event: PickyEvent
        switch command.type {
        case .listMemories:
            event = .memoryList(PickyMemoryListEvent(commandId: command.id, ok: true, errorMessage: nil, snapshot: snapshot))
        case .getMemoryDreaming:
            event = .memoryDreamingState(PickyMemoryDreamingStateEvent(commandId: command.id, ok: true, errorMessage: nil, state: state))
        default:
            return
        }
        let envelope = PickyEventEnvelope(id: "adv-memory-\(command.id)", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: event)
        for continuation in lock.withLock({ subscribers }) { continuation.yield(.protocolEvent(envelope)) }
    }

    func disconnect() {}
}

@MainActor
extension AdvancedGuides {
    static var memoryCleanupGuide: GuideDefinition {
        GuideDefinition(id: "memory-cleanup", steps: [
            .init(clip: memoryPageClip),
            .init(clip: memoryReviewClip),
        ])
    }

    // MARK: Memories

    static let memoryProject = PickyMemoryProject(projectId: "shop", displayName: "shop")

    static func memory(_ id: String, _ scope: PickyMemoryScope, _ topic: String, _ title: String, _ content: String, _ tier: PickyMemoryTier) -> PickyMemoryEntry {
        PickyMemoryEntry(memoryId: id, scope: scope, projectId: scope == .project ? memoryProject.projectId : nil, topic: topic,
                         title: title, content: content, tier: tier)
    }

    static var cookieOld: PickyMemoryEntry {
        memory("m-cookie-old", .project, "auth", tr("세션 쿠키 이름 바뀜", "Session cookie was renamed"),
               tr("세션 쿠키 이름이 sid에서 바뀌었다.", "The session cookie is no longer called sid."), .note)
    }
    static var cookieNew: PickyMemoryEntry {
        memory("m-cookie-new", .project, "auth", tr("로그인 쿠키 이름", "Login cookie name"),
               tr("로그인 쿠키 이름은 shop_sid. 테스트 픽스처도 같은 이름을 쓴다.", "The login cookie is shop_sid. Test fixtures use the same name."), .note)
    }
    static var stagingOld: PickyMemoryEntry {
        memory("m-staging", .project, "infra", tr("스테이징 서버 주소", "Staging server address"),
               tr("스테이징은 staging-old.example.com에 배포한다.", "Staging deploys go to staging-old.example.com."), .log)
    }
    static var launchDate: PickyMemoryEntry {
        memory("m-launch", .user, "release", tr("11월 출시일", "November launch date"),
               tr("11월 출시는 다음 주 목요일로 정했다.", "The November launch is set for next Thursday."), .log)
    }

    static var memorySnapshot: PickyMemorySnapshot {
        PickyMemorySnapshot(baseDir: "/Users/you/.pi/memory", entries: [
            memory("m-friday", .user, "release", tr("금요일 오후에는 배포하지 않기", "No deploys on Friday afternoons"),
                   tr("금요일 오후에는 배포하지 않는다. 급한 수정도 월요일 오전으로 미룬다.", "Never deploy on Friday afternoons. Even urgent fixes wait for Monday morning."), .profile),
            memory("m-pr", .user, "writing", tr("PR 설명 쓰는 방식", "How to write PR descriptions"),
                   tr("PR 설명은 바꾼 이유, 확인한 방법, 남은 위험 순서로 쓴다.", "PR descriptions cover why, how it was checked, and what risk is left, in that order."), .profile),
            launchDate,
            memory("m-sandbox", .project, "payments", tr("결제 테스트는 sandbox 키로", "Payment tests use sandbox keys"),
                   tr("결제 테스트는 sandbox 키로만 돌린다. 운영 키는 쓰지 않는다.", "Run payment tests with sandbox keys only, never the live keys."), .profile),
            cookieNew,
            cookieOld,
            stagingOld,
        ], projects: [memoryProject], readErrors: [])
    }

    static func draft(_ entry: PickyMemoryEntry, title: String? = nil, content: String) -> PickyMemoryDraft {
        PickyMemoryDraft(scope: entry.scope, projectId: entry.projectId, topic: entry.topic, title: title ?? entry.title, content: content, tier: entry.tier)
    }

    /// The review dialog prints this date, so it is fixed: both languages and every render show the same one.
    static var proposalDate: Date {
        Calendar.current.date(from: DateComponents(year: 2026, month: 11, day: 10, hour: 21, minute: 12)) ?? StageClock.now
    }

    static var memoryProposal: PickyMemoryDreamProposal {
        let created = ISO8601DateFormatter().string(from: proposalDate)
        return PickyMemoryDreamProposal(id: "proposal-1", createdAt: created, sessionsReviewed: 4, memoriesReviewed: 7, changes: [
            PickyMemoryDreamChange(
                id: "c-cookie", kind: "merge", principle: "duplicate", title: tr("쿠키 이름 메모리 두 개를 하나로", "Merge the two cookie name memories"),
                reason: tr("같은 쿠키를 말하는 메모리가 둘이고, 옛 메모리에는 새 이름이 없어요.", "Both memories are about the same cookie, and the older one lacks the new name."),
                evidence: tr("로그인 테스트 수정 피클", "the Fix login tests Pickle"),
                removes: [cookieNew, cookieOld],
                adds: [draft(cookieNew, content: tr("로그인 쿠키 이름은 shop_sid(예전 이름 sid). 테스트 픽스처도 같은 이름을 쓴다.",
                                                    "The login cookie is shop_sid (formerly sid). Test fixtures use the same name."))],
                stale: false),
            PickyMemoryDreamChange(
                id: "c-launch", kind: "update", principle: "stale", title: tr("11월 출시일을 날짜로", "Pin the November launch to a date"),
                reason: tr("‘다음 주 목요일’은 시간이 지나면 틀려져요.", "“Next Thursday” goes wrong as time passes."),
                evidence: tr("출시 준비 회의", "Launch prep sync"),
                removes: [launchDate],
                adds: [draft(launchDate, content: tr("11월 출시는 11월 19일(목)로 정했다.", "The November launch is set for Thursday, November 19."))],
                stale: false),
            PickyMemoryDreamChange(
                id: "c-staging", kind: "delete", principle: "stale", title: tr("옛 스테이징 주소 지우기", "Delete the old staging address"),
                reason: tr("지난주 대화에서 스테이징을 새 서버로 옮겼다고 했어요.", "Last week's conversation said staging moved to a new server."),
                evidence: tr("배포 파이프라인 정리 피클", "the Clean up the deploy pipeline Pickle"),
                removes: [stagingOld], adds: [], stale: false),
        ])
    }

    static var memoryState: PickyMemoryDreamingState {
        var state = PickyMemoryDreamingState(
            available: true, enabled: true, running: nil, lastRun: nil, proposal: memoryProposal,
            undo: PickyMemoryDreamUndo(backupId: "backup-1", appliedAt: ISO8601DateFormatter().string(from: StageClock.ago(26 * 3600)),
                                       changeCount: 2, source: "auto"),
            lastUndo: nil)
        func iso(_ hoursAfterProposal: Double) -> String { ISO8601DateFormatter().string(from: proposalDate.addingTimeInterval(hoursAfterProposal * 3600)) }
        state.runs = [PickyMemoryDreamRun(
            finishedAt: iso(0), outcome: "proposed", sessionsReviewed: 4, memoriesReviewed: 7, autoAppliedCount: 0, proposedCount: 3,
            errorMessage: nil, trigger: "quiet", dropped: PickyMemoryDreamDropped(compactions: 0, archives: 0))]
        state.schedule = PickyMemoryDreamSchedule(waitingFor: "review", notBefore: nil, runBy: iso(24))
        return state
    }

    static var memoryModels: (memory: PickyHubMemoryViewModel, dreaming: PickyHubMemoryDreamingViewModel)?

    static func prepareMemory() async throws {
        let client = AdvMemoryClient(snapshot: memorySnapshot, state: memoryState)
        let memory = PickyHubMemoryViewModel(client: client)
        await memory.refresh()
        guard memory.snapshot == memorySnapshot else { throw StageError.bitmap("memory list did not load") }
        let dreaming = PickyHubMemoryDreamingViewModel(client: client, state: memoryState)
        memoryModels = (memory, dreaming)
    }

    static func renderMemoryPage(_ name: String, hub: StageHubFixture) async throws {
        guard let models = memoryModels else { throw StageError.bitmap("call prepareMemory() before rendering \(name)") }
        // Mounted in a window: the section and the cleanup card each send a request when they appear, and the capture
        // waits for both answers, so the switch and the Refresh button are drawn at rest rather than mid-request.
        try await StageLayers.renderHubWindowMounted(name, hub: hub, page: .memory, inWindow: true) {
            PickyHubPageScroll(page: .memory) {
                VStack(alignment: .leading, spacing: 0) {
                    PickyHubPageHeader(title: PickyHubPage.memory.titleKey, subtitle: PickyL10nKey("hub.memory.intro", argument: "Picky"))
                    PickyHubMemorySection(model: models.memory, dreaming: models.dreaming, modalHost: hub.dependencies.modalHost)
                }
            }
        }
    }

    /// Async for the same reason as the connector layers: the review dialog has to be gone before the next Hub layer.
    static func renderMemoryLayers(hub: StageHubFixture) async throws {
        try await renderMemoryPage("am-hub-memory", hub: hub)
        guard let models = memoryModels else { return }
        let modal = hub.dependencies.modalHost
        modal.present(width: 640, accessibilityLabel: L10n.t("hub.memory.dreaming.review.title")) {
            PickyHubMemoryDreamingReviewDialog(
                model: models.dreaming, proposal: memoryProposal,
                displayName: { models.memory.displayName(forProject: $0) },
                onClose: {})
        }
        try await renderMemoryPage("am-hub-memory-review", hub: hub)
        try await GuideStores.dismiss(modal)
    }

    // MARK: Clips

    static func memoryScene(_ layer: String, pointer: CGPoint) -> GuideClip {
        GuideClip.still {
            var s = DesktopState()
            s.showBrowser = false
            s.mascot = nil
            s.cursor = pointer
            s.windows = [StageOverlay(name: layer, origin: hubOrigin)]
            return GuideFrame(desktop: s, camera: hubPageCamera())
        }
    }

    /// Desktop points measured on the rendered page: 검토하기 on the cleanup card, then the dialog's apply button.
    static var memoryPageClip: GuideClip { memoryScene("am-hub-memory", pointer: CGPoint(x: 1234, y: 298)) }
    /// The review dialog is centered in the window; its apply button is 292 points below the window's middle.
    static var memoryReviewClip: GuideClip {
        memoryScene("am-hub-memory-review", pointer: CGPoint(x: 1046, y: hubOrigin.y + PickyHubTheme.Layout.defaultWindowSize.height / 2 + 292))
    }
}
