// Hub-based layers for the advanced guides: Scheduled jobs calendar, MCP servers
// tab, and the Web access page. The pages are production views; only the data
// (jobs, servers) is mock.
import AppKit
import SwiftUI
@testable import Picky

/// Answers the MCP list command with fixed servers and records nothing else.
final class AdvMcpClient: PickyAgentClient, @unchecked Sendable {
    private let lock = NSLock()
    private var subscribers: [AsyncStream<PickyClientEvent>.Continuation] = []
    private let servers: [PickyMcpServer]

    init(servers: [PickyMcpServer]) { self.servers = servers }

    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuation in lock.withLock { subscribers.append(continuation) } }
    }

    func connect() async {}

    func submit(_: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "adv-mcp", message: "guide")
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        guard command.type == .listMcpServers else { return }
        let event = PickyEventEnvelope(
            id: "adv-mcp-list", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
            event: .mcpServerList(PickyMcpServerListEvent(
                commandId: command.id, ok: true, configPath: "/Users/you/.pi/agent/mcp.json",
                servers: servers, configErrors: [], errorMessage: nil)))
        for continuation in lock.withLock({ subscribers }) { continuation.yield(.protocolEvent(event)) }
    }

    func disconnect() {}
}

@MainActor
enum AdvHub {
    // MARK: Scheduled jobs

    /// `now` for the calendar: the stage day (Sunday) in the afternoon.
    static let now: Date = {
        var parts = Calendar.current.dateComponents([.year, .month, .day], from: StageClock.now)
        parts.hour = 14; parts.minute = 14
        return Calendar.current.date(from: parts) ?? StageClock.now
    }()

    static func day(_ offset: Int, hour: Int, minute: Int = 0) -> Date {
        let base = Calendar.current.startOfDay(for: now)
        let date = Calendar.current.date(byAdding: .day, value: offset, to: base) ?? base
        return Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: date) ?? date
    }

    static var cronJobs: [PickyCronJobPresentation] {
        let today = Calendar.current.component(.day, from: now)
        let backupRuns = (1...min(today, 10)).map { n in
            PickyCronExecution(date: day(-(today - n), hour: 22, minute: 30), exitCode: n == 6 ? 1 : 0)
        }.filter { $0.date < now }
        var backup = PickyCronJobPresentation(
            id: "backup", name: tr("문서 백업", "Back up documents"), status: .active, enabled: true,
            schedule: "30 22 * * *", runAtText: nil, nextRunAt: day(0, hour: 22, minute: 30), lastRunAt: backupRuns.last?.date,
            completedAt: nil, lastExitCode: 0, timezone: "Asia/Seoul")
        backup.executions = backupRuns
        var standup = PickyCronJobPresentation(
            id: "standup", name: tr("스탠드업 요약", "Standup digest"), status: .active, enabled: true,
            schedule: "0 10 * * 1-5", runAtText: nil, nextRunAt: day(1, hour: 10), lastRunAt: day(-2, hour: 10),
            completedAt: nil, lastExitCode: 0, timezone: "Asia/Seoul")
        standup.executions = (-6 ... -2).map { PickyCronExecution(date: day($0, hour: 10), exitCode: 0) }
        let prSummary = PickyCronJobPresentation(
            id: "pr-summary", name: tr("열린 PR 요약", "Summarize open PRs"), status: .active, enabled: true,
            schedule: "0 9 * * *", runAtText: nil, nextRunAt: day(1, hour: 9), lastRunAt: nil,
            completedAt: nil, lastExitCode: nil, timezone: "Asia/Seoul")
        return [prSummary, backup, standup]
    }

    static func renderCalendar(hub: StageHubFixture) throws {
        try StageLayers.renderHubWindow("adv-hub-calendar", hub: hub, page: .calendar) {
            PickyHubPageScroll(page: .calendar) {
                PickyHubPageHeader(title: "hub.nav.calendar", subtitle: "hub.calendar.subtitle")
                PickyHubCronCalendarView(jobs: cronJobs, now: now, mode: .jobs)
            }
        }
        // The popover a click on a day entry opens (NSPopover itself cannot render offscreen).
        let job = cronJobs[0]
        let occurrence = PickyCronCalendarOccurrence(job: job, date: day(1, hour: 9), kind: .next)
        let detail = PickyHubCronOccurrenceDetail(occurrence: occurrence, prompt: .loaded(AdvCopy.scheduleInstructions))
        let size = CGSize(width: 560 + AdvPopover.margin * 2, height: 330)
        try StageLayers.render("adv-hub-calendar-detail", size: size) {
            AdvPopoverFrame { detail }
        }
    }

    // MARK: MCP servers

    static func server(_ name: String, transport: String, tools: [String], scope: PickyMcpScope = .all,
                       oauth: Bool = false) -> PickyMcpServer {
        PickyMcpServer(name: name, pickyScope: scope, enabled: true, exposure: "codemode", transport: transport,
                       state: .connected, tools: tools, error: nil, usesOAuth: oauth)
    }

    static let existingServers: [PickyMcpServer] = [
        server("github", transport: "https://api.githubcopilot.com/mcp/",
               tools: ["search_issues", "get_pull_request", "list_pull_requests", "create_issue", "add_issue_comment", "get_file_contents",
                       "search_code", "list_commits", "get_commit", "list_branches", "create_pull_request", "get_me"], oauth: true),
    ]

    static let addedServer = server(
        "documents", transport: "npx -y @modelcontextprotocol/server-filesystem /Users/you/Documents",
        tools: ["read_file", "write_file", "edit_file", "list_directory", "directory_tree", "move_file", "search_files",
                "get_file_info", "create_directory", "read_multiple_files", "list_allowed_directories"], scope: .main)

    /// The model only fills `servers` through its async `refresh()`, and no main-actor job can run
    /// while the synchronous layer pass holds the main thread. So the first stored property (the
    /// `@Published servers`) is replaced in place. The checks below fail loudly when the model changes.
    static func loadedModel(_ servers: [PickyMcpServer]) throws -> PickyHubMcpServersViewModel {
        let model = PickyHubMcpServersViewModel(client: AdvMcpClient(servers: servers), onSessionConfigChanged: {})
        guard let first = Mirror(reflecting: model).children.first, first.label == "_servers",
              first.value is Published<[PickyMcpServer]> else {
            throw StageError.bitmap("PickyHubMcpServersViewModel no longer starts with @Published servers")
        }
        let slot = UnsafeMutableRawPointer(Unmanaged.passUnretained(model).toOpaque()).advanced(by: 16)
            .assumingMemoryBound(to: Published<[PickyMcpServer]>.self)
        slot.pointee = Published(initialValue: servers)
        guard model.servers == servers else { throw StageError.bitmap("mcp server list was not applied") }
        return model
    }

    static func renderMcp(hub: StageHubFixture) throws {
        for (name, servers) in [("adv-hub-mcp-1", existingServers), ("adv-hub-mcp-2", existingServers + [addedServer])] {
            let model = try loadedModel(servers)
            try StageLayers.renderHubWindow(name, hub: hub, page: .plugins) {
                PickyHubPageScroll(page: .plugins) {
                    PickyHubPageHeader(title: PickyHubPage.plugins.titleKey, subtitle: "hub.page.plugins.subtitle")
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        AdvSectionChip(title: "hub.plugins.section.extensions", isSelected: false)
                        AdvSectionChip(title: "hub.plugins.section.skills", isSelected: false)
                        AdvSectionChip(title: "hub.plugins.section.mcp", isSelected: true)
                    }
                    .padding(.bottom, PickyHubTheme.Spacing.field)
                    PickyHubMcpServersSection(model: model)
                }
            }
        }
    }

    // MARK: Web access

    /// Tall render of the production page; the guide crops it.
    static let remoteSize = CGSize(width: 1020, height: 1500)

    static func renderRemote(hub: StageHubFixture) throws {
        try StageLayers.renderHub("adv-hub-remote", hub: hub, page: .remote, size: remoteSize)
    }
}

/// The Plugins page's tab chip is a private view, so this copies its resting look
/// (same theme tokens) for the tab row above the MCP servers section.
struct AdvSectionChip: View {
    let title: LocalizedStringKey
    let isSelected: Bool

    var body: some View {
        Text(title)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(isSelected ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .fixedSize()
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(Capsule(style: .continuous).fill(isSelected ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.canvas))
            .overlay(Capsule(style: .continuous).stroke(isSelected ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1))
    }
}
