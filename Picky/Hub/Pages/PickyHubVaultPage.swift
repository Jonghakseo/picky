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
    @State private var tab = PickyVaultTab.all
    @State private var query = ""
    /// Why the last change from the list did not go through; cleared by the next change that does.
    @State private var failure: String?
    @FocusState private var isSearchFocused: Bool
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        PickyHubPageScroll(page: .vault) {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubPageHeader(title: PickyHubPage.vault.titleKey, subtitle: "hub.page.vault.subtitle")
                if let failure {
                    PickyHubInlineStatus(tone: .error, message: failure)
                        .padding(.bottom, PickyHubTheme.Spacing.related)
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

    private var toolbar: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            PickyHubVaultSegmentedControl(
                options: PickyVaultTab.allCases.map { .init(value: $0, title: title(of: $0)) },
                selection: $tab,
                accessibilityLabel: L10n.t("vault.tabs.label")
            )
            Spacer(minLength: 8)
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
            .frame(width: 200 * fontScale) // design-token-exception: search field width of the proposal's toolbar
            PickyHubButton(title: "vault.add", role: .primary, systemImage: "plus", action: presentAdd)
        }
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
        let items = PickyVaultListPresentation.items(store.visibleItems, tab: tab, query: query)
        if items.isEmpty {
            Text(verbatim: L10n.t(query.trimmingCharacters(in: .whitespaces).isEmpty ? "vault.list.empty.tab" : "vault.list.empty.search"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(PickyHubTheme.Spacing.cardInset)
                .pickyHubCard(radius: PickyHubTheme.Radius.card)
        } else {
            VStack(spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    PickyHubVaultRow(
                        item: item,
                        showsDivider: index < items.count - 1,
                        onOpen: { presentDetail(item.id) },
                        onToggle: { change(item.id, PickyVaultItemPatch(enabled: $0)) },
                        onSubject: { change(item.id, PickyVaultItemPatch(subject: $0.subject)) },
                        onApproval: { change(item.id, $0.patch) },
                        isMissingValue: store.itemsWithoutValue.contains(item.id),
                        isMissingOtp: store.itemsWithoutOtp.contains(item.id)
                    )
                }
            }
            .pickyHubCard(radius: PickyHubTheme.Radius.card)
        }
    }

    private var footnote: some View {
        Text(verbatim: L10n.t("vault.footnote"))
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: - Empty

    /// Nothing is kept yet: the one way in (a web login or an API token). More ways (importing from another app) come later.
    private var emptyState: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text(verbatim: L10n.t("vault.empty.title"))
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Image(systemName: "plus.circle")
                        .pickyFont(size: 18)
                        .foregroundColor(PickyHubTheme.Colors.action)
                        .frame(height: 24) // design-token-exception: glyph row of the proposal's empty-state card
                        .accessibilityHidden(true)
                    Text(verbatim: L10n.t("vault.empty.add.title"))
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(verbatim: L10n.t("vault.empty.add.detail"))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4) // design-token-exception: keeps the button at the card's foot, as in the proposal
                    PickyHubButton(title: "vault.add", role: .primary, action: presentAdd)
                }
                .padding(PickyHubTheme.Spacing.cardInset)
                .frame(maxWidth: 250, minHeight: 176, alignment: .topLeading) // design-token-exception: one card at the width of one column of the proposal's three
                .pickyHubCard(radius: PickyHubTheme.Radius.card)
                Spacer(minLength: 0)
            }
            footnote
        }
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

    private func presentDetail(_ itemID: String) {
        failure = nil
        let name = store.item(id: itemID)?.name ?? L10n.t("hub.nav.vault")
        let actions = actions
        modalHost.present(width: 560, accessibilityLabel: name) {
            PickyHubVaultDetailDialog(store: store, itemID: itemID, actions: actions, onClose: { [weak modalHost] in modalHost?.dismiss() })
        }
    }
}
