//
//  PickyHubIntegrationsPage.swift
//  Picky
//
//  Everything Picky connects to outside the Mac: the services signed in with
//  the user's own account (Notion, Google Workspace), then every MCP server in
//  Pi's mcp.json. One scroll, so the "service not listed" card leads straight
//  into the MCP servers below it.
//

import SwiftUI

struct PickyHubIntegrationsPage: View {
    let dependencies: PickyHubDependencies
    @StateObject private var connectors: PickyHubConnectorsViewModel
    @StateObject private var mcpServers: PickyHubMcpServersViewModel

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        let sessions = dependencies.sessionListViewModel
        let connectorsModel = PickyHubConnectorsViewModel(client: dependencies.agentClient)
        connectorsModel.isPickleWorking = { id in
            guard let status = sessions.sessions.first(where: { $0.id == id })?.status else { return false }
            return [.queued, .running, .waiting_for_input, .blocked].contains(status)
        }
        _connectors = StateObject(wrappedValue: connectorsModel)
        let companion = dependencies.companionManager
        _mcpServers = StateObject(wrappedValue: PickyHubMcpServersViewModel(client: dependencies.agentClient) { [weak companion] text in
            // The request is an ordinary message in the main conversation, sent like the Hub's own composer.
            guard let companion else { throw PickyHubMcpServersViewModel.AskError.unavailable }
            guard await companion.sendDirectMessage(text) else {
                throw PickyHubMcpServersViewModel.AskError.rejected(companion.directMessageError)
            }
        })
    }

    /// The Pickle that sets Gmail up opens in the HUD like any Pickle the Hub opens.
    private var gmailSetupLauncher: PickyGmailSetupPickleLauncher {
        let settings = dependencies.settingsStore
        let opener = dependencies.pickleOpener
        return PickyGmailSetupPickleLauncher(
            sessions: dependencies.sessionListViewModel,
            defaultCwd: { settings.load().normalizedPaths().defaultCwd },
            openPickle: { opener.open($0) }
        )
    }

    var body: some View {
        PickyHubPageScroll(page: .integrations) {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubPageHeader(title: PickyHubPage.integrations.titleKey, subtitle: "hub.page.integrations.subtitle")

                PickyHubServicesSectionHeading(connectors: connectors, github: dependencies.github)
                PickyHubConnectorsSection(
                    model: connectors,
                    github: dependencies.github,
                    githubStyles: dependencies.githubResponseStyles,
                    githubPullRequests: dependencies.githubPullRequests,
                    pickleTitle: { id in dependencies.sessionListViewModel.sessions.first { $0.id == id }?.title },
                    onOpenPickle: { dependencies.pickleOpener.open($0) },
                    onUseExample: { dependencies.fillConversation(withExample: $0) },
                    startGmailSetupPickle: { try await gmailSetupLauncher.start() }
                )

                sectionHeading("hub.integrations.section.mcp", trailing: mcpServers.hasLoaded && visibleServerCount > 0
                    ? L10n.t("hub.plugins.count", Int64(visibleServerCount))
                    : nil)
                    .padding(.top, PickyHubTheme.Layout.sectionSpacing)
                PickyHubMcpServersSection(
                    model: mcpServers,
                    isHidden: PickyHubConnectorsViewModel.isConnectorServer,
                    onOpenConversation: { dependencies.navigator.select(.conversation) }
                )
            }
        }
    }

    /// Notion's MCP server is managed by its card above, so it is not listed twice.
    private var visibleServerCount: Int {
        mcpServers.servers.filter { !PickyHubConnectorsViewModel.isConnectorServer($0) }.count
    }

    private func sectionHeading(_ title: LocalizedStringKey, trailing: String?) -> some View {
        PickyHubIntegrationsSectionHeading(title: title, trailing: trailing)
    }
}

/// The "Services" heading. GitHub has its own store, so both are observed for the connected count.
private struct PickyHubServicesSectionHeading: View {
    @ObservedObject var connectors: PickyHubConnectorsViewModel
    @ObservedObject var github: PickyGithubConnectorStore

    var body: some View {
        let count = connectors.connectedCount + (github.connectedLogin == nil ? 0 : 1)
        PickyHubIntegrationsSectionHeading(
            title: "hub.integrations.section.services",
            trailing: count > 0 ? L10n.t("hub.integrations.services.connectedCount", Int64(count)) : nil
        )
    }
}

/// "Services" and "MCP servers" headings, with a count beside them.
struct PickyHubIntegrationsSectionHeading: View {
    let title: LocalizedStringKey
    let trailing: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            Text(title)
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .tracking(-0.5)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            if let trailing {
                Text(trailing)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
        .padding(.bottom, PickyHubTheme.Spacing.field)
    }
}
