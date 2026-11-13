//
//  PickyHubVaultDetailDialog.swift
//  Picky
//
//  One Vault item opened: where its token goes, who may use it and how, the permissions Pickles were given until they end, the
//  latest uses, and the way to replace the value, edit the settings, or delete it. Changes to who may use it and how take effect at
//  once (the list does the same); the value and the settings have their own Save, because a half-typed token or host must not
//  reach the Keychain or the Host.
//

import SwiftUI

struct PickyHubVaultDetailDialog: View {
    @ObservedObject var store: PickyVaultStore
    let itemID: String
    let onClose: () -> Void

    private enum Mode { case view, edit }

    @State private var mode = Mode.view
    @State private var form = PickyVaultFormValues()
    @State private var issue: PickyVaultFormIssue?
    @State private var notice: Notice?
    @State private var isSaving = false
    @State private var nameTaken = false
    @State private var isReplacingValue = false
    @State private var newValue = ""
    @State private var uses: [PickyVaultUse]?
    @State private var usesFailed = false
    @State private var showsAllUses = false
    @State private var confirmsDelete = false
    @State private var isDeleting = false

    /// A line under the sections: what the last change did.
    private struct Notice: Equatable {
        enum Kind { case error, success }
        let kind: Kind
        let message: String
    }

    private static let recentUseCount = 5

    /// `preloadedUses`: uses to show before the Host's answer arrives (a render of the dialog with its log filled in).
    init(store: PickyVaultStore, itemID: String, onClose: @escaping () -> Void, preloadedUses: [PickyVaultUse]? = nil) {
        self.store = store
        self.itemID = itemID
        self.onClose = onClose
        _uses = State(initialValue: preloadedUses)
    }

    var body: some View {
        Group {
            if let item = store.item(id: itemID) {
                switch mode {
                case .view: content(item)
                case .edit: editForm(item)
                }
            } else {
                gone
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    // MARK: - View

    private func content(_ item: PickyVaultItem) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: L10n.t("vault.detail.meta"), title: item.name, onClose: onClose)
            summary(item)
            PickyHubSettingsRowDivider()
            agentUse(item)
            let grants = store.grants(for: item.id)
            if !grants.isEmpty {
                PickyHubSettingsRowDivider()
                grantsSection(grants)
            }
            PickyHubSettingsRowDivider()
            usesSection
            if let notice {
                PickyHubInlineStatus(tone: notice.kind == .error ? .error : .success, message: notice.message)
            }
            footer(item)
        }
        .task(id: item.lastUsedAt) { await loadUses() }
        .onAppear { store.refreshValuePresence() }
    }

    private func summary(_ item: PickyVaultItem) -> some View {
        PickyHubVaultSummaryBox {
            valueRow
            PickyHubVaultSummaryRow(label: L10n.t("vault.detail.hosts"), value: item.target.hosts.joined(separator: ", ")) {
                PickyHubTextLink(title: "vault.detail.edit") { startEditing(item) }
            }
            PickyHubVaultSummaryRow(label: L10n.t("vault.detail.attach"), value: PickyVaultListPresentation.attachText(item.target))
            PickyHubVaultSummaryRow(label: L10n.t("vault.detail.requests"), value: PickyVaultListPresentation.allowedRequestsText(item.target), monospaced: false)
        }
    }

    /// The token row: dots, and "Replace". Replacing opens a field in its place; the old value stays until the new one is saved.
    /// An item whose value this Mac does not hold (added from another Mac, or lost from the Keychain) says so instead of the
    /// dots, and offers to add the value: until then no agent can use it. Only the presence is known here, never the value.
    @ViewBuilder
    private var valueRow: some View {
        if isReplacingValue {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: L10n.t("vault.detail.token"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                PickyHubVaultSecretField(text: $newValue, placeholder: L10n.t("vault.field.token.placeholder"), accessibilityLabel: L10n.t("vault.detail.token.new"))
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.cancel", role: .secondary) { stopReplacingValue() }
                    PickyHubButton(title: "vault.detail.token.save", role: .primary, isEnabled: !newValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, action: saveValue)
                }
            }
        } else if store.itemsWithoutValue.contains(itemID) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                PickyHubVaultSummaryRow(label: L10n.t("vault.detail.token"), value: L10n.t("vault.detail.token.missing"), monospaced: false, valueColor: PickyHubTheme.Colors.warning) {
                    PickyHubTextLink(title: "vault.detail.token.add") {
                        notice = nil
                        isReplacingValue = true
                    }
                }
                Text(verbatim: L10n.t("vault.detail.token.missing.detail"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            PickyHubVaultSummaryRow(label: L10n.t("vault.detail.token"), value: String(repeating: "•", count: 24), monospaced: true) {
                PickyHubTextLink(title: "vault.detail.token.replace") {
                    notice = nil
                    isReplacingValue = true
                }
            }
        }
    }

    // MARK: Who may use it

    private func agentUse(_ item: PickyVaultItem) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack {
                PickyHubVaultSectionTitle(title: L10n.t("vault.agentUse.title"))
                Spacer(minLength: 0)
                Toggle(L10n.t("vault.agentUse.title"), isOn: Binding(get: { item.enabled }, set: { update(PickyVaultItemPatch(enabled: $0)) }))
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .tint(PickyHubTheme.Colors.action)
            }
            if item.enabled {
                HStack(spacing: 12) { // design-token-exception: label column gap of the proposal's agent-use block
                    Text(verbatim: L10n.t("vault.subject.label"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .frame(width: 96, alignment: .leading) // design-token-exception: label column of the proposal's agent-use block
                    PickyHubVaultSegmentedControl(
                        options: PickyVaultSubjectChoice.allCases.map { .init(value: $0, title: $0.title) },
                        selection: Binding(get: { PickyVaultSubjectChoice(subject: item.subject) }, set: { update(PickyVaultItemPatch(subject: $0.subject)) }),
                        accessibilityLabel: L10n.t("vault.subject.label")
                    )
                    Spacer(minLength: 0)
                }
                HStack(alignment: .top, spacing: 12) { // design-token-exception: label column gap of the proposal's agent-use block
                    Text(verbatim: L10n.t("vault.approval.label"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .frame(width: 96, alignment: .leading) // design-token-exception: label column of the proposal's agent-use block
                        .padding(.top, 1) // design-token-exception: aligns the label with the first radio's title
                    approvalChoices(item)
                }
            } else {
                Text(verbatim: L10n.t("vault.agentUse.off"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
    }

    private enum ApprovalKind { case direct, notify, ask }

    private func kind(of item: PickyVaultItem) -> ApprovalKind {
        switch PickyVaultApprovalChoice(item: item) {
        case .direct: .direct
        case .notify: .notify
        case .ask, .askThenDeny: .ask
        }
    }

    private func approvalChoices(_ item: PickyVaultItem) -> some View {
        let current = kind(of: item)
        return VStack(alignment: .leading, spacing: 12) { // design-token-exception: gap between the radio rows of the proposal's agent-use block
            PickyHubVaultApprovalRadio(
                title: L10n.t("vault.approval.direct"),
                detail: L10n.t("vault.approval.direct.detail"),
                isSelected: current == .direct
            ) {
                if current != .direct { update(PickyVaultApprovalChoice.direct.patch) }
            }
            PickyHubVaultApprovalRadio(
                title: L10n.t("vault.approval.notify.title"),
                detail: L10n.t("vault.approval.notify.detail"),
                isSelected: current == .notify
            ) {
                if current != .notify { update(PickyVaultApprovalChoice.notify(seconds: item.notifySeconds).patch) }
            } accessory: {
                PickyHubMenuPicker(
                    title: L10n.t("vault.approval.notify.title"),
                    selection: Binding(get: { item.notifySeconds }, set: { update(PickyVaultApprovalChoice.notify(seconds: $0).patch) }),
                    options: notifyOptions(item)
                )
                .fixedSize()
            }
            PickyHubVaultApprovalRadio(
                title: L10n.t("vault.approval.ask"),
                detail: L10n.t("vault.approval.ask.detail"),
                isSelected: current == .ask
            ) {
                if current != .ask { update(PickyVaultApprovalChoice.ask.patch) }
            } accessory: {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Text(verbatim: L10n.t("vault.approval.ask.noAnswer"))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    PickyHubMenuPicker(
                        title: L10n.t("vault.approval.ask.noAnswer"),
                        selection: Binding(
                            get: { item.askTimeoutSeconds },
                            set: { update($0.map { PickyVaultApprovalChoice.askThenDeny(seconds: $0).patch } ?? PickyVaultApprovalChoice.ask.patch) }
                        ),
                        options: askTimeoutOptions(item)
                    )
                    .fixedSize()
                }
            }
        }
    }

    private func notifyOptions(_ item: PickyVaultItem) -> [PickyNativeMenuOption<Int>] {
        let seconds = Set(PickyVaultApprovalChoice.notifySecondsOptions + [item.notifySeconds]).sorted()
        return seconds.map { PickyNativeMenuOption(value: $0, title: L10n.t("vault.approval.notify.after", PickyVaultDuration.text($0))) }
    }

    private func askTimeoutOptions(_ item: PickyVaultItem) -> [PickyNativeMenuOption<Int?>] {
        var seconds = PickyVaultApprovalChoice.denySecondsOptions
        if let current = item.askTimeoutSeconds, !seconds.contains(current) { seconds = (seconds + [current]).sorted() }
        return [PickyNativeMenuOption<Int?>(value: nil, title: L10n.t("vault.approval.ask.waitForever"))]
            + seconds.map { PickyNativeMenuOption<Int?>(value: $0, title: L10n.t("vault.approval.ask.denyAfter", PickyVaultDuration.text($0))) }
    }

    // MARK: Remembered permissions

    private func grantsSection(_ grants: [PickyVaultGrant]) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            PickyHubVaultSectionTitle(title: L10n.t("vault.grants.title"))
            Text(verbatim: L10n.t("vault.grants.detail"))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(grants) { grant in
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Text(verbatim: PickyVaultRequesterText.name(PickyVaultRequester(kind: .pickle, sessionId: grant.sessionId, label: grant.sessionLabel)))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    PickyHubTextLink(title: "vault.grants.revoke") { revoke(grant) }
                }
            }
        }
    }

    // MARK: Uses

    private var usesSection: some View {
        VStack(alignment: .leading, spacing: 12) { // design-token-exception: row gap of the proposal's log block
            HStack {
                PickyHubVaultSectionTitle(title: L10n.t("vault.uses.title"))
                Spacer(minLength: 0)
                if let uses, uses.count > Self.recentUseCount {
                    PickyHubTextLink(title: showsAllUses ? "vault.uses.showRecent" : "vault.uses.showAll") { showsAllUses.toggle() }
                }
            }
            if let uses {
                if uses.isEmpty {
                    Text(verbatim: L10n.t("vault.uses.empty"))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                } else {
                    ForEach(showsAllUses ? uses : Array(uses.prefix(Self.recentUseCount))) { use in
                        PickyHubVaultUseRow(row: PickyVaultUsePresentation.row(use))
                    }
                }
            } else if usesFailed {
                Text(verbatim: L10n.t("vault.uses.failed"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            } else {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    ProgressView().controlSize(.small)
                    Text(verbatim: L10n.t("vault.uses.loading"))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
        }
    }

    private func loadUses() async {
        do {
            uses = try await store.listUses(itemID: itemID, limit: 50)
            usesFailed = false
        } catch {
            if uses == nil { usesFailed = true }
        }
    }

    // MARK: Footer

    @ViewBuilder
    private func footer(_ item: PickyVaultItem) -> some View {
        if confirmsDelete {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: L10n.t("vault.delete.confirm.title", item.name))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: L10n.t("vault.delete.confirm.message"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isDeleting) { confirmsDelete = false }
                    PickyHubButton(title: "vault.delete.confirm.action", role: .danger, isBusy: isDeleting) { delete(item) }
                }
            }
        } else {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "vault.delete.action", role: .danger) {
                    notice = nil
                    confirmsDelete = true
                }
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .secondary, action: onClose)
            }
        }
    }

    // MARK: - Edit

    private func startEditing(_ item: PickyVaultItem) {
        form = PickyVaultFormValues(item: item)
        issue = nil
        notice = nil
        mode = .edit
    }

    private func editForm(_ item: PickyVaultItem) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: item.name, title: L10n.t("vault.edit.title"), onClose: onClose)
            PickyHubVaultField(title: L10n.t("vault.field.name")) {
                PickyHubVaultTextField(
                    text: $form.name,
                    placeholder: "Linear API",
                    accessibilityLabel: L10n.t("vault.field.name"),
                    isInvalid: issue == .nameMissing || issue == .nameTooLong || nameTaken
                )
            }
            PickyHubVaultTargetFields(values: $form, issue: issue)
            if let message = issue?.message ?? notice?.message {
                PickyHubInlineStatus(tone: .error, message: message)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isSaving) {
                    notice = nil
                    mode = .view
                }
                PickyHubButton(title: "vault.edit.save", role: .primary, isBusy: isSaving) { saveEdit(item) }
            }
        }
        .onChange(of: form) { _, _ in
            issue = nil
            notice = nil
            nameTaken = false
        }
    }

    private func saveEdit(_ item: PickyVaultItem) {
        switch form.patch(from: item) {
        case .failure(let found):
            issue = found
        case .success(let patch):
            guard !patch.isEmpty else {
                mode = .view
                return
            }
            isSaving = true
            Task { @MainActor in
                defer { isSaving = false }
                do {
                    try await store.update(item.id, patch: patch)
                    notice = nil
                    mode = .view
                } catch {
                    notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
                    if case PickyVaultStoreError.refused(let code, _) = error, code == PickyVaultErrorCode.nameTaken { nameTaken = true }
                }
            }
        }
    }

    // MARK: - Changes

    /// Applies a change to who may use the item and how. The item shows it at once; a refusal puts the old one back and says so.
    private func update(_ patch: PickyVaultItemPatch) {
        notice = nil
        Task { @MainActor in
            do {
                try await store.update(itemID, patch: patch)
            } catch {
                notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
            }
        }
    }

    private func saveValue() {
        let wasMissing = store.itemsWithoutValue.contains(itemID)
        do {
            try store.replaceValue(of: itemID, with: newValue)
            stopReplacingValue()
            notice = Notice(kind: .success, message: L10n.t(wasMissing ? "vault.detail.token.added" : "vault.detail.token.replaced"))
        } catch {
            notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
        }
    }

    private func stopReplacingValue() {
        newValue = ""
        isReplacingValue = false
    }

    private func revoke(_ grant: PickyVaultGrant) {
        notice = nil
        Task { @MainActor in
            do {
                try await store.revokeGrant(itemID: grant.itemId, sessionID: grant.sessionId)
            } catch {
                notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
            }
        }
    }

    private func delete(_ item: PickyVaultItem) {
        isDeleting = true
        Task { @MainActor in
            defer { isDeleting = false }
            do {
                try await store.removeItem(item.id)
                onClose()
            } catch {
                confirmsDelete = false
                notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
            }
        }
    }

    // MARK: - Gone

    /// The item was deleted while the dialog was open (from another window or the CLI).
    private var gone: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("vault.detail.gone"))
            HStack {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .primary, action: onClose)
            }
        }
    }
}

/// One of the three "before use" choices of the detail dialog: a radio with its explanation, and a control under it while chosen.
struct PickyHubVaultApprovalRadio<Accessory: View>: View {
    let title: String
    let detail: String
    let isSelected: Bool
    let action: () -> Void
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(alignment: .top, spacing: 10) { // design-token-exception: radio-to-text gap of the proposal's agent-use block
            Button(action: action) {
                Circle()
                    .stroke(isSelected ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.muted, lineWidth: 1.5) // design-token-exception: radio ring weight
                    .frame(width: 14, height: 14) // design-token-exception: radio size of the proposal's agent-use block
                    .overlay(Circle().fill(isSelected ? PickyHubTheme.Colors.action : .clear).frame(width: 7, height: 7)) // design-token-exception: radio dot
                    .padding(.top, 2) // design-token-exception: aligns the radio with the title's first line
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: title))
            .accessibilityAddTraits(isSelected ? [.isSelected] : [])
            VStack(alignment: .leading, spacing: 3) { // design-token-exception: title-to-detail gap of the proposal's agent-use block
                Text(verbatim: title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: isSelected ? .semibold : .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: detail)
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                if isSelected {
                    accessory.padding(.top, 5) // design-token-exception: gap between the explanation and its control
                }
            }
            .contentShape(Rectangle())
            .onTapGesture(perform: action)
            Spacer(minLength: 0)
        }
    }
}

extension PickyHubVaultApprovalRadio where Accessory == EmptyView {
    init(title: String, detail: String, isSelected: Bool, action: @escaping () -> Void) {
        self.init(title: title, detail: detail, isSelected: isSelected, action: action) { EmptyView() }
    }
}
