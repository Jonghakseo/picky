import AppKit
import Foundation
import SwiftUI
@testable import Picky

// Copied from the README promo renderer (build/promo), which adapted the Hub render gallery fixture:
// same inert dependencies (temporary settings root, in-memory client, fake gateway),
// Korean promo data instead of the gallery's English fixture.
@MainActor
final class StageHubFixture {
    let client: StageHubClient
    let navigator: PickyHubNavigator
    let appearanceStore: PickyAppearanceStore
    let fontScaleStore: PickyAppFontScaleStore
    let hudVisibilityStore: PickyHUDVisibilityStore
    let updaterController: PickyUpdaterController
    let pluginReloadController: PickyPluginReloadController
    let statisticsStore: PickyHubStatisticsStore
    /// `var` so a guide can show its own inbox or meetings for one page and put the inert stores back after.
    var dependencies: PickyHubDependencies
    let remoteAccess: PickyRemoteAccessController

    private let temporaryRoot: URL
    private let defaults: UserDefaults
    private let defaultsSuiteName: String

    init(snapshot: PickyHubStatisticsSnapshot? = nil, packageSettings: Data? = nil, includeBundledPlugins: Bool = false) throws {
        temporaryRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("StageHub-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryRoot, withIntermediateDirectories: true)
        let defaultsSuite = "StageHub.\(UUID().uuidString)"
        guard let defaults = UserDefaults(suiteName: defaultsSuite) else {
            throw FixtureError.userDefaultsUnavailable
        }
        self.defaults = defaults
        self.defaultsSuiteName = defaultsSuite

        let settingsStore = PickySettingsStore(appSupportRoot: temporaryRoot)
        // Guides show an installed app, so the name is already settled and the
        // dashboard does not carry the first-run name card. The identity reads
        // this temporary file, never the user's real settings.
        var initialSettings = settingsStore.load()
        initialSettings.mainAgentNameSetupCompleted = true
        try settingsStore.save(initialSettings)
        let mainAgentIdentity = PickyMainAgentIdentityStore(settingsStore: settingsStore)
        let client = StageHubClient(snapshot: snapshot ?? Self.statisticsSnapshot)
        let selectionStore = StageHubSelectionStore()
        let sessionListViewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: selectionStore,
            archiveStore: StageHubArchiveStore(),
            manualOrderStore: StageHubManualOrderStore(),
            composerDraftStore: StageHubDraftStore(),
            composerAttachmentDraftStore: StageHubAttachmentStore(),
            recentPickleFolderStore: PickyNoopRecentPickleFolderStore(),
            dockLayoutStore: PickyNoopDockLayoutStore(),
            artifactPathValidator: PickyArtifactPathValidator(appSupportRoot: temporaryRoot),
            generatedReportDirectory: temporaryRoot.appendingPathComponent("GeneratedReports", isDirectory: true),
            pickleRuntimeDefaultsStore: settingsStore
        )
        let permissionMonitor = PickyPermissionMonitor(probes: .init(
            accessibility: { true },
            screenRecording: { true },
            microphone: { true },
            persistedScreenContent: { true },
            persistScreenContent: {}
        ))
        let companionManager = CompanionManager(
            agentClient: client,
            ownsAgentClientLifecycle: false,
            selectionStore: selectionStore,
            initialSettings: settingsStore.load(),
            appearanceStore: PickyAppearanceStore(settingsStore: settingsStore),
            fontScaleStore: PickyAppFontScaleStore(settingsStore: settingsStore),
            mainAgentIdentity: mainAgentIdentity,
            permissions: permissionMonitor
        )
        let conversationStart = Date(timeIntervalSince1970: 1_784_000_000)
        companionManager.mainConversation.replaceMessages([
            PickyMainAgentMessage(role: .user, text: tr("이번 주에 한 일 정리해줘", "Summarize this week's work."), createdAt: conversationStart),
            PickyMainAgentMessage(role: .assistant, text: tr("화면 리뷰 2건을 마쳤고, 후속 작업 하나를 정리해 뒀어요.", "You finished two screen reviews and lined up one follow-up."), createdAt: conversationStart.addingTimeInterval(60)),
            PickyMainAgentMessage(role: .user, text: tr("월간 리포트가 왜 실패하는지 알아봐줘", "Find out why the monthly report fails."), createdAt: conversationStart.addingTimeInterval(120)),
            PickyMainAgentMessage(role: .assistant, text: tr("리포트를 지금 돌려볼게요. 찾으면 알려드릴게요.", "Running the report now. I'll tell you what I find."), createdAt: conversationStart.addingTimeInterval(128)),
            PickyMainAgentMessage(role: .assistant, text: tr("할인율 10%가 10번 적용되는 버그 때문에 합계가 음수가 되어 리포트가 멈췄어요.", "A bug applies the 10% discount ten times, so the total goes negative and the report stops."), createdAt: conversationStart.addingTimeInterval(190)),
        ])
        // A Task that stopped before product code work, and the Pickle question it led to,
        // so Recent Conversation shows both blocks where they started.
        companionManager.mainTasks.apply(PickyMainTasksSnapshot(
            tasks: [PickyMainTask(
                id: "task-gallery-report",
                revision: 1,
                title: tr("월간 리포트 확인", "Check the monthly report"),
                status: .blocked,
                cwd: "/Users/you/shop",
                readonly: false,
                instructions: [tr("scripts/monthly_report.py를 실행하고 실패 원인을 찾기", "Run scripts/monthly_report.py and find out why it fails.")],
                createdAt: conversationStart.addingTimeInterval(125),
                updatedAt: conversationStart.addingTimeInterval(189),
                revisionStartedAt: conversationStart.addingTimeInterval(125),
                tier: .balanced,
                report: PickyMainTaskReport(
                    status: .blocked,
                    summary: tr("pricing.py가 할인 퍼센트를 배수로 적용하고 있어요.", "pricing.py applies the discount percent as a multiplier."),
                    artifacts: [],
                    verification: ["python3 scripts/monthly_report.py: ValueError"],
                    blockers: [],
                    escalation: .productionCode
                ),
                error: nil,
                cleanup: nil,
                decisionId: nil,
                handoff: nil,
                canStop: false,
                // The daemon offers no resume while the Task's Pickle question is open.
                canResume: false
            )],
            decisions: [PickyMainDelegationDecision(
                id: "delegation-gallery-fix",
                state: .pending,
                title: tr("할인 계산을 고치고 리포트 다시 실행", "Fix the discount math and rerun the report"),
                instructions: tr("pricing.py에서 퍼센트 할인을 100으로 나누도록 고친 뒤 리포트를 다시 실행", "Fix pricing.py so a percent discount is divided by 100, then rerun the report."),
                cwd: "/Users/you/shop",
                question: tr("할인 계산 수정을 피클에게 맡길까요?", "Hand the discount fix to a Pickle?"),
                createdAt: conversationStart.addingTimeInterval(190.5),
                updatedAt: conversationStart.addingTimeInterval(190.5),
                fromTaskId: "task-gallery-report",
                taskId: nil,
                pickle: nil
            )]
        ))
        companionManager.mainConversation.updateSessionInfo(sessionFilePath: "/tmp/hub-gallery.jsonl", cwd: "/tmp/hub-gallery")

        self.client = client
        navigator = PickyHubNavigator()
        appearanceStore = PickyAppearanceStore(settingsStore: settingsStore)
        fontScaleStore = PickyAppFontScaleStore(settingsStore: settingsStore)
        hudVisibilityStore = PickyHUDVisibilityStore(settingsStore: settingsStore)
        updaterController = PickyUpdaterController(releaseChannel: "alpha", automaticChecksEnabled: false)
        pluginReloadController = PickyPluginReloadController(client: client)
        statisticsStore = PickyHubStatisticsStore(client: client, timeoutNanoseconds: 100_000_000)
        let packageHome = temporaryRoot.appendingPathComponent("package-home", isDirectory: true)
        if let packageSettings {
            let directory = packageHome.appendingPathComponent(".pi/agent", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try packageSettings.write(to: directory.appendingPathComponent("settings.json"))
        }
        // The app's catalog. Cron is part of Picky (the primary daemon installs it), so it is the one installed package.
        let curated = PickyCuratedPluginsViewModel(
            plugins: PickyCuratedPlugin.curatedDefaults,
            statusForSource: { source in
                if packageSettings != nil {
                    return PickyCuratedPluginInstaller.status(source: source, homeURL: packageHome)
                }
                return source == PickyCuratedPlugin.cron.source ? .installed(isPinned: false) : .notInstalled
            },
            installedVersionForSource: { _ in nil }
        )
        let bundledResourceURL = temporaryRoot.appendingPathComponent("bundle-resources", isDirectory: true)
        let bundledHomeURL = temporaryRoot.appendingPathComponent("bundled-home", isDirectory: true)
        if includeBundledPlugins {
            let handoff = bundledResourceURL.appendingPathComponent("pi-extensions/picky-handoff", isDirectory: true)
            let cli = bundledResourceURL.appendingPathComponent("pi-skills/picky-cli", isDirectory: true)
            try FileManager.default.createDirectory(at: handoff, withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: cli, withIntermediateDirectories: true)
            let entry = handoff.appendingPathComponent("index.ts")
            try "// handoff v1\n".write(to: entry, atomically: true, encoding: .utf8)
            try "---\nname: picky-cli\ndescription: Picky CLI guidance\n---\n".write(
                to: cli.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8
            )
            try PickyExtensionInstaller.install(
                named: "picky-handoff", bundleResourceURL: bundledResourceURL, homeURL: bundledHomeURL, log: { _ in }
            ).get()
            try "// handoff v2\n".write(to: entry, atomically: true, encoding: .utf8)
        }
        let pluginCatalog = PickyHubPluginCatalogViewModel(
            curated: curated,
            pluginReloadController: pluginReloadController,
            bundled: PickyExtensionsSectionViewModel(bundleResourceURL: bundledResourceURL, homeURL: bundledHomeURL)
        )
        let quickStartLauncher = PickyHubQuickStartLauncher(
            sessions: sessionListViewModel,
            defaultCwd: { "/tmp/hub-gallery" },
            presentSessionInHUD: { _ in },
            defaults: defaults,
            projectionTimeoutNanoseconds: 100_000_000
        )
        // Remote access renders from a controller with a fake gateway and a fake
        // socket: no Node process, no Tailscale CLI, no listening port. The
        // settings copy in the view model matches what the controller was built
        // with, which is what the app's save hook keeps in sync at runtime.
        let remoteSettings = PickyRemoteAccessSettings(
            enabled: true,
            entrance: .cloudflare,
            cloudflareURL: "https://picky.example.com",
            keepAwake: true
        )
        let remoteGateway = StageHubRemoteGateway()
        let remoteTransport = StageHubRemoteTransport()
        remoteAccess = PickyRemoteAccessController(
            settings: remoteSettings,
            gateway: remoteGateway,
            transport: remoteTransport,
            overlaySource: nil,
            hostEndpointSource: nil,
            requestHandler: PickyRemoteHubRequestHandler(mainAgent: nil, dictation: nil),
            dictationReadiness: { .ready },
            tailscale: PickyTailscaleService(executableURL: nil),
            appSupportRoot: temporaryRoot,
            appVersion: "gallery",
            macName: tr("내 MacBook Pro", "My MacBook Pro"),
            tokenFactory: { "gallery-token" }
        )
        remoteTransport.deliver(.devices([
            PickyRemoteDevice(
                id: "device-1",
                name: "iPhone",
                createdAt: Date(timeIntervalSince1970: 1_767_225_600),
                lastSeenAt: Date(timeIntervalSince1970: 1_767_225_600),
                online: true,
                pushEnabled: true
            ),
            PickyRemoteDevice(
                id: "device-2",
                name: "iPad",
                createdAt: Date(timeIntervalSince1970: 1_767_139_200),
                lastSeenAt: nil,
                online: false,
                pushEnabled: false
            ),
        ]))
        let settingsViewModel = PickySettingsViewModel(store: settingsStore)
        settingsViewModel.settings.remoteAccess = remoteSettings
        dependencies = PickyHubDependencies(
            companionManager: companionManager,
            sessionListViewModel: sessionListViewModel,
            settingsViewModel: settingsViewModel,
            settingsStore: settingsStore,
            appearanceStore: appearanceStore,
            fontScaleStore: fontScaleStore,
            hudVisibilityStore: hudVisibilityStore,
            updaterController: updaterController,
            pluginReloadController: pluginReloadController,
            agentClient: client,
            navigator: navigator,
            modalHost: PickyHubModalHost(),
            statisticsStore: statisticsStore,
            quickStartLauncher: quickStartLauncher,
            pluginCatalog: pluginCatalog,
            remoteAccess: remoteAccess
        )
    }

    func readPersistedSettings() -> PickySettings {
        PickySettingsStore(appSupportRoot: temporaryRoot).load()
    }

    func removeTemporaryState() {
        defaults.removePersistentDomain(forName: defaultsSuiteName)
        try? FileManager.default.removeItem(at: temporaryRoot)
    }

    /// Deterministic month of promo activity ending today.
    static let statisticsSnapshot: PickyHubStatisticsSnapshot = {
        let titles: [(String, PickyHubWorkCategory, String)] = [
            (tr("로그인 테스트 수정", "Fix login tests"), .fix, "shop"), (tr("결제 웹훅 재시도 조사", "Investigate webhook retries"), .research, "shop"),
            (tr("주간 지표 리포트", "Weekly metrics report"), .create, "growth"), (tr("랜딩 페이지 카피 리뷰", "Landing page copy review"), .review, "web"),
            (tr("디자인 QA 스크린샷", "Design QA screenshots"), .review, "web"), (tr("의존성 업데이트", "Dependency updates"), .fix, "shop"),
            (tr("온보딩 이메일 초안", "Onboarding email draft"), .create, "growth"), (tr("검색 API 응답 속도 개선", "Speed up the search API"), .fix, "shop"),
            (tr("경쟁사 요금제 비교", "Compare competitor pricing"), .research, "growth"), (tr("릴리즈 노트 작성", "Write release notes"), .create, "web"),
            (tr("접근성 점검", "Accessibility audit"), .review, "web"), (tr("CI 캐시 설정", "Configure CI cache"), .fix, "infra"),
        ]
        let day: TimeInterval = 86_400
        let now = Date()
        var records: [PickyHubPickleRecord] = []
        var usage: [PickyHubUsageSample] = []
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        for d in 0..<126 {
            let base = now.addingTimeInterval(-Double(d) * day)
            let weekday = Calendar.current.component(.weekday, from: base)
            let ramp = d < 28 ? 2 : (d < 70 ? 1 : 0)
            let count = (weekday == 1 || weekday == 7) ? (d % 3 == 0 ? 1 : 0) : ramp + (d * 7 % 3)
            for i in 0..<count {
                let t = titles[(d * 5 + i * 3) % titles.count]
                let hour = [10, 11, 14, 15, 16, 21][(d + i) % 6]
                let start = Calendar.current.date(bySettingHour: hour, minute: (d * 13 + i * 7) % 60, second: 0, of: base) ?? base
                let duration = (900 + ((d * 37 + i * 53) % 40) * 120) * 1000
                records.append(PickyHubPickleRecord(
                    id: "promo-\(d)-\(i)", title: t.0, project: t.2, cwd: "/Users/you/\(t.2)",
                    createdAt: start, lastActivityAt: start.addingTimeInterval(Double(duration) / 1000),
                    followUpCount: (d + i) % 4, delegationCount: 1 + i % 2, reviewCount: (d + i) % 3,
                    category: t.1, status: (d + i) % 9 == 4 ? "failed" : "completed",
                    changedFileCount: t.1 == .fix ? 2 + (d % 6) : (t.1 == .create ? 4 : 0),
                    artifactCount: t.1 == .create || t.1 == .research ? 1 : 0,
                    toolCallCount: 12 + (d * 11 + i * 7) % 60, subagentCount: (d + i) % 3,
                    activeDurationMs: duration, totalTokens: 8_000 + (d * 2_311 + i * 977) % 40_000))
            }
            let dayKey = formatter.string(from: base)
            usage.append(PickyHubUsageSample(day: dayKey, provider: "Anthropic", model: "Claude Opus 5.5", project: "shop",
                inputTokens: 18_000 + (d * 3_517) % 30_000, outputTokens: 4_000 + (d * 1_201) % 8_000, cacheTokens: 30_000 + (d * 7_919) % 60_000))
            if d % 2 == 0 {
                usage.append(PickyHubUsageSample(day: dayKey, provider: "OpenAI", model: "GPT-5", project: "growth",
                    inputTokens: 9_000 + (d * 2_111) % 14_000, outputTokens: 2_000 + (d * 733) % 4_000, cacheTokens: 6_000 + (d * 3_001) % 9_000))
            }
        }
        return PickyHubStatisticsSnapshot(generatedAt: now, records: records, usageSamples: usage, pendingClassificationCount: 0)
    }()

    private enum FixtureError: Error {
        case userDefaultsUnavailable
    }
}

final class StageHubClient: PickyAgentClient, @unchecked Sendable {
    private let lock = NSLock()
    private var subscribers: [AsyncStream<PickyClientEvent>.Continuation] = []
    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuation in lock.withLock { subscribers.append(continuation) } }
    }
    private func emit(_ event: PickyClientEvent) {
        for continuation in lock.withLock({ subscribers }) { continuation.yield(event) }
    }
    private let snapshot: PickyHubStatisticsSnapshot
    @MainActor private(set) var sentCommandTypes: [PickyCommandType] = []

    init(snapshot: PickyHubStatisticsSnapshot) {
        self.snapshot = snapshot
    }

    @MainActor var usedOnlyGalleryCommands: Bool {
        sentCommandTypes.allSatisfy { [.getHubStatistics, .checkPackageUpdates, .inspectPackageConflicts].contains($0) }
    }

    func connect() async { emit(.connected) }

    func submit(_: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "hub-gallery", message: "gallery")
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        await MainActor.run { sentCommandTypes.append(command.type) }
        // The plugin catalog's background checks settle as they do once agentd answers: no update, no duplicate.
        if command.type == .checkPackageUpdates {
            emit(.protocolEvent(PickyEventEnvelope(
                id: "hub-gallery-package-updates", protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(timeIntervalSince1970: 1_784_000_120),
                event: .packageUpdatesAvailable(PickyPackageUpdatesAvailableEvent(commandId: command.id, sources: [])))))
            return
        }
        if command.type == .inspectPackageConflicts {
            emit(.protocolEvent(PickyEventEnvelope(
                id: "hub-gallery-package-conflicts", protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(timeIntervalSince1970: 1_784_000_120),
                event: .packageConflicts(PickyPackageConflictsEvent(commandId: command.id, conflicts: [], failed: nil)))))
            return
        }
        guard command.type == .getHubStatistics else { return }
        emit(.protocolEvent(PickyEventEnvelope(
            id: "hub-gallery-statistics-result",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: Date(timeIntervalSince1970: 1_784_000_120),
            event: .hubStatisticsResult(PickyHubStatisticsResultEvent(
                commandId: command.id,
                ok: true,
                errorMessage: nil,
                snapshot: snapshot
            ))
        )))
    }

    func disconnect() { emit(.disconnected) }
}

private final class StageHubSelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var hoveredVoiceFollowUpSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky = false
    private(set) var screenContextTargetRevision: UInt64 = 0

    func setScreenContextTarget(sessionID: String?, sticky: Bool) {
        screenContextTargetSessionID = sessionID
        screenContextTargetSticky = sessionID == nil ? false : sticky
        screenContextTargetRevision &+= 1
    }
}

private final class StageHubArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

private final class StageHubManualOrderStore: PickySessionManualOrderStoring {
    var manualOrder: [String] = []
    var isLegacyManualOrderReplayPending = false
}

private final class StageHubDraftStore: PickyComposerDraftStoring {
    private var values: [String: String] = [:]
    func draft(for sessionID: String) -> String? { values[sessionID] }
    func setDraft(_ draft: String?, for sessionID: String) { values[sessionID] = draft }
    func prune(knownSessionIDs: Set<String>) { values = values.filter { knownSessionIDs.contains($0.key) } }
}

private final class StageHubAttachmentStore: PickyComposerAttachmentDraftStoring {
    private var values: [String: [String]] = [:]
    func attachmentPaths(for sessionID: String) -> [String] { values[sessionID] ?? [] }
    func setAttachmentPaths(_ paths: [String], for sessionID: String) { values[sessionID] = paths }
    func prune(knownSessionIDs: Set<String>) { values = values.filter { knownSessionIDs.contains($0.key) } }
}

/// Reports the gateway as running the moment it is started, without a process.
@MainActor
private final class StageHubRemoteGateway: PickyRemoteGatewayControlling {
    private(set) var state: PickyRemoteGatewayState = .stopped {
        didSet { if state != oldValue { onStateChange?(state) } }
    }
    var onStateChange: ((PickyRemoteGatewayState) -> Void)?

    func start(port: Int, hubToken: String, appSupportRoot: URL) {
        state = .running(port: port)
    }

    func stop() { state = .stopped }
    func stopAndWaitForExit() { stop() }
}

/// Connects instantly, drops everything it is asked to send, and lets the
/// fixture hand the controller a gateway message.
@MainActor
private final class StageHubRemoteTransport: PickyRemoteHubTransport {
    var onMessage: ((PickyGatewayToHubMessage) -> Void)?
    var onConnectedChange: ((Bool) -> Void)?

    func connect(url: URL, token: String) { onConnectedChange?(true) }
    func disconnect() { onConnectedChange?(false) }
    func send(_ message: PickyHubToGatewayMessage) {}
    func deliver(_ message: PickyGatewayToHubMessage) { onMessage?(message) }
}
