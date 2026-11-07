//
//  PickyHubConnectorsSection.swift
//  Picky
//
//  "Services" on the Hub Plugins page: one card each for Notion and Google
//  Workspace. The user presses Connect and signs in in the browser. Google asks
//  which items to use first and shows how the data is used before the browser
//  opens, because Google's user data policy requires that notice and an
//  explicit choice inside the app.
//

import AppKit
import SwiftUI

struct PickyHubConnectorsSection: View {
    @ObservedObject var model: PickyHubConnectorsViewModel
    /// The GitHub card's state. It sits in the same grid, but the Host keeps it apart from the daemon's connectors.
    @ObservedObject var github: PickyGithubConnectorStore
    /// The GitHub card's response styles and the editor it opens.
    @ObservedObject var githubStyles: PickyGithubResponseStyleStore
    /// The pull requests the Host follows, listed on the GitHub card, and how to open the Pickle of a row.
    var githubPullRequests: PickyGithubPullRequestStore?
    var pickleTitle: (String) -> String? = { _ in nil }
    var onOpenPickle: (String) -> Void = { _ in }
    /// Puts an example request in the main agent's conversation field. Nothing is sent.
    var onUseExample: (String) -> Void = { _ in }
    /// Starts the Pickle that sets Gmail up and returns its id. Nil hides the Pickle option (unit tests, renders).
    var startGmailSetupPickle: (() async throws -> String)? = nil
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text("hub.connectors.intro")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()

            if let loadError = model.loadError {
                PickyHubInlineStatus(
                    tone: .error,
                    message: L10n.t("hub.connectors.loadError", loadError).trimmingCharacters(in: .whitespaces),
                    actionTitle: "hub.plugins.feedback.retry"
                ) {
                    Task { await model.refresh() }
                }
            }

            if !model.hasLoaded, model.loadError == nil {
                PickyHubLoadingRow(message: "hub.connectors.loading")
            } else if model.hasLoaded {
                // GitHub does not depend on the daemon's connector list, so its card stays when that list failed to load.
                PickyHubConnectorCardGrid(
                    cards: model.loadError == nil || !model.connectors.isEmpty
                        ? PickyConnectorID.allCases.map { .init(id: $0, presentation: model.presentation(for: $0)) }
                        : [],
                    columnCount: columnCount,
                    onAction: perform,
                    onGmailConfirmation: { isOn in Task { await model.setGmailConfirmation(isOn) } },
                    onExample: onUseExample,
                    trailing: AnyView(PickyHubGithubCard(
                        store: github, styles: githubStyles, pullRequests: githubPullRequests, pickleTitle: pickleTitle, onOpenPickle: onOpenPickle,
                        onEditStyle: presentStyleEditor
                    ))
                )
            }

            PickyHubUnlistedServiceCard()
                .padding(.top, PickyHubTheme.Spacing.related)
        }
        .task {
            await model.revalidateIfNeeded()
        }
    }

    private var columnCount: Int {
        PickyHubGridPolicy.columnCount(
            for: contentWidth,
            maximum: 2,
            minimumCardWidth: PickyHubTheme.Layout.cardMinWidth * fontScale,
            spacing: PickyHubTheme.Spacing.field,
            itemCount: PickyConnectorID.allCases.count + 1 // the GitHub card
        )
    }

    private func perform(_ action: PickyConnectorCardPresentation.Action, for id: PickyConnectorID) {
        switch action {
        case .connect, .reconnect, .requestAgain:
            switch id {
            case .notion, .gmail:
                Task { await model.connect(id) }
            case .google:
                // A reconnect or a new request keeps what the user asked for last time.
                let requested = action == .connect ? [] : model.status(of: .google).requested
                presentGoogleDialog(selection: requested.isEmpty ? PickyGoogleService.defaultSelection : requested, connected: connectedGoogleServices())
            }
        case .cancel:
            Task { await model.cancelConnect(id) }
        case .viewTools:
            presentTools(for: id)
        case .changeServices:
            let granted = model.status(of: .google).granted
            presentGoogleDialog(selection: granted.isEmpty ? PickyGoogleService.defaultSelection : granted, connected: connectedGoogleServices())
        case .disconnect:
            presentDisconnectConfirmation(for: id)
        case .setUp:
            presentGmailSetup()
        case .changeClient:
            presentGmailSetup(startingWithManualSteps: true)
        case .openSetupPickle:
            if let pickleID = model.gmailSetupPickleID { onOpenPickle(pickleID) }
        }
    }

    /// Gmail's setup. A client that Google stopped accepting needs the manual steps redone, so that case opens on them;
    /// handing it to a Pickle is still one press away.
    private func presentGmailSetup(startingWithManualSteps: Bool = false) {
        let status = model.status(of: .gmail)
        modalHost.present(width: 500, accessibilityLabel: L10n.t("hub.connectors.gmail.setup.title")) {
            PickyHubGmailSetupDialog(
                startsWithManualSteps: startingWithManualSteps || status.needsReauthClientRejected,
                onCancel: { modalHost.dismiss() },
                onDelegate: {
                    modalHost.dismiss()
                    guard let startGmailSetupPickle else { return }
                    Task { await model.startGmailSetupPickle(startGmailSetupPickle) }
                },
                onSubmitFile: { text in await model.setGmailClient(fileText: text) },
                onConnect: {
                    modalHost.dismiss()
                    Task { await model.connect(.gmail) }
                }
            )
        }
    }

    /// The services Google allows right now. Empty unless the sign-in is live: an expired one has nothing left to give up.
    private func connectedGoogleServices() -> [PickyGoogleService] {
        Self.connectedGoogleServices(google: model.status(of: .google))
    }

    /// An older Workspace sign-in may still allow Gmail while the Workspace card no longer lists it. The daemon says so
    /// (`legacyGmailGrant`). Connecting again revokes that grant, so the dialog counts Gmail as connected too.
    static func connectedGoogleServices(google: PickyConnectorStatus) -> [PickyGoogleService] {
        guard google.state == .connected || google.state == .partial else { return [] }
        return google.granted + (google.legacyGmailGrant == true ? [.gmail] : [])
    }

    private func presentGoogleDialog(selection: [PickyGoogleService], connected: [PickyGoogleService] = []) {
        modalHost.present(width: 480, accessibilityLabel: L10n.t("hub.connectors.google.dialog.title")) {
            PickyHubGoogleConnectDialog(
                initialSelection: selection,
                connectedServices: connected,
                onCancel: { modalHost.dismiss() },
                onConfirm: { services in
                    modalHost.dismiss()
                    Task { await model.connect(.google, googleServices: services) }
                }
            )
        }
    }

    /// The editor of a response style (nil adds one), above the page like the Google dialog.
    private func presentStyleEditor(_ styleID: String?) {
        let store = githubStyles
        // Esc, the backdrop, the close button, and "취소" all end in `modalHost.dismiss()`, which asks the gate first: unsaved changes are
        // asked about once, and while the delete question is open Esc only folds it.
        let gate = PickyHubGithubStyleDialogGate()
        modalHost.present(
            width: 540,
            accessibilityLabel: L10n.t(styleID == nil ? "hub.github.styles.edit.titleNew" : "hub.github.styles.edit.title"),
            canDismiss: { gate.attemptClose() }
        ) {
            PickyHubGithubStyleDialog(store: store, styleID: styleID, gate: gate, onClose: { modalHost.dismiss() })
        }
    }

    private func presentTools(for id: PickyConnectorID) {
        switch id {
        case .notion:
            Task {
                guard let server = await model.notionServer() else { return }
                modalHost.present(width: 480, accessibilityLabel: L10n.t("hub.mcp.tools.title", server.name)) {
                    PickyHubMcpToolsDialog(server: server, onClose: { modalHost.dismiss() })
                }
            }
        case .google, .gmail:
            let services = id == .gmail ? [.gmail] : model.status(of: .google).granted.filter(PickyGoogleService.workspace.contains)
            modalHost.present(width: 480, accessibilityLabel: L10n.t("hub.mcp.tools.title", id.title)) {
                PickyHubGoogleToolsDialog(connector: id, services: services, onClose: { modalHost.dismiss() })
            }
        }
    }

    private static func disconnectMessageKey(_ id: PickyConnectorID) -> String {
        switch id {
        case .notion: "hub.connectors.disconnect.confirm.notion"
        case .google: "hub.connectors.disconnect.confirm.google"
        case .gmail: "hub.connectors.disconnect.confirm.gmail"
        }
    }

    private func presentDisconnectConfirmation(for id: PickyConnectorID) {
        let title = L10n.t("hub.connectors.disconnect.confirm.title", id.title)
        modalHost.present(width: 390, accessibilityLabel: title) {
            PickyHubConfirmDialog(
                title: title,
                message: L10n.t(Self.disconnectMessageKey(id)),
                confirmTitle: "hub.connectors.action.disconnect",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    Task { await model.disconnect(id) }
                }
            )
        }
    }
}

// MARK: - Cards

struct PickyHubConnectorCardGrid: View {
    struct Card: Identifiable {
        let id: PickyConnectorID
        let presentation: PickyConnectorCardPresentation
    }

    let cards: [Card]
    let columnCount: Int
    let onAction: (PickyConnectorCardPresentation.Action, PickyConnectorID) -> Void
    var onGmailConfirmation: (Bool) -> Void = { _ in }
    var onExample: (String) -> Void = { _ in }
    /// A card that is not one of the daemon's connectors, drawn after the others.
    var trailing: AnyView? = nil

    var body: some View {
        LazyVGrid(
            columns: Array(repeating: GridItem(.flexible(), spacing: PickyHubTheme.Spacing.field, alignment: .top), count: max(1, columnCount)),
            alignment: .leading,
            spacing: PickyHubTheme.Spacing.field
        ) {
            ForEach(cards) { card in
                PickyHubConnectorCard(
                    id: card.id,
                    presentation: card.presentation,
                    onAction: { onAction($0, card.id) },
                    onGmailConfirmation: onGmailConfirmation,
                    onExample: onExample
                )
            }
            if let trailing { trailing }
        }
    }
}

struct PickyHubConnectorCard: View {
    let id: PickyConnectorID
    let presentation: PickyConnectorCardPresentation
    let onAction: (PickyConnectorCardPresentation.Action) -> Void
    var onGmailConfirmation: (Bool) -> Void = { _ in }
    var onExample: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                Image(id.logoAssetName)
                    .renderingMode(.original)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 22, height: 22)
                    .frame(width: 34, height: 34)
                    .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).fill(Color.white))
                    .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).stroke(Color.black.opacity(0.12), lineWidth: 1))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: id.title)
                        .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    if let label = presentation.stateLabel {
                        PickyHubConnectorStateLabel(label: label)
                    } else {
                        Text(verbatim: presentation.meta ?? id.meta)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }
            Text(verbatim: id.summary)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, PickyHubTheme.Spacing.field)
            if let note = presentation.note {
                Text(verbatim: note)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, PickyHubTheme.Spacing.related)
            }
            if !presentation.services.isEmpty {
                PickyHubWrappingHStack(spacing: 6) {
                    ForEach(presentation.services) { PickyHubBadgePill(text: $0.title) }
                }
                .padding(.top, PickyHubTheme.Spacing.field)
            }
            if let examples = presentation.examples {
                PickyHubConnectorExamples(examples: examples, onSelect: onExample)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
            if let confirmsGmail = presentation.gmailConfirmation {
                gmailConfirmationRow(isOn: confirmsGmail)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
            if let status = presentation.statusLine {
                PickyHubInlineStatus(tone: status.tone, message: status.message)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
            Spacer(minLength: PickyHubTheme.Spacing.field)
            actions.padding(.top, PickyHubTheme.Spacing.field)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: id.title))
    }

    private func gmailConfirmationRow(isOn: Bool) -> some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: 2) {
                Text("hub.connectors.google.confirmGmail.title")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text("hub.connectors.google.confirmGmail.detail")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Toggle(L10n.t("hub.connectors.google.confirmGmail.title"), isOn: Binding(get: { isOn }, set: onGmailConfirmation))
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(PickyHubTheme.Colors.action)
                .disabled(!presentation.actionsEnabled)
        }
    }

    private var actions: some View {
        PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
            ForEach(presentation.actions, id: \.self) { action in
                button(for: action)
            }
        }
    }

    private func button(for action: PickyConnectorCardPresentation.Action) -> some View {
        PickyHubButton(
            title: Self.titleKey(action),
            role: Self.role(action),
            isBusy: action == .connect && presentation.isConnecting,
            isEnabled: action == .cancel || presentation.actionsEnabled,
            action: { onAction(action) }
        )
        .accessibilityLabel(Text(L10n.t("hub.connectors.action.accessibility", id.title, L10n.t(Self.titleKey(action)))))
    }

    private static func titleKey(_ action: PickyConnectorCardPresentation.Action) -> String {
        switch action {
        case .connect: "hub.connectors.action.connect"
        case .reconnect: "hub.connectors.action.reconnect"
        case .requestAgain: "hub.connectors.action.requestAgain"
        case .cancel: "common.cancel"
        case .viewTools: "hub.mcp.tools.view"
        case .changeServices: "hub.connectors.action.changeServices"
        case .disconnect: "hub.connectors.action.disconnect"
        case .setUp: "hub.connectors.gmail.action.setUp"
        case .changeClient: "hub.connectors.gmail.action.changeClient"
        case .openSetupPickle: "hub.connectors.gmail.action.openPickle"
        }
    }

    private static func role(_ action: PickyConnectorCardPresentation.Action) -> PickyHubButtonRole {
        switch action {
        case .connect, .reconnect, .requestAgain, .setUp: .primary
        case .cancel, .viewTools, .changeServices, .changeClient, .openSetupPickle: .secondary
        case .disconnect: .danger
        }
    }
}

/// Example requests under a card's summary. Connected, a row fills the main agent's conversation
/// field. Before that the rows are a dashed preview that says what connecting adds.
struct PickyHubConnectorExamples: View {
    let examples: PickyConnectorCardPresentation.Examples
    let onSelect: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(titleKey)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: 6) {
                ForEach(examples.prompts) { prompt in
                    if examples.isPressable {
                        PickyHubConnectorExampleButton(text: prompt.text) { onSelect(prompt.text) }
                    } else {
                        PickyHubConnectorExamplePreview(text: prompt.text)
                    }
                }
            }
            .padding(.top, DS.Spacing.space2)
        }
    }

    private var titleKey: LocalizedStringKey {
        switch examples.availability {
        case .usable: "hub.connectors.examples.title.connected"
        case .afterConnecting: "hub.connectors.examples.title.connect"
        case .afterReconnecting: "hub.connectors.examples.title.reconnect"
        }
    }
}

private struct PickyHubConnectorExampleRowLabel: View {
    let text: String
    let isPressable: Bool
    var isHighlighted = false

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "text.bubble")
                .pickyFont(size: 12, weight: .regular)
                .foregroundColor(isPressable ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            Text(verbatim: "“\(text)”")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(isPressable ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            if isPressable {
                Image(systemName: "arrow.up.right")
                    .pickyFont(size: 11, weight: .regular)
                    .foregroundColor(isHighlighted ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .fill(isPressable ? PickyHubTheme.Colors.surface : Color.clear)
        )
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .stroke(
                    isHighlighted ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.borderSoft,
                    style: StrokeStyle(lineWidth: 1, dash: isPressable ? [] : [3, 3])
                )
                .allowsHitTesting(false)
        )
        .contentShape(Rectangle())
    }
}

private struct PickyHubConnectorExampleButton: View {
    let text: String
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            PickyHubConnectorExampleRowLabel(text: text, isPressable: true, isHighlighted: isHovering)
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityLabel(Text(L10n.t("hub.connectors.examples.accessibility", text)))
        .accessibilityHint(Text("hub.connectors.examples.hint"))
    }
}

/// Not a control: it explains what connecting adds, so it takes no press, focus, or hover.
private struct PickyHubConnectorExamplePreview: View {
    let text: String

    var body: some View {
        PickyHubConnectorExampleRowLabel(text: text, isPressable: false)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(L10n.t("hub.connectors.examples.preview.accessibility", text)))
    }
}

/// Says where to add a service the list does not include. The one add button is in the MCP servers section below.
struct PickyHubUnlistedServiceCard: View {
    var body: some View {
        HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
            Image(systemName: "puzzlepiece.extension")
                .pickyFont(size: 16, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: 34, height: 34)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).fill(PickyHubTheme.Colors.surface))
                .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).stroke(PickyHubTheme.Colors.border, lineWidth: 1))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("hub.connectors.more.title")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text("hub.connectors.more.detail")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, PickyHubTheme.Spacing.cardInset)
        .padding(.vertical, PickyHubTheme.Spacing.field)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous)
                .stroke(PickyHubTheme.Colors.border, style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
                .allowsHitTesting(false)
        )
        .accessibilityElement(children: .contain)
    }
}

/// State with an icon and words, so the state never relies on color alone.
struct PickyHubConnectorStateLabel: View {
    let label: PickyConnectorCardPresentation.StateLabel

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: label.systemImage)
                .pickyFont(size: 11, weight: .medium)
                .foregroundColor(color)
                .accessibilityHidden(true)
            Text(verbatim: label.text)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: label.accessibilityText))
    }

    private var color: Color {
        switch label.tone {
        case .success: PickyHubTheme.Colors.success
        case .warning: PickyHubTheme.Colors.warning
        case .neutral: PickyHubTheme.Colors.textTertiary
        }
    }
}

// MARK: - Google dialogs

/// Which Google items to use, and how the data is used, before the browser opens.
struct PickyHubGoogleConnectDialog: View {
    let connectedServices: [PickyGoogleService]
    let onCancel: () -> Void
    let onConfirm: ([PickyGoogleService]) -> Void
    @State private var selection: Set<PickyGoogleService>

    private static let policyURL = URL(string: "https://developers.google.com/terms/api-services-user-data-policy")!

    /// Google keeps what an earlier sign-in allowed, so dropping a connected item ends the connection first. True then.
    static func dropsConnectedService(connected: [PickyGoogleService], selection: some Collection<PickyGoogleService>) -> Bool {
        let chosen = Set(selection)
        return connected.contains { !chosen.contains($0) }
    }

    enum Notice: Equatable {
        /// The user removes a Workspace item that is connected.
        case narrow
        /// Nothing is removed, but the sign-in still allows Gmail from an older build, which Picky revokes first.
        case legacyGmail

        var key: LocalizedStringKey {
            switch self {
            case .narrow: "hub.connectors.google.dialog.narrowNotice"
            case .legacyGmail: "hub.connectors.google.dialog.legacyGmailNotice"
            }
        }
    }

    /// Why connecting will end the current connection first, or nil when it will not. Removing an item wins: it is the user's choice.
    static func notice(connected: [PickyGoogleService], selection: some Collection<PickyGoogleService>) -> Notice? {
        let workspace = connected.filter(PickyGoogleService.workspace.contains)
        if dropsConnectedService(connected: workspace, selection: selection) { return .narrow }
        return connected.contains(.gmail) ? .legacyGmail : nil
    }

    init(
        initialSelection: [PickyGoogleService],
        connectedServices: [PickyGoogleService] = [],
        onCancel: @escaping () -> Void,
        onConfirm: @escaping ([PickyGoogleService]) -> Void
    ) {
        self.connectedServices = connectedServices
        self.onCancel = onCancel
        self.onConfirm = onConfirm
        _selection = State(initialValue: Set(initialSelection))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(title: L10n.t("hub.connectors.google.dialog.title"), onClose: onCancel)
            Text("hub.connectors.google.dialog.subtitle")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, DS.Spacing.space2)
            VStack(alignment: .leading, spacing: 12) {
                ForEach(PickyGoogleService.workspace) { service in
                    Toggle(isOn: binding(for: service)) {
                        PickyHubGoogleServiceRow(service: service)
                    }
                    .toggleStyle(PickyHubCheckboxToggleStyle())
                }
            }
            .padding(.top, PickyHubTheme.Spacing.field)
            if let notice = Self.notice(connected: connectedServices, selection: selection) {
                Text(notice.key)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
            dataUse
                .padding(.top, PickyHubTheme.Spacing.field)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.connectors.google.dialog.confirm", role: .primary, isEnabled: !selection.isEmpty) {
                    onConfirm(PickyGoogleService.workspace.filter(selection.contains))
                }
            }
            .padding(.top, PickyHubTheme.Spacing.field)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private var dataUse: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("hub.connectors.google.dataUse.title")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Text("hub.connectors.google.dataUse.body")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
                NSWorkspace.shared.open(Self.policyURL)
            } label: {
                Text("hub.connectors.google.dataUse.policy")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isLink)
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
    }

    private func binding(for service: PickyGoogleService) -> Binding<Bool> {
        Binding(
            get: { selection.contains(service) },
            set: { isOn in
                if isOn { selection.insert(service) } else { selection.remove(service) }
            }
        )
    }
}

private struct PickyHubGoogleServiceRow: View {
    let service: PickyGoogleService

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: service.title)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Text(verbatim: service.detail)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// A square check box that keeps the Toggle's VoiceOver and Space-key behavior.
struct PickyHubCheckboxToggleStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: configuration.isOn ? "checkmark.square.fill" : "square")
                    .pickyFont(size: 15, weight: .regular)
                    .foregroundColor(configuration.isOn ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
                configuration.label
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(configuration.isOn ? .isSelected : [])
    }
}

/// The names of the Google tools the allowed items enable, grouped by item.
struct PickyHubGoogleToolsDialog: View {
    var connector: PickyConnectorID = .google
    let services: [PickyGoogleService]
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("hub.mcp.tools.title", connector.title), onClose: onClose)
            ScrollView {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                    ForEach(services) { service in
                        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                            Text(verbatim: service.title)
                                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            ForEach(service.toolNames, id: \.self) { tool in
                                Text(verbatim: tool)
                                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: .monospaced)
                                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
                .pickyHubSelectableText()
            }
            // Tall enough for all three items' tools without scrolling.
            .frame(maxHeight: PickyHubTheme.Layout.tableViewportMaxHeight)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }
}
