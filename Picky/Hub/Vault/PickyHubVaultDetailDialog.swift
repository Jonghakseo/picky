//
//  PickyHubVaultDetailDialog.swift
//  Picky
//
//  One Vault item opened: where its token goes (a login's sites, username, password, and OTP), who may use it and how, the
//  permissions Pickles were given until they end, the latest uses, and the way to show, copy, or replace the value, add or remove an
//  OTP, edit the settings, or delete it. Changes to who may use it and how take effect at once (the list does the same); the value
//  and the settings have their own Save, because a half-typed token or host must not reach the Keychain or the Host. A value shown
//  or an OTP seed read for its code lives in this dialog's state only, and is dropped when the dialog closes.
//

import SwiftUI

struct PickyHubVaultDetailDialog: View {
    @ObservedObject var store: PickyVaultStore
    let itemID: String
    /// What the OTP registration may hand to an agent; absent where the Hub is not wired to the app (tests, renders).
    var actions: PickyHubVaultActions?
    let onClose: () -> Void

    private enum Mode { case view, edit, addOtp }

    @State private var mode = Mode.view
    @State private var form = PickyVaultFormValues()
    @State private var issue: PickyVaultFormIssue?
    @State private var notice: Notice?
    @State private var isSaving = false
    @State private var nameTaken = false
    /// The edit form was opened from the empty note's "Add", so the note takes the cursor.
    @State private var editFocusesNote = false
    @State private var isReplacingValue = false
    @State private var newValue = ""
    @State private var uses: [PickyVaultUse]?
    @State private var usesFailed = false
    @State private var showsAllUses = false
    @State private var confirmsDelete = false
    @State private var isDeleting = false
    /// The value (the token or the password) while the user has it showing. Read when asked, dropped on close.
    @State private var revealedValue: String?
    /// The login's OTP seed, read to make the current code. Held while the dialog is open.
    @State private var otpSetup: PickyTOTP?
    @State private var confirmsRemoveOtp = false
    @State private var isRemovingOtp = false

    /// A line under the sections: what the last change did.
    private struct Notice: Equatable {
        enum Kind { case error, success }
        let kind: Kind
        let message: String
    }

    private static let recentUseCount = 5

    /// `preloadedUses`: uses to show before the Host's answer arrives (a render of the dialog with its log filled in).
    /// `startsEditing`: opens on the edit form (a render of it).
    init(
        store: PickyVaultStore,
        itemID: String,
        actions: PickyHubVaultActions? = nil,
        onClose: @escaping () -> Void,
        preloadedUses: [PickyVaultUse]? = nil,
        preloadedOtp: PickyTOTP? = nil,
        startsAddingOtp: Bool = false,
        startsEditing: Bool = false
    ) {
        self.store = store
        self.itemID = itemID
        self.actions = actions
        self.onClose = onClose
        _uses = State(initialValue: preloadedUses)
        _otpSetup = State(initialValue: preloadedOtp)
        _mode = State(initialValue: startsAddingOtp ? .addOtp : startsEditing ? .edit : .view)
        if startsEditing, let item = store.item(id: itemID) { _form = State(initialValue: PickyVaultFormValues(item: item)) }
    }

    var body: some View {
        Group {
            if let item = store.item(id: itemID) {
                switch mode {
                case .view: content(item)
                case .edit: editForm(item)
                case .addOtp:
                    PickyHubVaultOtpDialog(store: store, item: item, actions: actions) { mode = .view }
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
            PickyHubModalHeader(meta: L10n.t(item.kind == .login ? "vault.detail.meta.login" : "vault.detail.meta"), title: item.name, onClose: onClose)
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
        .task(id: "\(item.otp != nil)-\(store.itemsWithoutOtp.contains(itemID))") { await loadOtp(item) }
        .onAppear { store.refreshValuePresence() }
        .onDisappear {
            revealedValue = nil
            otpSetup = nil
        }
    }

    /// Reads the OTP seed for the code on show, unless this Mac has none (then the row says so).
    private func loadOtp(_ item: PickyVaultItem) async {
        guard item.otp != nil, !store.itemsWithoutOtp.contains(itemID) else {
            otpSetup = nil
            return
        }
        otpSetup = await store.otpSetup(of: itemID)
    }

    private func summary(_ item: PickyVaultItem) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            PickyHubVaultSummaryBox {
                if item.kind == .login {
                    PickyHubVaultSummaryRow(label: L10n.t("vault.detail.sites"), value: item.target.hosts.joined(separator: ", "))
                    PickyHubVaultSummaryRow(
                        label: L10n.t("vault.detail.username"),
                        value: (item.target.username ?? "").isEmpty ? L10n.t("vault.detail.username.none") : item.target.username ?? "",
                        monospaced: !(item.target.username ?? "").isEmpty
                    )
                    valueRow(item)
                    otpRow(item)
                } else {
                    valueRow(item)
                    PickyHubVaultSummaryRow(label: L10n.t("vault.detail.hosts"), value: PickyVaultListPresentation.destinationText(item.target), monospaced: !item.target.hosts.isEmpty)
                    PickyHubVaultSummaryRow(label: L10n.t("vault.detail.attach"), value: PickyVaultListPresentation.attachText(item.target))
                    PickyHubVaultSummaryRow(label: L10n.t("vault.detail.requests"), value: PickyVaultListPresentation.allowedRequestsText(item.target), monospaced: false)
                }
                noteRow(item)
            }
            if item.kind == .login {
                Text(verbatim: L10n.t("vault.detail.login.caption"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// When to use the item, as agents read it; without one, the way to write it. The settings have one way in, the footer's
    /// button; "Add" is the shortcut to the same form with the empty note ready to type in.
    private func noteRow(_ item: PickyVaultItem) -> some View {
        PickyHubVaultSummaryRow(
            label: L10n.t("vault.detail.note"),
            value: item.note ?? L10n.t("vault.detail.note.none"),
            monospaced: false,
            valueColor: item.note == nil ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary
        ) {
            if item.note == nil {
                PickyHubTextLink(title: "vault.detail.note.add") { startEditing(item, focusingNote: true) }
            }
        }
    }

    private func valueLabel(_ item: PickyVaultItem) -> String {
        L10n.t(item.kind == .login ? "vault.detail.password" : "vault.detail.token")
    }

    /// The value row: dots, with an eye to show it, "Copy", and "Replace". Replacing opens a field in its place; the old value stays
    /// until the new one is saved. An item whose value this Mac does not hold (added from another Mac, or lost from the Keychain)
    /// says so instead of the dots, and offers to add the value: until then no agent can use it. Whether the value is there is known
    /// without reading it; it is read only when the user shows or copies it.
    @ViewBuilder
    private func valueRow(_ item: PickyVaultItem) -> some View {
        if isReplacingValue {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: valueLabel(item))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                PickyHubVaultSecretField(
                    text: $newValue,
                    placeholder: L10n.t(item.kind == .login ? "vault.field.password.placeholder" : "vault.field.token.placeholder"),
                    accessibilityLabel: L10n.t(item.kind == .login ? "vault.detail.password.new" : "vault.detail.token.new")
                )
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.cancel", role: .secondary) { stopReplacingValue() }
                    PickyHubButton(title: "vault.detail.token.save", role: .primary, isEnabled: !newValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, action: saveValue)
                }
            }
        } else if store.itemsWithoutValue.contains(itemID) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                PickyHubVaultSummaryRow(label: valueLabel(item), value: L10n.t("vault.detail.token.missing"), monospaced: false, valueColor: PickyHubTheme.Colors.warning) {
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
            PickyHubVaultSummaryRow(label: valueLabel(item), value: revealedValue ?? String(repeating: "•", count: 24), monospaced: true) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    PickyHubVaultIconButton(
                        systemImage: revealedValue == nil ? "eye" : "eye.slash",
                        label: L10n.t(revealedValue == nil ? "vault.detail.value.show" : "vault.detail.value.hide"),
                        action: toggleReveal
                    )
                    PickyHubVaultIconButton(systemImage: "doc.on.doc", label: L10n.t("vault.detail.value.copy"), action: copyValue)
                    PickyHubTextLink(title: "vault.detail.token.replace") {
                        notice = nil
                        revealedValue = nil
                        isReplacingValue = true
                    }
                }
            }
        }
    }

    /// The OTP row of a login: the current code and the time it still holds (computed here from the seed, never asked of the Host),
    /// or the way to add one, or the sign that this Mac lost the seed.
    @ViewBuilder
    private func otpRow(_ item: PickyVaultItem) -> some View {
        if item.otp == nil {
            PickyHubVaultSummaryRow(label: L10n.t("vault.detail.otp"), value: L10n.t("vault.detail.otp.none"), monospaced: false, valueColor: PickyHubTheme.Colors.textTertiary) {
                PickyHubTextLink(title: "vault.detail.otp.add") {
                    notice = nil
                    mode = .addOtp
                }
            }
        } else if store.itemsWithoutOtp.contains(itemID) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                PickyHubVaultSummaryRow(label: L10n.t("vault.detail.otp"), value: L10n.t("vault.detail.otp.missing"), monospaced: false, valueColor: PickyHubTheme.Colors.warning) {
                    PickyHubTextLink(title: "vault.detail.otp.readd") {
                        notice = nil
                        mode = .addOtp
                    }
                }
                Text(verbatim: L10n.t("vault.detail.otp.missing.detail"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else if let otpSetup {
            PickyHubVaultOtpCodeRow(label: L10n.t("vault.detail.otp"), totp: otpSetup) { code in
                copyToClipboard(code)
                notice = Notice(kind: .success, message: L10n.t("vault.detail.value.copied"))
            }
        } else {
            PickyHubVaultSummaryRow(label: L10n.t("vault.detail.otp"), value: "••• •••", monospaced: true, valueColor: PickyHubTheme.Colors.textTertiary)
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
                    .toggleStyle(.pickySwitch(.hub))
                    .controlSize(.small)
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
                if let otp = item.otp {
                    otpApprovalRow(otp)
                }
            } else {
                Text(verbatim: L10n.t("vault.agentUse.off"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
    }

    /// How the OTP is approved before it is typed, set apart from the password's choice above.
    private func otpApprovalRow(_ otp: PickyVaultOtpSettings) -> some View {
        HStack(spacing: 12) { // design-token-exception: label column gap of the proposal's agent-use block
            Text(verbatim: L10n.t("vault.otp.approval.label"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .frame(width: 96, alignment: .leading) // design-token-exception: label column of the proposal's agent-use block
            PickyHubMenuPicker(
                title: L10n.t("vault.otp.approval.label"),
                selection: Binding(get: { PickyVaultApprovalChoice(otp: otp) }, set: { update($0.otpPatch) }),
                options: PickyVaultApprovalChoice.menuOptions(forOtp: otp)
            )
            .fixedSize()
            Text(verbatim: L10n.t("vault.otp.approval.hint"))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            Spacer(minLength: 0)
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
                    Text(verbatim: grantTitle(grant))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    PickyHubTextLink(title: "vault.grants.revoke") { revoke(grant) }
                }
            }
        }
    }

    /// The Pickle that was allowed, and for a login which of its secrets.
    private func grantTitle(_ grant: PickyVaultGrant) -> String {
        let name = PickyVaultRequesterText.name(PickyVaultRequester(kind: .pickle, sessionId: grant.sessionId, label: grant.sessionLabel))
        guard let item = store.item(id: itemID), let secret = PickyVaultGrantText.secretLabel(grant, in: item) else { return name }
        return "\(name) · \(secret)"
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
        if confirmsRemoveOtp {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: L10n.t("vault.otp.remove.confirm.title", item.name))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: L10n.t("vault.otp.remove.confirm.message"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isRemovingOtp) { confirmsRemoveOtp = false }
                    PickyHubButton(title: "vault.otp.remove.confirm.action", role: .danger, isBusy: isRemovingOtp) { removeOtp() }
                }
            }
        } else if confirmsDelete {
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
                if item.otp != nil {
                    PickyHubButton(title: "vault.otp.remove.action", role: .secondary) {
                        notice = nil
                        confirmsRemoveOtp = true
                    }
                }
                Spacer(minLength: 0)
                PickyHubButton(title: "vault.detail.edit", role: .secondary) { startEditing(item) }
                PickyHubButton(title: "common.close", role: .secondary, action: onClose)
            }
        }
    }

    // MARK: - Edit

    private func startEditing(_ item: PickyVaultItem, focusingNote: Bool = false) {
        editFocusesNote = focusingNote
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
            if form.kind == .login {
                PickyHubVaultLoginFields(values: $form, issue: issue)
            } else {
                PickyHubVaultTargetFields(values: $form, issue: issue)
            }
            PickyHubVaultNoteField(values: $form, issue: issue, focusesOnAppear: editFocusesNote)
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

    private func toggleReveal() {
        if revealedValue != nil {
            revealedValue = nil
            return
        }
        notice = nil
        Task { @MainActor in
            do {
                guard let value = try await store.readValue(of: itemID) else {
                    notice = Notice(kind: .error, message: L10n.t("vault.detail.token.missing"))
                    return
                }
                revealedValue = value
            } catch {
                notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
            }
        }
    }

    /// Copies the value to the clipboard. It is read for this one copy and kept nowhere.
    private func copyValue() {
        notice = nil
        Task { @MainActor in
            do {
                guard let value = try await store.readValue(of: itemID) else {
                    notice = Notice(kind: .error, message: L10n.t("vault.detail.token.missing"))
                    return
                }
                copyToClipboard(value)
                notice = Notice(kind: .success, message: L10n.t("vault.detail.value.copied"))
            } catch {
                notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
            }
        }
    }

    private func removeOtp() {
        isRemovingOtp = true
        Task { @MainActor in
            defer { isRemovingOtp = false }
            do {
                try await store.removeOtp(itemID: itemID)
                otpSetup = nil
                confirmsRemoveOtp = false
                notice = Notice(kind: .success, message: L10n.t("vault.otp.removed"))
            } catch {
                confirmsRemoveOtp = false
                notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
            }
        }
    }

    private func saveValue() {
        let wasMissing = store.itemsWithoutValue.contains(itemID)
        let value = newValue
        Task { @MainActor in
            do {
                try await store.replaceValue(of: itemID, with: value)
                stopReplacingValue()
                notice = Notice(kind: .success, message: L10n.t(wasMissing ? "vault.detail.token.added" : "vault.detail.token.replaced"))
            } catch {
                notice = Notice(kind: .error, message: PickyVaultErrorText.message(for: error))
            }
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
                try await store.revokeGrant(itemID: grant.itemId, sessionID: grant.sessionId, secret: grant.secret)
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
