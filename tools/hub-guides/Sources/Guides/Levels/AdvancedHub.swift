// Hub-based layers for the advanced guides: Scheduled jobs calendar, MCP servers
// tab, and the Remote access page. The pages are production views; only the data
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

    /// `now` for the calendar: the stage week's Wednesday morning (`CalStage`).
    static var now: Date { CalStage.now }

    static func day(_ offset: Int, hour: Int, minute: Int = 0) -> Date { CalStage.day(offset, hour: hour, minute: minute) }

    /// The new job runs on weekdays from tomorrow; the backup failed once this week, so the lane opens by itself.
    static var cronJobs: [PickyCronJobPresentation] {
        var backup = PickyCronJobPresentation(
            id: "backup", name: tr("문서 백업", "Back up documents"), status: .active, enabled: true,
            schedule: "30 22 * * *", runAtText: nil, nextRunAt: day(0, hour: 22, minute: 30), lastRunAt: day(-1, hour: 22, minute: 30),
            completedAt: nil, lastExitCode: 1, timezone: "Asia/Seoul")
        backup.executions = [PickyCronExecution(date: day(-2, hour: 22, minute: 30), exitCode: 0),
                             PickyCronExecution(date: day(-1, hour: 22, minute: 30), exitCode: 1)]
        var standup = PickyCronJobPresentation(
            id: "standup", name: tr("스탠드업 요약", "Standup digest"), status: .active, enabled: true,
            schedule: "0 10 * * 1-5", runAtText: nil, nextRunAt: day(1, hour: 10), lastRunAt: day(0, hour: 10),
            completedAt: nil, lastExitCode: 0, timezone: "Asia/Seoul")
        standup.executions = (-2...0).map { PickyCronExecution(date: day($0, hour: 10), exitCode: 0) }
        let prSummary = PickyCronJobPresentation(
            id: "pr-summary", name: tr("열린 PR 요약", "Summarize open PRs"), status: .active, enabled: true,
            schedule: "0 9 * * *", runAtText: nil, nextRunAt: day(1, hour: 9), lastRunAt: nil,
            completedAt: nil, lastExitCode: nil, timezone: "Asia/Seoul")
        return [prSummary, backup, standup]
    }

    static let calendarSize = CGSize(width: 1020, height: 860)

    static func renderCalendar(hub: StageHubFixture) throws {
        let jobs = cronJobs
        let items = CalStage.items
        try CalStage.render("adv-hub-calendar", hub: hub, jobs: jobs, items: items, size: calendarSize)
        // The first run of the new job, opened in the panel beside the calendar.
        let occurrence = PickyCronCalendarOccurrence(job: jobs[0], date: day(1, hour: 9), kind: .next)
        try CalStage.render("adv-hub-calendar-detail", hub: hub, jobs: jobs, items: items, selection: .occurrence(occurrence),
                            readPrompt: { _ in .init(result: .loaded(AdvCopy.scheduleInstructions)) }, size: calendarSize)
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

    /// Server lists for the two MCP steps, loaded through the production `refresh()` before any layer
    /// renders. SwiftUI starts the section's own `.task` refresh on the first frame, so a model that has
    /// not loaded yet would draw its loading line instead of the rows.
    private static var loadedModels: [String: PickyHubMcpServersViewModel] = [:]

    static let mcpSteps: [(name: String, servers: [PickyMcpServer])] = [
        ("adv-hub-mcp-1", existingServers), ("adv-hub-mcp-2", existingServers + [addedServer]),
    ]

    static func loadMcpModels() async throws {
        for step in mcpSteps {
            // With a way to reach the main agent, as in the app: the add dialog then opens on its Ask Picky tab.
            let model = PickyHubMcpServersViewModel(client: AdvMcpClient(servers: step.servers), sendToMainAgent: { _ in })
            await model.refresh()
            guard model.hasLoaded, model.servers == step.servers else {
                throw StageError.bitmap("mcp server list did not load for \(step.name)")
            }
            loadedModels[step.name] = model
        }
    }

    static func renderMcp(hub: StageHubFixture) throws {
        for (name, _) in mcpSteps { try renderMcpPage(name, model: name, hub: hub) }
    }

    /// The Integrations page scrolled to its MCP servers section; the service cards sit above.
    private static func renderMcpPage(_ name: String, model key: String, hub: StageHubFixture) throws {
        guard let model = loadedModels[key] else { throw StageError.bitmap("call loadMcpModels() before rendering \(name)") }
        try StageLayers.renderHubWindow(name, hub: hub, page: .integrations) {
            PickyHubPageScroll(page: .integrations) {
                PickyHubIntegrationsSectionHeading(
                    title: "hub.integrations.section.mcp",
                    trailing: L10n.t("hub.plugins.count", Int64(model.servers.count))
                )
                PickyHubMcpServersSection(model: model)
            }
        }
    }

    /// The add dialog as "Add server" opens it. Async for the same reason as the connector layers: the dialog has to
    /// be gone before the next Hub layer.
    static func renderMcpAddDialog(hub: StageHubFixture) async throws {
        guard let model = loadedModels[mcpSteps[0].name] else { throw StageError.bitmap("call loadMcpModels() before the add dialog") }
        let modal = hub.dependencies.modalHost
        modal.present(width: 560, accessibilityLabel: L10n.t("hub.mcp.add.title")) {
            PickyHubMcpAddServerDialog(model: model, onClose: {})
        }
        try renderMcpPage("adv-hub-mcp-add", model: mcpSteps[0].name, hub: hub)
        try await GuideStores.dismiss(modal)
    }

    // MARK: Remote access (web part)

    /// Tall render of the production page; the guide crops it.
    static let remoteSize = CGSize(width: 1020, height: 1500)

    static func renderRemote(hub: StageHubFixture) throws {
        try StageLayers.renderHub("adv-hub-remote", hub: hub, page: .remote, size: remoteSize)
    }
}
