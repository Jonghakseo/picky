//
//  PickyHubMcpServersSection.swift
//  Picky
//
//  MCP servers on the Hub Plugins page. Servers come from Pi's global
//  `mcp.json`; each one can serve the main Picky agent and every Pickle, or
//  main Picky only.
//

import AppKit
import SwiftUI

struct PickyHubMcpServersSection: View {
    @ObservedObject var model: PickyHubMcpServersViewModel
    /// Servers another part of the page already manages, such as the Notion card's server.
    var isHidden: (PickyMcpServer) -> Bool = { _ in false }
    /// Opens the Hub conversation, where a request to the main agent went.
    var onOpenConversation: () -> Void = {}
    @EnvironmentObject private var modalHost: PickyHubModalHost

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            intro

            ForEach(model.configErrors, id: \.self) { error in
                PickyHubMcpErrorLine(error: .configFile(error), showsIcon: true, openFile: openConfigFile)
            }

            if let loadError = model.loadError {
                PickyHubInlineStatus(tone: .error, message: L10n.t("hub.mcp.loadError", loadError), actionTitle: "hub.plugins.feedback.retry") {
                    Task { await model.refresh() }
                }
            }

            // Where the proposal card will appear.
            if let since = model.waitingSince {
                PickyHubMcpWaitingRow(since: since, onOpenConversation: onOpenConversation, onStop: model.stopWaiting)
            }

            if model.isLoading, !model.hasLoaded {
                PickyHubLoadingRow(message: "hub.mcp.loading")
            } else if model.hasLoaded, visibleServers.isEmpty, model.proposals.isEmpty, model.loadError == nil {
                PickyHubEmptyState(
                    systemImage: "server.rack",
                    title: "hub.mcp.empty.title",
                    message: "hub.mcp.empty.message",
                    actionTitle: "hub.mcp.add",
                    actionSystemImage: "plus",
                    action: presentAddDialog
                )
            } else {
                if !model.proposals.isEmpty {
                    VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                        Text("hub.mcp.proposals.caption")
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .padding(.leading, DS.Spacing.space1)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(model.proposals) { proposal in
                            PickyHubMcpProposalRow(
                                proposal: proposal,
                                onDismiss: { Task { await model.dismiss(proposal) } },
                                onReview: { presentReview(of: proposal) }
                            )
                        }
                    }
                }
                ForEach(visibleServers) { server in
                    PickyHubMcpServerRow(
                        server: server,
                        isBusy: model.busyNames.contains(server.name),
                        isSigningIn: model.signingInName == server.name,
                        onScope: { scope in Task { await model.setScope(scope, for: server) } },
                        onEnabled: { enabled in Task { await model.setEnabled(enabled, for: server) } },
                        onSignIn: { Task { await model.signIn(server) } },
                        onCancelSignIn: { Task { await model.cancelSignIn(name: server.name) } },
                        onSignOut: { Task { await model.signOut(server) } },
                        onShowTools: { presentTools(for: server) },
                        onEdit: server.configJson == nil ? nil : { presentEditor(for: server) },
                        onRemove: { presentRemovalConfirmation(for: server) }
                    )
                }
            }

            if let feedback = model.feedback {
                PickyHubInlineStatus(tone: feedback.isError ? .error : .success, message: feedback.message)
            }
        }
        .task {
            if !model.hasLoaded { await model.refresh() }
        }
    }

    /// Opens mcp.json in the user's editor; nil until the file exists.
    private var openConfigFile: (() -> Void)? {
        guard let path = model.configPath, FileManager.default.fileExists(atPath: path) else { return nil }
        return {
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
            NSWorkspace.shared.open(URL(fileURLWithPath: path))
        }
    }

    private var visibleServers: [PickyMcpServer] {
        model.servers.filter { !isHidden($0) }
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.mcp.intro")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "hub.mcp.add", role: .primary, systemImage: "plus", action: presentAddDialog)
                PickyHubButton(title: "hub.stats.refresh", role: .secondary, systemImage: "arrow.clockwise", isBusy: model.isLoading) {
                    Task { await model.refresh() }
                }
                if let openConfigFile {
                    PickyHubTextLink(title: "hub.mcp.openConfig", action: openConfigFile)
                }
            }
            .padding(.top, PickyHubTheme.Spacing.related)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.surface)
    }

    private func presentAddDialog() {
        modalHost.present(width: 560, accessibilityLabel: L10n.t("hub.mcp.add.title")) {
            PickyHubMcpAddServerDialog(model: model, onClose: { modalHost.dismiss() })
        }
    }

    private func presentReview(of proposal: PickyMcpServerProposal) {
        modalHost.present(width: 560, accessibilityLabel: L10n.t("hub.mcp.add.title")) {
            PickyHubMcpProposalDialog(model: model, proposal: proposal, onClose: { modalHost.dismiss() })
        }
    }

    private func presentEditor(for server: PickyMcpServer) {
        modalHost.present(width: 560, accessibilityLabel: L10n.t("hub.mcp.edit.title", server.name)) {
            PickyHubMcpEditServerDialog(model: model, server: server, onClose: { modalHost.dismiss() })
        }
    }

    private func presentTools(for server: PickyMcpServer) {
        modalHost.present(width: 480, accessibilityLabel: L10n.t("hub.mcp.tools.title", server.name)) {
            PickyHubMcpToolsDialog(server: server, onClose: { modalHost.dismiss() })
        }
    }

    private func presentRemovalConfirmation(for server: PickyMcpServer) {
        modalHost.present(width: 390, accessibilityLabel: L10n.t("hub.mcp.remove.confirm.title")) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.mcp.remove.confirm.title"),
                message: L10n.t("hub.mcp.remove.confirm.message", server.name),
                confirmTitle: "hub.plugins.card.remove",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    Task { await model.remove(server) }
                }
            )
        }
    }
}

extension PickyMcpScope {
    var title: String {
        switch self {
        case .all: L10n.t("hub.mcp.scope.all")
        case .main: L10n.t("hub.mcp.scope.main")
        }
    }

    static var menuOptions: [PickyNativeMenuOption<PickyMcpScope>] {
        allCases.map { PickyNativeMenuOption(value: $0, title: $0.title) }
    }
}

private struct PickyHubMcpServerRow: View {
    let server: PickyMcpServer
    let isBusy: Bool
    let isSigningIn: Bool
    let onScope: (PickyMcpScope) -> Void
    let onEnabled: (Bool) -> Void
    let onSignIn: () -> Void
    let onCancelSignIn: () -> Void
    let onSignOut: () -> Void
    let onShowTools: () -> Void
    /// nil from a daemon that does not list the entry's settings.
    let onEdit: (() -> Void)?
    let onRemove: () -> Void

    var body: some View {
        let presentation = PickyMcpServerRowPresentation(server: server, canEdit: onEdit != nil)
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
                HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                    Text(server.name)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .pickyHubSelectableText()
                    if presentation.showsStateBadge {
                        PickyHubMcpStateLabel(state: server.state, toolCount: server.tools.count)
                            .fixedSize()
                    }
                }
                .opacity(presentation.isDimmed ? PickyHubTheme.Control.disabledOpacity : 1)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                if isSigningIn {
                    PickyHubButton(title: "common.cancel", role: .secondary, action: onCancelSignIn)
                        .accessibilityLabel(Text(L10n.t("hub.connectors.action.accessibility", server.name, L10n.t("common.cancel"))))
                } else if presentation.showsSignInButton {
                    PickyHubButton(title: "settings.oauth.signIn", role: .primary, isEnabled: !isBusy, action: onSignIn)
                        .help(Text("hub.mcp.needsAuth"))
                }
                Toggle("hub.mcp.enabled", isOn: Binding(get: { server.enabled }, set: onEnabled))
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .disabled(isBusy)
                    .help(Text("hub.mcp.enabled.help"))
                    .accessibilityLabel(Text(L10n.t("hub.mcp.enabled.accessibility", server.name)))
                PickyHubEllipsisMenu(title: L10n.t("hub.mcp.row.more")) {
                    menu(presentation)
                }
                .disabled(isBusy)
            }

            HStack(spacing: PickyHubTheme.Spacing.related) {
                Text(presentation.runSummary)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .pickyHubSelectableText()
                Spacer(minLength: 0)
                if let scopeLabel = presentation.scopeLabel {
                    Text(scopeLabel)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize()
                }
            }
            .opacity(presentation.isDimmed ? PickyHubTheme.Control.disabledOpacity : 1)

            if isSigningIn {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.mcp.signingIn"))
            } else if let error = server.error, server.state != .connected {
                // The state badge already carries the warning icon, so the line is text only.
                PickyHubMcpErrorLine(error: .connection(error))
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(server.name))
        .accessibilityValue(Text(PickyHubMcpStateLabel.text(state: server.state, toolCount: server.tools.count)))
    }

    @ViewBuilder
    private func menu(_ presentation: PickyMcpServerRowPresentation) -> some View {
        ForEach(Array(presentation.menuItems.enumerated()), id: \.offset) { _, item in
            switch item {
            case .viewTools:
                Button(action: onShowTools) { Text("hub.mcp.tools.view") }
            case .scope:
                Menu("hub.mcp.scope.label") {
                    ForEach(PickyMcpScope.allCases) { scope in
                        Button { onScope(scope) } label: {
                            if scope == server.pickyScope {
                                Label(scope.title, systemImage: "checkmark")
                            } else {
                                Text(scope.title)
                            }
                        }
                    }
                }
            case .signOut:
                Button(action: onSignOut) { Text("hub.mcp.signOut") }
            case .edit:
                if let onEdit { Button(action: onEdit) { Text("hub.mcp.menu.edit") } }
            case .remove:
                Divider()
                Button(role: .destructive, action: onRemove) { Text("hub.mcp.menu.remove") }
            }
        }
    }
}

/// An error in plain words, with the original text behind "Details".
struct PickyHubMcpErrorLine: View {
    let error: PickyMcpErrorPresentation
    var showsIcon = false
    /// A link that opens the file the error is about.
    var openFile: (() -> Void)?
    @State private var showsDetails = false

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                if showsIcon {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .pickyFont(size: 11, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.danger)
                        .accessibilityHidden(true)
                }
                Text(error.summary)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                if let openFile {
                    PickyHubTextLink(title: "hub.mcp.configError.open", action: openFile)
                }
                if error.details != nil {
                    PickyHubTextLink(title: showsDetails ? "hub.mcp.details.hide" : "hub.mcp.details") { showsDetails.toggle() }
                }
                Spacer(minLength: 0)
            }
            if showsDetails, let details = error.details {
                PickyHubMcpCodeText(text: details)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Shown at the top of the list from the moment a request goes to the main agent until its proposal arrives.
private struct PickyHubMcpWaitingRow: View {
    let since: Date
    let onOpenConversation: () -> Void
    let onStop: () -> Void

    var body: some View {
        // Re-evaluated every few seconds so the row turns to the late wording without any event.
        TimelineView(.periodic(from: since, by: 10)) { context in
            let isLate = PickyHubMcpServersViewModel.WaitingStatus(since: since, now: context.date) == .late
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if isLate {
                    Image(systemName: "info.circle")
                        .pickyFont(size: 13, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .accessibilityHidden(true)
                } else {
                    ProgressView().controlSize(.small)
                }
                Text(LocalizedStringKey(isLate ? "hub.mcp.waiting.late" : "hub.mcp.flow.waiting.list"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(isLate ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                Spacer(minLength: PickyHubTheme.Spacing.related)
                PickyHubTextLink(title: "hub.mcp.waiting.openChat", action: onOpenConversation)
                PickyHubTextLink(title: "hub.mcp.waiting.stop", color: PickyHubTheme.Colors.textSecondary, action: onStop)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .pickyHubCard()
        }
    }
}

/// Connection state with an icon, so the state never relies on color alone.
struct PickyHubMcpStateLabel: View {
    let state: PickyMcpServer.State
    let toolCount: Int

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: icon)
                .pickyFont(size: 11, weight: .medium)
                .foregroundColor(color)
                .accessibilityHidden(true)
            Text(label)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
        }
        .accessibilityElement(children: .combine)
    }

    private var label: String { Self.text(state: state, toolCount: toolCount) }

    static func text(state: PickyMcpServer.State, toolCount: Int) -> String {
        switch state {
        case .connected: L10n.t("hub.mcp.state.connected", Int64(toolCount))
        case .connecting: L10n.t("hub.mcp.state.connecting")
        case .needsAuth: L10n.t("hub.mcp.state.needsAuth")
        case .failed: L10n.t("hub.mcp.state.failed")
        case .disconnected, .closed: L10n.t("hub.mcp.state.disconnected")
        case .disabled: L10n.t("hub.mcp.state.disabled")
        }
    }

    private var icon: String {
        switch state {
        case .connected: "checkmark.circle.fill"
        case .connecting: "arrow.triangle.2.circlepath"
        case .needsAuth: "person.badge.key"
        case .failed: "exclamationmark.triangle.fill"
        case .disconnected, .closed: "bolt.horizontal.circle"
        case .disabled: "pause.circle"
        }
    }

    private var color: Color {
        switch state {
        case .connected: PickyHubTheme.Colors.success
        case .needsAuth: PickyHubTheme.Colors.warning
        case .failed: PickyHubTheme.Colors.danger
        case .connecting, .disconnected, .closed, .disabled: PickyHubTheme.Colors.textTertiary
        }
    }
}

struct PickyHubMcpToolsDialog: View {
    let server: PickyMcpServer
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: server.transport, title: L10n.t("hub.mcp.tools.title", server.name), onClose: onClose)
            ScrollView {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    ForEach(server.tools, id: \.self) { tool in
                        Text(tool)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: .monospaced)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .pickyHubSelectableText()
            }
            .frame(maxHeight: 320)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }
}
