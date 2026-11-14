//
//  PickyHubVaultPage.swift
//  Picky
//
//  Vault (인증 정보): the web logins and API tokens the user keeps for Picky and Pickles to use, and the rules for each
//  (docs/vault-plan.md, docs/vault-implementation.md). The Host keeps the items and the rules (`PickyVaultStore` draws its
//  snapshot); the values stay in this Mac's Keychain. The page lists the items with the two choices that matter most on the row, who may use it and what
//  happens before it is used; the rest opens in a dialog. Layout and wording follow the proposal
//  (.agents/skills/picky-swift-ui-mockup/references/vault/VaultMockup.swift).
//

import SwiftUI

struct PickyHubVaultPage: View {
    let dependencies: PickyHubDependencies

    var body: some View {
        PickyHubVaultContent(store: dependencies.vault, modalHost: dependencies.modalHost, actions: actions)
    }

    /// What handing an OTP registration to an agent needs from the app: the main agent's conversation, a new Pickle in the default
    /// folder (the way the Gmail setup starts one), and the screen capture the app already has.
    private var actions: PickyHubVaultActions {
        let dependencies = dependencies
        let settings = dependencies.settingsStore
        let opener = dependencies.pickleOpener
        let navigator = dependencies.navigator
        return PickyHubVaultActions(
            delegateOtp: { item in
                switch PickyVaultOtpDelegate(subject: item.subject) {
                case .main:
                    // Neutral context with the `text` source: the turn it starts is the user's own.
                    _ = try await dependencies.companionManager.submitToMainAgent(
                        PickyVaultOtpHandoff.mainSubmission(itemName: item.name, hosts: item.target.hosts, locale: LocaleManager.shared.effectiveLocale)
                    )
                    return .main
                case .pickle:
                    let launcher = PickyGmailSetupPickleLauncher(
                        sessions: dependencies.sessionListViewModel,
                        defaultCwd: { settings.load().normalizedPaths().defaultCwd },
                        openPickle: { opener.open($0) },
                        instruction: { PickyVaultOtpHandoff.instruction(itemName: item.name, hosts: item.target.hosts, locale: LocaleManager.shared.effectiveLocale) }
                    )
                    return .pickle(try await launcher.start())
                }
            },
            openConversation: { navigator.showConversation() },
            openPickle: { opener.open($0) },
            findQROnScreen: { await PickyVaultScreenQRFinder.find() }
        )
    }
}

struct PickyHubVaultContent: View {
    @ObservedObject var store: PickyVaultStore
    let modalHost: PickyHubModalHost
    /// What the OTP dialog needs from the app to hand registration to an agent. Absent in tests and renders.
    var actions: PickyHubVaultActions?
    @State private var tab: PickyVaultTab
    @State private var query = ""
    /// What the last import did, until the user closes the note.
    @State private var importResult: PickyVaultImportOutcome?
    /// The source of that import, to name the group its items went into.
    @State private var importedFrom: PickyVaultSource?
    /// The groups opened in the list. Kept while the page is open only.
    @State private var expandedGroups: Set<PickyVaultSource>
    /// The groups whose turned-off items are being removed.
    @State private var removingGroups: Set<PickyVaultSource> = []
    /// Why the last change from the list did not go through; cleared by the next change that does.
    @State private var failure: String?
    @FocusState private var isSearchFocused: Bool
    @Environment(\.pickyAppFontScale) private var fontScale

    /// `startsOn`, `importResult`, `importedFrom`, and `expanded`: where the page opens, the note it opens with, and the groups it opens
    /// unfolded (renders of the page).
    init(
        store: PickyVaultStore, modalHost: PickyHubModalHost, actions: PickyHubVaultActions? = nil, startsOn tab: PickyVaultTab = .all,
        importResult: PickyVaultImportOutcome? = nil, importedFrom: PickyVaultSource? = nil, expanded: Set<PickyVaultSource> = []
    ) {
        self.store = store
        self.modalHost = modalHost
        self.actions = actions
        _tab = State(initialValue: tab)
        _importResult = State(initialValue: importResult)
        _importedFrom = State(initialValue: importedFrom)
        _expandedGroups = State(initialValue: expanded)
    }

    var body: some View {
        PickyHubPageScroll(page: .vault) {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubPageHeader(title: PickyHubPage.vault.titleKey, subtitle: "hub.page.vault.subtitle")
                if let failure {
                    PickyHubInlineStatus(tone: .error, message: failure)
                        .padding(.bottom, PickyHubTheme.Spacing.related)
                }
                if let importResult {
                    importBanner(importResult)
                        .padding(.bottom, PickyHubTheme.Spacing.field)
                }
                if !store.hasSnapshot {
                    unavailable
                } else if store.visibleItems.isEmpty {
                    emptyState
                } else {
                    toolbar
                        .padding(.bottom, PickyHubTheme.Spacing.field)
                    list
                    footnote
                        .padding(.top, PickyHubTheme.Spacing.field)
                }
            }
        }
    }

    // MARK: - Not loaded

    /// The Host's list has not arrived: this Mac is not connected to it, or the connection has just opened.
    private var unavailable: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if store.isConnected {
                ProgressView().controlSize(.small)
                Text(verbatim: L10n.t("vault.state.loading"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            } else {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("vault.state.disconnected"))
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: - Toolbar

    /// One row while the page is wide enough for it. In a narrow window or at a large font size the search moves under the tabs
    /// and the buttons, and then the buttons under the tabs, so no button is squeezed until its title breaks letter by letter.
    private var toolbar: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                tabs
                Spacer(minLength: 8)
                searchField
                    .frame(width: 200 * fontScale) // design-token-exception: search field width of the proposal's toolbar
                actionButtons
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    tabs
                    Spacer(minLength: 8)
                    actionButtons
                }
                searchField
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                tabs
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    actionButtons
                    Spacer(minLength: 0)
                }
                searchField
            }
        }
    }

    private var tabs: some View {
        PickyHubVaultSegmentedControl(
            options: PickyVaultTab.allCases.map { .init(value: $0, title: title(of: $0)) },
            selection: $tab,
            accessibilityLabel: L10n.t("vault.tabs.label")
        )
    }

    private var searchField: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: "magnifyingglass")
                .pickyFont(size: 11)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            TextField("", text: $query, prompt: Text(verbatim: L10n.t("vault.search.placeholder")))
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($isSearchFocused)
                .accessibilityLabel(Text(verbatim: L10n.t("vault.search.label")))
        }
        .pickyHubInputChrome(isFocused: isSearchFocused)
    }

    /// Bulk edit changes what the tab and the search leave in the list, so it sits beside them. It waits while a group's removal
    /// runs: the removal takes the items that are off as the list shows them, which a "turn on" still on its way would not show.
    @ViewBuilder
    private var actionButtons: some View {
        PickyHubButton(title: "vault.bulk", role: .secondary, systemImage: "slider.horizontal.3", isEnabled: hasBulkTarget && removingGroups.isEmpty, action: presentBulk)
        PickyHubButton(title: "vault.import", role: .secondary, systemImage: "square.and.arrow.down", action: { presentImport() })
        PickyHubButton(title: "vault.add", role: .primary, systemImage: "plus", action: presentAdd)
    }

    /// Whether the tab and the search leave anything in the list for "bulk edit" to change.
    private var hasBulkTarget: Bool {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return store.visibleItems.contains { PickyVaultListPresentation.matches($0, tab: tab, query: needle) }
    }

    private func title(of tab: PickyVaultTab) -> String {
        let count = Int64(PickyVaultListPresentation.count(tab, in: store.visibleItems))
        switch tab {
        case .all: return L10n.t("vault.tab.all", count)
        case .enabled: return L10n.t("vault.tab.enabled", count)
        case .disabled: return L10n.t("vault.tab.disabled", count)
        }
    }

    // MARK: - List

    @ViewBuilder
    private var list: some View {
        let sections = PickyVaultListSections.make(store.visibleItems, tab: tab, query: query)
        if sections.isEmpty {
            Text(verbatim: L10n.t(query.trimmingCharacters(in: .whitespaces).isEmpty ? "vault.list.empty.tab" : "vault.list.empty.search"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(PickyHubTheme.Spacing.cardInset)
                .pickyHubCard(radius: PickyHubTheme.Radius.card)
        } else {
            let entries = listEntries(sections)
            // Lazy: an import can bring in hundreds of logins, and a row holds a switch and two menus.
            LazyVStack(spacing: 0) {
                ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                    switch entry {
                    case .item(let item, let isInGroup):
                        itemRow(item, isInGroup: isInGroup, showsDivider: index < entries.count - 1)
                    case .group(let group):
                        PickyHubVaultGroupRow(
                            group: group,
                            isExpanded: expandedGroups.contains(group.source),
                            isRemoving: removingGroups.contains(group.source),
                            showsDivider: index < entries.count - 1,
                            onToggle: { toggle(group.source) },
                            onImportAgain: { presentImport(startingWith: group.source) },
                            onRemove: { presentRemove(group.source) }
                        )
                    }
                }
            }
            .pickyHubCard(radius: PickyHubTheme.Radius.card)
        }
    }

    private enum ListEntry: Identifiable {
        case item(PickyVaultItem, isInGroup: Bool)
        case group(PickyVaultSourceGroup)

        var id: String {
            switch self {
            case .item(let item, _): "item|\(item.id)"
            case .group(let group): "group|\(group.source.kind.rawValue)|\(group.source.label ?? "")"
            }
        }
    }

    /// The rows, then each group's row followed by its items when it is open.
    private func listEntries(_ sections: PickyVaultListSections) -> [ListEntry] {
        var entries = sections.rows.map { ListEntry.item($0, isInGroup: false) }
        for group in sections.groups {
            entries.append(.group(group))
            if expandedGroups.contains(group.source) {
                entries.append(contentsOf: group.items.map { ListEntry.item($0, isInGroup: true) })
            }
        }
        return entries
    }

    private func itemRow(_ item: PickyVaultItem, isInGroup: Bool, showsDivider: Bool) -> some View {
        PickyHubVaultRow(
            item: item,
            showsDivider: showsDivider,
            onOpen: { presentDetail(item.id) },
            onToggle: { change(item.id, PickyVaultItemPatch(enabled: $0)) },
            onSubject: { change(item.id, PickyVaultItemPatch(subject: $0.subject)) },
            onApproval: { change(item.id, $0.patch) },
            isMissingValue: store.itemsWithoutValue.contains(item.id),
            isMissingOtp: store.itemsWithoutOtp.contains(item.id),
            isInGroup: isInGroup
        )
    }

    private func toggle(_ source: PickyVaultSource) {
        if expandedGroups.contains(source) {
            expandedGroups.remove(source)
        } else {
            expandedGroups.insert(source)
        }
    }

    private var footnote: some View {
        Text(verbatim: L10n.t("vault.footnote"))
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: - Empty

    /// Nothing is kept yet: add one by hand, or bring in what Chrome saved. (Connecting another password manager is a later step.)
    private var emptyState: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text(verbatim: L10n.t("vault.empty.title"))
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                emptyEntry(
                    symbol: "plus.circle", title: "vault.empty.add.title", detail: "vault.empty.add.detail",
                    button: "vault.add", role: .primary, action: presentAdd
                )
                emptyEntry(
                    symbol: "square.and.arrow.down", title: "vault.empty.import.title", detail: "vault.empty.import.detail",
                    button: "vault.import", role: .secondary, action: { presentImport() }
                )
                Spacer(minLength: 0)
            }
            footnote
        }
    }

    private func emptyEntry(symbol: String, title: String, detail: String, button: String, role: PickyHubButtonRole, action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: symbol)
                .pickyFont(size: 18)
                .foregroundColor(PickyHubTheme.Colors.action)
                .frame(height: 24) // design-token-exception: glyph row of the proposal's empty-state card
                .accessibilityHidden(true)
            Text(verbatim: L10n.t(title))
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Text(verbatim: L10n.t(detail))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4) // design-token-exception: keeps the button at the card's foot, as in the proposal
            PickyHubButton(title: button, role: role, action: action)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: 250, minHeight: 176, alignment: .topLeading) // design-token-exception: one card at the width of one column of the proposal's three
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }

    // MARK: - After an import

    /// What the import did, above the toolbar. The imported logins are off, so they sit in the group of their source, under the rows.
    private func importBanner(_ result: PickyVaultImportOutcome) -> some View {
        HStack(alignment: .top, spacing: 10) { // design-token-exception: glyph-to-text gap of the proposal's import note
            Image(systemName: "checkmark.circle.fill")
                .pickyFont(size: 14)
                .foregroundColor(PickyHubTheme.Colors.success)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) { // design-token-exception: title-to-detail gap of the proposal's import note
                Text(verbatim: PickyVaultImportPresentation.finishedTitle(result))
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                if result.created > 0 {
                    Text(verbatim: importedFrom.map { L10n.t("vault.import.done.grouped", PickyVaultSourceGroup.title(of: $0)) } ?? L10n.t("vault.import.done.off"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
            PickyHubVaultIconButton(systemImage: "xmark", label: L10n.t("common.dismiss")) { importResult = nil }
        }
        .padding(PickyHubTheme.Spacing.rowHorizontal)
        .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.successBackground.opacity(0.45), border: PickyHubTheme.Colors.success.opacity(0.35))
    }

    // MARK: - Actions

    /// Changes an item from the list. The list shows it at once; when the Host does not take it the old state returns and the
    /// reason shows above the list.
    private func change(_ itemID: String, _ patch: PickyVaultItemPatch) {
        failure = nil
        Task { @MainActor in
            do {
                try await store.update(itemID, patch: patch)
            } catch {
                failure = PickyVaultErrorText.message(for: error)
            }
        }
    }

    private func presentAdd() {
        failure = nil
        modalHost.present(width: 560, accessibilityLabel: L10n.t("vault.add.title")) {
            PickyHubVaultAddDialog(store: store, onClose: { [weak modalHost] in modalHost?.dismiss() })
        }
    }

    private func presentImport(startingWith earlier: PickyVaultSource? = nil) {
        failure = nil
        // Made once, here: the dialog's content is built again whenever it is redrawn, and the model holds what was read.
        let model = PickyVaultImportModel(store: store, startingWith: earlier) { outcome, source in
            guard outcome.created + outcome.updated > 0 else { return }
            importResult = outcome
            importedFrom = source
            query = ""
            // The imported items are off and sit in a group, which the "In use" tab does not show.
            if outcome.created > 0, tab == .enabled { tab = .all }
        }
        modalHost.present(width: 560, accessibilityLabel: L10n.t("vault.import.title")) {
            PickyHubVaultImportDialog(model: model, onClose: { [weak modalHost] in modalHost?.dismiss() })
        }
    }

    /// The target is fixed here, as the list shows it now: the count the dialog names is the count it changes.
    private func presentBulk() {
        failure = nil
        let target = PickyVaultBulkTarget.make(store.visibleItems, tab: tab, query: query, expanded: expandedGroups)
        guard !target.isEmpty else { return }
        var presentationID: UUID?
        // Esc, the backdrop, the close button, and "Cancel" all end in `modalHost.dismiss()`, which asks the gate first.
        let gate = PickyHubVaultBulkGate()
        let id = modalHost.present(width: 460, accessibilityLabel: L10n.t("vault.bulk"), canDismiss: { gate.allowsClose }) {
            PickyHubVaultBulkDialog(
                store: store,
                target: target,
                gate: gate,
                onCancel: { [weak modalHost] in modalHost?.dismiss() },
                onFinished: { outcome in
                    failure = PickyVaultBulkChange.note(for: outcome)
                    modalHost.dismiss(ifPresenting: presentationID)
                }
            )
        }
        presentationID = id
    }

    private func presentRemove(_ source: PickyVaultSource) {
        failure = nil
        var presentationID: UUID?
        let id = modalHost.present(width: 430, accessibilityLabel: PickyVaultSourceGroup.title(of: source)) {
            PickyHubVaultGroupRemoveDialog(
                store: store,
                source: source,
                onCancel: { [weak modalHost] in modalHost?.dismiss() },
                onStarted: { removingGroups.insert(source) },
                onFinished: { outcome in
                    removingGroups.remove(source)
                    failure = PickyVaultGroupRemovalNote.message(for: outcome)
                    modalHost.dismiss(ifPresenting: presentationID)
                }
            )
        }
        presentationID = id
    }

    private func presentDetail(_ itemID: String) {
        failure = nil
        let name = store.item(id: itemID)?.name ?? L10n.t("hub.nav.vault")
        let actions = actions
        modalHost.present(width: 560, accessibilityLabel: name) {
            PickyHubVaultDetailDialog(store: store, itemID: itemID, actions: actions, onClose: { [weak modalHost] in modalHost?.dismiss() })
        }
    }
}
