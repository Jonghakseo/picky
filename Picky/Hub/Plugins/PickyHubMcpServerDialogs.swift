//
//  PickyHubMcpServerDialogs.swift
//  Picky
//
//  The MCP server add and edit dialogs. Adding starts with a request to the
//  main agent ("connect Sentry"); the agent's `manage_mcp_servers` tool returns
//  a proposal that the user reviews here, types any secrets into, and applies.
//  agentd then connects to the server and puts the old entry back when that
//  fails, and this dialog asks the agent once to fix it. Pasting JSON stays as
//  the second tab, and the edit dialog edits one entry as a form or as JSON.
//

import SwiftUI

// MARK: - Add

struct PickyHubMcpAddServerDialog: View {
    enum Tab: Hashable { case ask, manual }

    @ObservedObject var model: PickyHubMcpServersViewModel
    let onClose: () -> Void
    @State private var tab: Tab
    @State private var flow: PickyHubMcpProposalFlow.Phase?
    @State private var request = ""
    @State private var error: String?
    @State private var isSending = false
    /// A proposal that would not connect, handed to the paste form to fix by hand.
    @State private var manualSeed: PickyHubMcpManualSeed?

    init(model: PickyHubMcpServersViewModel, onClose: @escaping () -> Void) {
        self.model = model
        self.onClose = onClose
        _tab = State(initialValue: model.canAskAgent ? .ask : .manual)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("hub.mcp.add.title"), onClose: onClose)
            if let flow {
                PickyHubMcpProposalFlow(
                    model: model,
                    phase: flow,
                    request: request,
                    onAskAgain: { self.flow = nil },
                    onOpenManually: { proposal, json in
                        manualSeed = PickyHubMcpManualSeed(name: proposal.name, json: json)
                        tab = .manual
                        self.flow = nil
                    },
                    onClose: onClose
                )
            } else {
                if model.canAskAgent {
                    PickyHubMcpModeTabs(selection: $tab)
                }
                switch tab {
                case .ask: ask
                case .manual: PickyHubMcpManualAddForm(model: model, seed: manualSeed, onClose: onClose)
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private var ask: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text("hub.mcp.ask.label")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                PickyHubMcpRequestEditor(text: $request, placeholder: L10n.t("hub.mcp.ask.placeholder"), accessibilityLabel: L10n.t("hub.mcp.ask.label"))
                HStack(spacing: 6) {
                    ForEach(["Sentry", "Linear", "GitHub", "Figma"], id: \.self) { name in
                        PickyHubMcpExampleChip(title: name) { request = L10n.t("hub.mcp.ask.example", name) }
                    }
                }
            }
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.mcp.ask.hint"))
            if let error {
                PickyHubInlineStatus(tone: .error, message: error)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isSending, action: onClose)
                PickyHubButton(
                    title: "hub.mcp.ask.send",
                    role: .primary,
                    isBusy: isSending,
                    isEnabled: !request.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    action: send
                )
            }
        }
    }

    private func send() {
        let text = request.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        isSending = true
        error = nil
        let since = Date()
        Task {
            let failure = await model.ask(.add(text))
            isSending = false
            if let failure { error = failure } else { flow = .waiting(since: since, server: nil, fixing: nil) }
        }
    }
}

/// The JSON paste form the add dialog had before the agent tab.
/// The name and JSON a paste form opens with, when a proposal is handed over to be fixed by hand.
struct PickyHubMcpManualSeed: Equatable {
    let name: String
    let json: String
}

private struct PickyHubMcpManualAddForm: View {
    @ObservedObject var model: PickyHubMcpServersViewModel
    let onClose: () -> Void
    @State private var name: String
    @State private var json: String
    @State private var scope: PickyMcpScope = .all
    @State private var error: String?
    @State private var isAdding = false
    @FocusState private var isNameFocused: Bool

    init(model: PickyHubMcpServersViewModel, seed: PickyHubMcpManualSeed? = nil, onClose: @escaping () -> Void) {
        self.model = model
        self.onClose = onClose
        _name = State(initialValue: seed?.name ?? "")
        _json = State(initialValue: seed?.json ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubMcpField(title: "hub.mcp.add.name", hint: "hub.mcp.add.name.hint") {
                TextField("", text: $name, prompt: Text(verbatim: "sentry"))
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isNameFocused)
                    .accessibilityLabel(Text("hub.mcp.add.name"))
                    .pickyHubInputChrome(isFocused: isNameFocused)
            }
            PickyHubMcpField(title: "hub.mcp.add.config", hint: "hub.mcp.add.config.hint") {
                PickyHubMcpJSONEditor(text: $json, accessibilityLabel: L10n.t("hub.mcp.add.config"))
            }
            PickyHubMcpScopeRow(scope: $scope)
            if let error {
                PickyHubInlineStatus(tone: .error, message: error)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isAdding, action: onClose)
                PickyHubButton(title: "hub.mcp.add.confirm", role: .primary, isBusy: isAdding, action: submit)
            }
        }
    }

    private func submit() {
        switch PickyMcpServerDraft.parse(name: name, json: json) {
        case .failure(let parseError):
            error = message(for: parseError)
        case .success(let drafts):
            error = nil
            isAdding = true
            Task {
                let failure = await model.add(drafts, scope: scope)
                isAdding = false
                if let failure { error = failure } else { onClose() }
            }
        }
    }

    private func message(for error: PickyMcpServerDraft.ParseError) -> String {
        switch error {
        case .empty: L10n.t("hub.mcp.add.error.empty")
        case .invalidJSON: L10n.t("hub.mcp.add.error.json")
        case .missingName: L10n.t("hub.mcp.add.error.name")
        case .noServerConfig: L10n.t("hub.mcp.add.error.noServer")
        }
    }
}

// MARK: - Proposal flow

/// Waiting for the agent, reviewing its proposal, connecting, and the result. Shared by add, edit, and the list's review button.
struct PickyHubMcpProposalFlow: View {
    enum Phase: Equatable {
        /// A request went to the main agent at `since`. `fixing` is the connection error the agent was asked to fix.
        case waiting(since: Date, server: String?, fixing: String?)
        case review(proposalID: String, fixedError: String?)
        case applying(proposalID: String, name: String)
        case connected(name: String, toolCount: Int)
        /// Saved, but the browser sign-in did not finish.
        case needsSignIn(name: String)
    }

    @ObservedObject var model: PickyHubMcpServersViewModel
    @State var phase: Phase
    /// The user's words, echoed while waiting.
    var request: String = ""
    /// Back to the request field; nil where there is none (the list's review button).
    var onAskAgain: (() -> Void)?
    /// Opens the proposal as JSON to fix by hand, with the secrets typed so far filled in; nil where there is no such place.
    var onOpenManually: ((PickyMcpServerProposal, String) -> Void)?
    let onClose: () -> Void
    @State private var secrets: [String: String] = [:]
    @State private var scope: PickyMcpScope?
    @State private var showsJSON = false
    @State private var confirmsDiscard = false
    @State private var error: PickyMcpErrorPresentation?
    /// The automatic fix was used up (or there is no agent to ask), so the error is the user's to settle.
    @State private var offersManualFix = false
    /// The dialog asks the agent to fix a failed connection once; after that the user decides.
    @State private var askedForFix = false

    var body: some View {
        Group {
            switch phase {
            case .waiting(_, _, let fixing): waiting(fixing: fixing)
            case .review(let id, let fixedError): review(id: id, fixedError: fixedError)
            case .applying(_, let name): applying(name: name)
            case .connected(let name, let toolCount): connected(name: name, toolCount: toolCount)
            case .needsSignIn(let name): needsSignIn(name: name)
            }
        }
        .onAppear(perform: resolveWaiting)
        .onChange(of: model.proposals) { _, _ in resolveWaiting() }
    }

    private func resolveWaiting() {
        guard case .waiting(let since, let server, let fixing) = phase,
              let proposal = model.proposal(after: since, for: server) else { return }
        secrets = [:]
        phase = .review(proposalID: proposal.id, fixedError: fixing)
    }

    // MARK: Waiting

    private func waiting(fixing: String?) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            if let fixing {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.mcp.flow.fixing"))
                PickyHubMcpCodeText(text: fixing)
            } else if !request.isEmpty {
                Text(verbatim: "“\(request)”")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            PickyHubMcpSteps(steps: [
                .init(title: L10n.t("hub.mcp.flow.step.prepare"), detail: L10n.t("hub.mcp.flow.step.prepare.detail"), state: .running),
                .init(title: L10n.t("hub.mcp.flow.step.review"), state: .pending),
                .init(title: L10n.t("hub.mcp.flow.step.connect"), state: .pending),
            ])
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.mcp.flow.waiting.hint"))
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .primary, action: onClose)
            }
        }
    }

    // MARK: Review

    @ViewBuilder
    private func review(id: String, fixedError: String?) -> some View {
        if let proposal = model.proposal(id: id) {
            reviewContent(proposal, fixedError: fixedError)
        } else {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.mcp.flow.gone"))
                HStack {
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.close", role: .primary, action: onClose)
                }
            }
        }
    }

    private func reviewContent(_ proposal: PickyMcpServerProposal, fixedError: String?) -> some View {
        let presentation = PickyMcpServerProposalPresentation(proposal: proposal)
        let existing = model.servers.first { $0.name == proposal.name }
        let effectiveScope = scope ?? existing?.pickyScope ?? .all
        let needsSecret = proposal.kind == .add && proposal.secrets.contains { (secrets[$0.path] ?? "").trimmingCharacters(in: .whitespaces).isEmpty }
        return VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            if fixedError != nil {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.mcp.flow.fixed"))
            } else if error == nil, let failure = proposal.error {
                PickyHubInlineStatus(tone: .error, message: L10n.t("hub.mcp.flow.failedBefore", PickyMcpErrorPresentation.connection(failure).summary))
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(LocalizedStringKey(proposal.kind == .add ? "hub.mcp.review.title.add" : "hub.mcp.review.title.update"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text("hub.mcp.review.notSaved")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                PickyHubMcpSummaryBox {
                    PickyHubMcpSummaryRow(label: L10n.t("hub.mcp.review.name"), value: proposal.name)
                    // An update lists what changes below, which already says how it connects and to where.
                    if proposal.kind == .add {
                        PickyHubMcpSummaryRow(
                            label: L10n.t("hub.mcp.review.transport"),
                            value: L10n.t(presentation.isRemote
                                ? (presentation.usesBrowserSignIn ? "hub.mcp.review.transport.remoteSignIn" : "hub.mcp.review.transport.remote")
                                : "hub.mcp.review.transport.local"),
                            monospaced: false
                        )
                        PickyHubMcpSummaryRow(label: L10n.t(presentation.isRemote ? "hub.mcp.review.url" : "hub.mcp.review.command"), value: presentation.target)
                    }
                    if let source = proposal.source {
                        PickyHubMcpSummaryRow(label: L10n.t("hub.mcp.review.source"), value: source, monospaced: false)
                    }
                    if !proposal.summary.isEmpty {
                        Text(proposal.summary)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                    }
                    if !presentation.changeLines.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("hub.mcp.review.changes")
                                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            ForEach(presentation.changeLines, id: \.self) { line in
                                Text(verbatim: line)
                                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .pickyHubSelectableText()
                            }
                        }
                    }
                }
                PickyHubTextLink(title: showsJSON ? "hub.mcp.review.hideJSON" : "hub.mcp.review.showJSON") { showsJSON.toggle() }
                if showsJSON {
                    PickyHubMcpCodeText(text: proposal.configJson)
                    ForEach(presentation.changes) { change in
                        PickyHubMcpDiffRow(change: change)
                    }
                }
            }
            ForEach(proposal.secrets, id: \.path) { secret in
                PickyHubMcpSecretField(secret: secret, isUpdate: proposal.kind == .update, value: Binding(
                    get: { secrets[secret.path] ?? "" },
                    set: { secrets[secret.path] = $0 }
                ))
            }
            if presentation.usesBrowserSignIn, proposal.kind == .add {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.mcp.review.signInNote"))
            }
            PickyHubMcpScopeRow(scope: Binding(get: { effectiveScope }, set: { scope = $0 }))
            if let error {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    PickyHubMcpErrorLine(error: error, showsIcon: true)
                    if offersManualFix, let onOpenManually {
                        HStack(spacing: PickyHubTheme.Spacing.related) {
                            Text("hub.mcp.review.retryHint")
                                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            PickyHubTextLink(title: "hub.mcp.review.openManual") {
                                onOpenManually(proposal, PickyMcpServerProposalPresentation.manualJSON(for: proposal, typedSecrets: secrets))
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
            }
            reviewFooter(proposal, effectiveScope: effectiveScope, needsSecret: needsSecret)
        }
    }

    /// The same on every way in: discard at the left end (it asks first), ask-again where the request field exists, then connect.
    @ViewBuilder
    private func reviewFooter(_ proposal: PickyMcpServerProposal, effectiveScope: PickyMcpScope, needsSecret: Bool) -> some View {
        if confirmsDiscard {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Text("hub.mcp.proposal.dismiss.confirm")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary) { confirmsDiscard = false }
                PickyHubButton(title: "hub.mcp.proposal.dismiss", role: .danger) {
                    Task { await model.dismiss(proposal) }
                    onClose()
                }
            }
        } else {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubTextLink(title: "hub.mcp.proposal.dismiss") { confirmsDiscard = true }
                Spacer(minLength: 0)
                if let onAskAgain {
                    PickyHubButton(title: "hub.mcp.review.askAgain", role: .secondary, action: onAskAgain)
                }
                PickyHubButton(
                    title: proposal.kind == .add ? "hub.mcp.review.connect" : "hub.mcp.review.saveAndConnect",
                    role: .primary,
                    isEnabled: !needsSecret,
                    action: { apply(proposal, scope: effectiveScope) }
                )
            }
        }
    }

    private func apply(_ proposal: PickyMcpServerProposal, scope: PickyMcpScope) {
        error = nil
        offersManualFix = false
        phase = .applying(proposalID: proposal.id, name: proposal.name)
        let typed = secrets.filter { !$0.value.trimmingCharacters(in: .whitespaces).isEmpty }
        Task {
            switch await model.apply(proposal, secrets: typed, scope: scope) {
            case .connected(let name, let toolCount):
                phase = .connected(name: name, toolCount: toolCount)
            case .needsSignIn(let name, _):
                phase = .needsSignIn(name: name)
            case .failed(let message):
                await recover(proposal, message: message)
            }
        }
    }

    /// One automatic fix request per dialog; after that the error stays on the review for the user.
    private func recover(_ proposal: PickyMcpServerProposal, message: String) async {
        guard !askedForFix, model.canAskAgent else {
            error = .connection(message)
            offersManualFix = true
            phase = .review(proposalID: proposal.id, fixedError: nil)
            return
        }
        askedForFix = true
        let since = Date()
        if let failure = await model.ask(.fix(server: proposal.name, error: message)) {
            // Sending the request failed, which is not a connection error: show its own sentence.
            error = PickyMcpErrorPresentation(summary: failure, details: nil)
            phase = .review(proposalID: proposal.id, fixedError: nil)
        } else {
            phase = .waiting(since: since, server: proposal.name, fixing: message)
        }
    }

    // MARK: Applying and result

    private func applying(name: String) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubMcpSteps(steps: [
                .init(title: L10n.t("hub.mcp.flow.step.prepare"), state: .done),
                .init(title: L10n.t("hub.mcp.flow.step.review"), state: .done),
                .init(
                    title: L10n.t("hub.mcp.flow.step.connect"),
                    detail: model.signingInName == name ? L10n.t("hub.mcp.flow.signingIn") : L10n.t("hub.mcp.flow.connecting", name),
                    state: .running
                ),
            ])
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                if model.signingInName == name {
                    PickyHubButton(title: "common.cancel", role: .secondary, action: { Task { await model.cancelSignIn(name: name) } })
                }
                PickyHubButton(title: "common.close", role: .primary, action: onClose)
            }
        }
    }

    private func connected(name: String, toolCount: Int) -> some View {
        let server = model.servers.first { $0.name == name }
        let tools = server?.tools ?? []
        return VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(spacing: 10) {
                Image(systemName: "checkmark.circle.fill")
                    .pickyFont(size: 22, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.success)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(L10n.t("hub.mcp.flow.connected.title", name))
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(L10n.t("hub.mcp.flow.connected.detail", Int64(toolCount), (server?.pickyScope ?? .all).title))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            if !tools.isEmpty {
                PickyHubMcpSummaryBox {
                    Text(verbatim: tools.prefix(8).joined(separator: " · ") + (tools.count > 8 ? " " + L10n.t("hub.mcp.flow.connected.more", Int64(tools.count - 8)) : ""))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack {
                Spacer(minLength: 0)
                PickyHubButton(title: "hub.mcp.flow.done", role: .primary, action: onClose)
            }
        }
    }

    private func needsSignIn(name: String) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.mcp.flow.needsSignIn", name))
            if let error {
                PickyHubMcpErrorLine(error: error, showsIcon: true)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .secondary, action: onClose)
                if model.signingInName == name {
                    PickyHubButton(title: "common.cancel", role: .secondary, action: { Task { await model.cancelSignIn(name: name) } })
                } else {
                    PickyHubButton(title: "hub.mcp.flow.signInAgain", role: .primary, action: { signInAgain(name: name) })
                }
            }
        }
    }

    private func signInAgain(name: String) {
        error = nil
        Task {
            switch await model.signInAgain(name: name) {
            case .connected(let name, let toolCount):
                phase = .connected(name: name, toolCount: toolCount)
            case .needsSignIn(_, let message):
                error = message.map { PickyMcpErrorPresentation(summary: $0, details: nil) }
            case .failed(let message):
                error = PickyMcpErrorPresentation(summary: message, details: nil)
            }
        }
    }
}

/// Opened from a proposal card in the list.
struct PickyHubMcpProposalDialog: View {
    @ObservedObject var model: PickyHubMcpServersViewModel
    let proposal: PickyMcpServerProposal
    let onClose: () -> Void
    /// Set once the user chose to fix a proposal by hand.
    @State private var manual: (server: PickyMcpServer?, seed: PickyHubMcpManualSeed)?

    var body: some View {
        if let manual {
            if let server = manual.server {
                PickyHubMcpEditServerDialog(model: model, server: server, onClose: onClose, initialJSON: manual.seed.json)
            } else {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                    PickyHubModalHeader(title: L10n.t("hub.mcp.add.title"), onClose: onClose)
                    PickyHubMcpManualAddForm(model: model, seed: manual.seed, onClose: onClose)
                }
                .padding(PickyHubTheme.Spacing.cardInset)
            }
        } else {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                PickyHubModalHeader(
                    title: proposal.kind == .add ? L10n.t("hub.mcp.add.title") : L10n.t("hub.mcp.edit.title", proposal.name),
                    onClose: onClose
                )
                PickyHubMcpProposalFlow(
                    model: model,
                    phase: .review(proposalID: proposal.id, fixedError: nil),
                    onOpenManually: { proposal, json in
                        // An update is fixed in the entry's own edit dialog, an addition in the paste form.
                        let server = proposal.kind == .update ? model.servers.first { $0.name == proposal.name } : nil
                        manual = (server, PickyHubMcpManualSeed(name: proposal.name, json: json))
                    },
                    onClose: onClose
                )
            }
            .padding(PickyHubTheme.Spacing.cardInset)
        }
    }
}

// MARK: - Edit

struct PickyHubMcpEditServerDialog: View {
    @ObservedObject var model: PickyHubMcpServersViewModel
    let server: PickyMcpServer
    let onClose: () -> Void
    @State private var draft: PickyMcpServerEditorDraft?
    @State private var json: String
    @State private var showsJSON: Bool
    @State private var scope: PickyMcpScope
    @State private var request = ""
    @State private var flow: PickyHubMcpProposalFlow.Phase?
    @State private var error: String?
    @State private var isSaving = false
    @State private var isSending = false

    /// `initialJSON` opens the JSON editor with that text, for a proposal the user chose to fix by hand.
    init(model: PickyHubMcpServersViewModel, server: PickyMcpServer, onClose: @escaping () -> Void, initialJSON: String? = nil) {
        self.model = model
        self.server = server
        self.onClose = onClose
        let config = initialJSON ?? server.configJson ?? "{}"
        let draft = PickyMcpServerEditorDraft(configJson: config)
        _draft = State(initialValue: draft)
        _json = State(initialValue: config)
        _showsJSON = State(initialValue: draft == nil || initialJSON != nil)
        _scope = State(initialValue: server.pickyScope)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: meta, title: L10n.t("hub.mcp.edit.title", server.name), onClose: onClose)
            if let flow {
                PickyHubMcpProposalFlow(
                    model: model,
                    phase: flow,
                    request: request,
                    onAskAgain: { self.flow = nil },
                    onOpenManually: { _, text in
                        json = text
                        showsJSON = true
                        self.flow = nil
                    },
                    onClose: onClose
                )
            } else {
                if model.canAskAgent { askBar }
                if draft == nil {
                    // The entry did not parse when the dialog opened, so the form never had it.
                    PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.mcp.edit.invalidJSONNote"))
                }
                if showsJSON || draft == nil { jsonForm } else if let draft { form(draft) }
                PickyHubMcpScopeRow(scope: $scope)
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.mcp.edit.reconnectNote"))
                if let error {
                    PickyHubInlineStatus(tone: .error, message: error)
                }
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    PickyHubTextLink(title: showsJSON ? "hub.mcp.edit.showForm" : "hub.mcp.edit.showJSON", action: toggleJSON)
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isSaving, action: onClose)
                    PickyHubButton(title: "hub.mcp.edit.save", role: .primary, isBusy: isSaving, action: save)
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    /// `이 Mac에서 실행 · 연결됨 · 도구 26개`: how it runs and how it is doing; the form below shows the command.
    private var meta: String {
        let kind = L10n.t(draft?.transport == .http ? "hub.mcp.edit.meta.http" : "hub.mcp.edit.meta.stdio")
        return "\(kind) · \(PickyHubMcpStateLabel.text(state: server.state, toolCount: server.tools.count))"
    }

    private var askBar: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: "sparkles")
                .pickyFont(size: 12, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.action)
                .accessibilityHidden(true)
            TextField("", text: $request, prompt: Text("hub.mcp.edit.ask.placeholder"))
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityLabel(Text("hub.mcp.edit.ask.placeholder"))
                .onSubmit(sendRequest)
            PickyHubButton(
                title: "hub.mcp.edit.ask.send",
                role: .secondary,
                isBusy: isSending,
                isEnabled: !request.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                action: sendRequest
            )
        }
        .padding(.leading, PickyHubTheme.Control.horizontalInset)
        .padding(.vertical, DS.Spacing.space1)
        .padding(.trailing, DS.Spacing.space1)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
    }

    @ViewBuilder
    private func form(_ draft: PickyMcpServerEditorDraft) -> some View {
        let binding = Binding<PickyMcpServerEditorDraft>(get: { self.draft ?? draft }, set: { self.draft = $0 })
        switch draft.transport {
        case .stdio:
            PickyHubMcpField(title: "hub.mcp.edit.command") {
                PickyHubMcpTextField(text: binding.command, accessibilityLabel: L10n.t("hub.mcp.edit.command"))
            }
            PickyHubMcpField(title: "hub.mcp.edit.args", hint: "hub.mcp.edit.args.hint") {
                PickyHubMcpJSONEditor(text: binding.argsText, accessibilityLabel: L10n.t("hub.mcp.edit.args"), minHeight: 72)
            }
            PickyHubMcpField(title: "hub.mcp.edit.env", hint: "hub.mcp.edit.secret.hint") {
                PickyHubMcpPairsEditor(pairs: binding.env, addTitle: "hub.mcp.edit.env.add")
            }
        case .http:
            PickyHubMcpField(title: "hub.mcp.edit.url") {
                PickyHubMcpTextField(text: binding.url, accessibilityLabel: L10n.t("hub.mcp.edit.url"))
            }
            PickyHubMcpField(title: "hub.mcp.edit.headers", hint: "hub.mcp.edit.headers.hint") {
                PickyHubMcpPairsEditor(pairs: binding.headers, addTitle: "hub.mcp.edit.headers.add")
            }
        }
    }

    private var jsonForm: some View {
        PickyHubMcpField(title: "hub.mcp.edit.json", hint: "hub.mcp.edit.json.hint") {
            PickyHubMcpJSONEditor(text: $json, accessibilityLabel: L10n.t("hub.mcp.edit.json"))
        }
    }

    private func toggleJSON() {
        error = nil
        if showsJSON {
            guard let parsed = PickyMcpServerEditorDraft(configJson: json) else {
                error = L10n.t("hub.mcp.add.error.json")
                return
            }
            draft = parsed
            showsJSON = false
        } else {
            if let draft { json = draft.configJson }
            showsJSON = true
        }
    }

    private func save() {
        let text = showsJSON || draft == nil ? json : (draft?.configJson ?? json)
        error = nil
        isSaving = true
        Task {
            let failure = await model.saveConfig(text, scope: scope, for: server)
            isSaving = false
            if let failure { error = failure } else { onClose() }
        }
    }

    private func sendRequest() {
        let text = request.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isSending else { return }
        isSending = true
        error = nil
        let since = Date()
        Task {
            let failure = await model.ask(.edit(server: server.name, request: text))
            isSending = false
            if let failure { error = failure } else { flow = .waiting(since: since, server: server.name, fixing: nil) }
        }
    }
}

// MARK: - List card for a proposal

struct PickyHubMcpProposalRow: View {
    let proposal: PickyMcpServerProposal
    let onDismiss: () -> Void
    let onReview: () -> Void

    var body: some View {
        let presentation = PickyMcpServerProposalPresentation(proposal: proposal)
        let isFailed = presentation.badge == .failed
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
                HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                    Text(proposal.name)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    HStack(spacing: 4) {
                        Image(systemName: isFailed ? "exclamationmark.triangle.fill" : "sparkles")
                            .pickyFont(size: 11, weight: .medium)
                            .foregroundColor(isFailed ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.action)
                            .accessibilityHidden(true)
                        Text(LocalizedStringKey(presentation.badge.titleKey))
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    }
                    .fixedSize()
                    .accessibilityElement(children: .combine)
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                PickyHubButton(title: "hub.mcp.proposal.dismiss", role: .secondary, action: onDismiss)
                PickyHubButton(title: "hub.mcp.proposal.review", role: .primary, action: onReview)
            }
            Text(presentation.target)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .lineLimit(1)
                .truncationMode(.middle)
            if let failure = proposal.error {
                Text(PickyMcpErrorPresentation.connection(failure).summary)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.actionTint, border: PickyHubTheme.Colors.action.opacity(0.5))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(proposal.name))
    }
}

// MARK: - Pieces

private struct PickyHubMcpModeTabs: View {
    @Binding var selection: PickyHubMcpAddServerDialog.Tab

    var body: some View {
        HStack(spacing: 2) {
            tab(.ask, title: "hub.mcp.tab.ask", symbol: "sparkles")
            tab(.manual, title: "hub.mcp.tab.manual", symbol: "curlybraces")
        }
        .padding(3) // design-token-exception: segmented-control track inset, sized so the selected tab sits 3pt inside the track radius
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control + 2, style: .continuous).fill(PickyHubTheme.Colors.navHighlight))
        .fixedSize()
        .accessibilityElement(children: .contain)
    }

    private func tab(_ value: PickyHubMcpAddServerDialog.Tab, title: LocalizedStringKey, symbol: String) -> some View {
        let isSelected = selection == value
        return Button { selection = value } label: {
            HStack(spacing: 5) {
                Image(systemName: symbol).pickyFont(size: 11, weight: .medium).accessibilityHidden(true)
                Text(title).pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: isSelected ? .semibold : .medium)
            }
            .foregroundColor(isSelected ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, DS.Spacing.space3)
            .frame(height: 26)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isSelected ? PickyHubTheme.Colors.modal : Color.clear)
                    .shadow(color: isSelected ? PickyHubTheme.Shadow.subtleColor : .clear, radius: 3, y: 1) // design-token-exception: selected segment lift inside the tab track; the card shadow token is too large for a 26pt segment
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}

private struct PickyHubMcpExampleChip: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .padding(.horizontal, 10) // design-token-exception: example chip text inset matching the 24pt capsule height
                .frame(height: 24)
                .background(Capsule().fill(PickyHubTheme.Colors.surface))
                .overlay(Capsule().stroke(PickyHubTheme.Colors.border, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(PickyHubPressStyle())
    }
}

struct PickyHubMcpField<Content: View>: View {
    let title: LocalizedStringKey
    var hint: LocalizedStringKey?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            content
            if let hint {
                Text(hint)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

private struct PickyHubMcpTextField: View {
    @Binding var text: String
    var placeholder: String = ""
    let accessibilityLabel: String
    var secure = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Group {
            if secure {
                SecureField("", text: $text, prompt: Text(verbatim: placeholder))
            } else {
                TextField("", text: $text, prompt: Text(verbatim: placeholder))
            }
        }
        .textFieldStyle(.plain)
        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: secure ? .default : .monospaced)
        .foregroundColor(PickyHubTheme.Colors.textPrimary)
        .focused($isFocused)
        .accessibilityLabel(Text(verbatim: accessibilityLabel))
        .pickyHubInputChrome(isFocused: isFocused)
    }
}

private struct PickyHubMcpJSONEditor: View {
    @Binding var text: String
    let accessibilityLabel: String
    var minHeight: CGFloat = 150

    var body: some View {
        TextEditor(text: $text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
            .scrollContentBackground(.hidden)
            .autocorrectionDisabled()
            .padding(PickyHubTheme.Spacing.related)
            .frame(minHeight: minHeight, maxHeight: 240)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
            .accessibilityLabel(Text(verbatim: accessibilityLabel))
    }
}

private struct PickyHubMcpRequestEditor: View {
    @Binding var text: String
    let placeholder: String
    let accessibilityLabel: String

    var body: some View {
        ZStack(alignment: .topLeading) {
            TextEditor(text: $text)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .scrollContentBackground(.hidden)
                .accessibilityLabel(Text(verbatim: accessibilityLabel))
            if text.isEmpty {
                Text(verbatim: placeholder)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .padding(.leading, 5) // design-token-exception: aligns the placeholder with TextEditor's built-in 5pt line fragment padding
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .padding(PickyHubTheme.Spacing.related)
        .frame(minHeight: 84, maxHeight: 160)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
    }
}

/// Key and value rows for `env` or `headers`. A stored secret shows as an empty field that keeps it.
private struct PickyHubMcpPairsEditor: View {
    @Binding var pairs: [PickyMcpServerEditorDraft.Pair]
    let addTitle: PickyL10nKey

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach($pairs) { $pair in
                HStack(spacing: 6) {
                    PickyHubMcpTextField(text: $pair.key, accessibilityLabel: L10n.t("hub.mcp.edit.pair.key"))
                        .frame(width: 200)
                    PickyHubMcpTextField(
                        text: $pair.value,
                        placeholder: pair.keepsStoredSecret ? L10n.t("hub.mcp.edit.secret.kept") : "",
                        accessibilityLabel: L10n.t("hub.mcp.edit.pair.value", pair.key),
                        secure: pair.keepsStoredSecret
                    )
                    Button {
                        pairs.removeAll { $0.id == pair.id }
                    } label: {
                        Image(systemName: "minus.circle")
                            .pickyFont(size: 13, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .frame(width: 24, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(Text(L10n.t("hub.mcp.edit.pair.remove", pair.key)))
                    .accessibilityLabel(Text(L10n.t("hub.mcp.edit.pair.remove", pair.key)))
                }
            }
            PickyHubTextLink(title: addTitle) {
                pairs.append(.init(key: "", value: ""))
            }
        }
    }
}

private struct PickyHubMcpSecretField: View {
    let secret: PickyMcpServerProposal.Secret
    let isUpdate: Bool
    @Binding var value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "key.fill")
                    .pickyFont(size: 11, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.warning)
                    .accessibilityHidden(true)
                Text(verbatim: secret.key)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(LocalizedStringKey(isUpdate ? "hub.mcp.secret.optional" : "hub.mcp.secret.required"))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            PickyHubMcpTextField(
                text: $value,
                placeholder: isUpdate ? L10n.t("hub.mcp.edit.secret.kept") : "",
                accessibilityLabel: secret.key,
                secure: true
            )
            Text(secret.hint.map { L10n.t("hub.mcp.secret.hintWithNote", $0) } ?? L10n.t("hub.mcp.secret.note"))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
        }
    }
}

private struct PickyHubMcpScopeRow: View {
    @Binding var scope: PickyMcpScope

    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Text("hub.mcp.scope.label")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            PickyHubMenuPicker(title: L10n.t("hub.mcp.scope.label"), selection: $scope, options: PickyMcpScope.menuOptions)
                .fixedSize()
        }
    }
}

private struct PickyHubMcpSummaryBox<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .padding(14) // design-token-exception: summary box inset between the dialog's compact rows and card padding
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
    }
}

private struct PickyHubMcpSummaryRow: View {
    let label: String
    let value: String
    var monospaced = true

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: label)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 64, alignment: .leading)
            Text(verbatim: value)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: monospaced ? .monospaced : .default)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct PickyHubMcpDiffRow: View {
    let change: PickyMcpServerProposalPresentation.Change

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: change.field)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            line("−", change.before ?? L10n.t("hub.mcp.review.none"), tint: PickyHubTheme.Colors.danger, fill: PickyHubTheme.Colors.dangerTint)
            line("+", change.after ?? L10n.t("hub.mcp.review.none"), tint: PickyHubTheme.Colors.success, fill: PickyHubTheme.Colors.successBackground.opacity(0.6))
        }
        .accessibilityElement(children: .combine)
    }

    private func line(_ sign: String, _ text: String, tint: Color, fill: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: sign).foregroundColor(tint)
            Text(verbatim: text)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, DS.Spacing.space1)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).fill(fill))
    }
}

struct PickyHubMcpCodeText: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(PickyHubTheme.Spacing.related + 2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
            .pickyHubSelectableText()
    }
}

private struct PickyHubMcpSteps: View {
    struct Step {
        enum State { case done, running, pending }
        let title: String
        var detail: String?
        let state: State
    }

    let steps: [Step]

    var body: some View {
        PickyHubMcpSummaryBox {
            ForEach(steps.indices, id: \.self) { index in
                let step = steps[index]
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Group {
                        switch step.state {
                        case .done: Image(systemName: "checkmark.circle.fill").foregroundColor(PickyHubTheme.Colors.success)
                        case .running: ProgressView().controlSize(.mini)
                        case .pending: Image(systemName: "circle").foregroundColor(PickyHubTheme.Colors.muted)
                        }
                    }
                    .pickyFont(size: 12, weight: .medium)
                    .frame(width: 14)
                    .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: step.title)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: step.state == .running ? .semibold : .regular)
                            .foregroundColor(step.state == .pending ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                        if let detail = step.detail {
                            Text(verbatim: detail)
                                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}
