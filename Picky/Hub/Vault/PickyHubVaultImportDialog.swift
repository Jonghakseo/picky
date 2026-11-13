//
//  PickyHubVaultImportDialog.swift
//  Picky
//
//  The window that brings logins into Vault from Chrome (read straight from its saved passwords) or from a file a password manager
//  exported (docs/vault-implementation.md 11). Layout and wording follow the proposal
//  (.agents/skills/picky-swift-ui-mockup/references/vault/VaultMockup.swift, ChromeImportDialog); what the source reads, the plan the
//  review shows, and the writing live in `PickyVaultImportModel` and `PickyVaultStore`. This file holds the way in: the tabs, the
//  profile, the notice before the Keychain's window, the steps while it waits, the file's drop zone, a failed read, and the result.
//  The review is `PickyHubVaultImportReview`. Closing the window drops what was read.
//

import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct PickyHubVaultImportDialog: View {
    @ObservedObject var model: PickyVaultImportModel
    let onClose: () -> Void
    /// The review's list that starts unfolded (a render of the window with a list open).
    var reviewExpanded: PickyHubVaultImportReview.Section?
    @State private var isDropTargeted = false

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("vault.import.title"), onClose: close)
            if showsTabs { tabs }
            content
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onAppear { if model.profilesState == .loading, model.profiles.isEmpty { model.loadProfiles() } }
        .onDisappear { model.discard() }
    }

    private func close() {
        model.discard()
        onClose()
    }

    private var showsTabs: Bool {
        switch model.phase {
        case .importing, .finished: false
        default: true
        }
    }

    private var tabs: some View {
        HStack {
            PickyHubVaultSegmentedControl(
                options: [
                    .init(value: PickyVaultImportModel.Source.chrome, title: L10n.t("vault.import.tab.chrome")),
                    .init(value: PickyVaultImportModel.Source.file, title: L10n.t("vault.import.tab.file")),
                ],
                selection: $model.source,
                accessibilityLabel: L10n.t("vault.import.tabs.label")
            )
            .disabled(model.isBusy)
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .start:
            if model.source == .chrome { chromeStart } else { fileStart }
        case .reading:
            if model.source == .chrome { chromeReading } else { fileReading }
        case .failed(let failure):
            failed(failure)
        case .review:
            PickyHubVaultImportReview(model: model, onCancel: close, expanded: reviewExpanded)
        case .importing(let done, let total):
            importing(done: done, total: total)
        case .finished(let outcome):
            finished(outcome)
        }
    }

    // MARK: - Chrome

    @ViewBuilder
    private var chromeStart: some View {
        switch model.profilesState {
        case .loading:
            HStack(spacing: PickyHubTheme.Spacing.related) {
                ProgressView().controlSize(.small)
                Text(verbatim: L10n.t("vault.import.profile.loading"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            footer(confirmTitle: L10n.t("vault.import.chrome.read"), confirmEnabled: false, confirm: {})
        case .failed(let failure):
            failureBlock(failure)
            failureActions(failure)
        case .loaded:
            profileRow
            VStack(alignment: .leading, spacing: 10) { // design-token-exception: row gap of the proposal's numbered notes
                guideRow(1, L10n.t("vault.import.chrome.guide1"))
                guideRow(2, L10n.t("vault.import.chrome.guide2"))
            }
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("vault.import.chrome.note"))
            caption(L10n.t("vault.import.chrome.limits"))
            footer(confirmTitle: L10n.t("vault.import.chrome.read"), confirmEnabled: model.selectedProfile != nil, confirm: { model.readChrome() })
        }
    }

    private var profileRow: some View {
        HStack(spacing: 12) { // design-token-exception: label-to-control gap of the proposal's profile row
            Text(verbatim: L10n.t("vault.import.profile.label"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            if model.profiles.count > 1 {
                PickyHubMenuPicker(
                    title: L10n.t("vault.import.profile.label"),
                    selection: Binding(get: { model.selectedProfile?.id ?? "" }, set: { model.selectedProfileID = $0 }),
                    options: model.profiles.map { PickyNativeMenuOption(value: $0.id, title: PickyVaultImportPresentation.profileTitle($0)) }
                )
                .fixedSize()
            } else if let profile = model.selectedProfile {
                Text(verbatim: PickyVaultImportPresentation.profileTitle(profile))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            Spacer(minLength: 0)
        }
    }

    /// The steps while the read waits. The Keychain's window is macOS's, so the step that waits on it says what to press.
    @ViewBuilder
    private var chromeReading: some View {
        VStack(alignment: .leading, spacing: 12) { // design-token-exception: step gap of the proposal's progress list
            stepRow(L10n.t("vault.import.step.find"), state: model.stage == .findingStore ? .running : .done)
            stepRow(
                L10n.t("vault.import.step.keychain"),
                detail: model.stage == .waitingForKeychain ? L10n.t("vault.import.step.keychain.detail") : nil,
                state: stepState(of: .waitingForKeychain)
            )
            stepRow(L10n.t("vault.import.step.decrypt"), state: stepState(of: .decrypting))
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: L10n.t("vault.import.step.label")))
        footer(confirmTitle: nil, confirmEnabled: false, confirm: {})
    }

    private func stepState(of step: PickyChromeReadStage) -> PickyHubVaultImportStepState {
        let order: [PickyChromeReadStage] = [.findingStore, .waitingForKeychain, .decrypting]
        guard let current = model.stage, let now = order.firstIndex(of: current), let index = order.firstIndex(of: step) else { return .pending }
        return index < now ? .done : (index == now ? .running : .pending)
    }

    // MARK: - File

    private var fileStart: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text(verbatim: L10n.t("vault.import.file.guide"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            dropZone
            footer(confirmTitle: nil, confirmEnabled: false, confirm: {})
        }
    }

    private var dropZone: some View {
        VStack(spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: "doc.badge.arrow.up")
                .pickyFont(size: 22, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            Text(verbatim: L10n.t("vault.import.file.drop.title"))
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Text(verbatim: L10n.t("vault.import.file.drop.detail"))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .multilineTextAlignment(.center)
            PickyHubButton(title: "vault.import.file.choose", role: .secondary, action: chooseFile)
                .padding(.top, 4) // design-token-exception: button inset below the drop zone's hint, as in the proposal
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 22) // design-token-exception: vertical padding of the proposal's drop zone
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous)
                .fill(isDropTargeted ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous)
                .strokeBorder(isDropTargeted ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, style: StrokeStyle(lineWidth: 1, dash: [5, 4])) // design-token-exception: dashed drop-zone outline of the proposal
                .allowsHitTesting(false)
        )
        .dropDestination(for: URL.self, action: { urls, _ in
            guard let url = urls.first else { return false }
            model.readFile(at: url)
            return true
        }, isTargeted: { isDropTargeted = $0 })
    }

    private var fileReading: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                ProgressView().controlSize(.small)
                Text(verbatim: L10n.t("vault.import.file.reading"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            footer(confirmTitle: nil, confirmEnabled: false, confirm: {})
        }
    }

    private func chooseFile() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        let panel = NSOpenPanel()
        panel.title = L10n.t("vault.import.file.panel.title")
        panel.message = L10n.t("vault.import.file.panel.message")
        panel.prompt = L10n.t("vault.import.file.panel.prompt")
        panel.allowedContentTypes = [.commaSeparatedText, .plainText]
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        guard PickyHUDPanelLevels.runModal(panel) == .OK, let url = panel.url else { return }
        model.readFile(at: url)
    }

    // MARK: - A read that did not give logins

    @ViewBuilder
    private func failed(_ failure: PickyVaultImportFailure) -> some View {
        failureBlock(failure)
        failureActions(failure)
    }

    private func failureBlock(_ failure: PickyVaultImportFailure) -> some View {
        let text = PickyVaultImportPresentation.failure(failure)
        return VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            PickyHubInlineStatus(tone: .error, message: text.title)
            Text(verbatim: text.detail)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// Try again where it can help, and the way through a file where Chrome cannot be read.
    private func failureActions(_ failure: PickyVaultImportFailure) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if model.source == .chrome {
                PickyHubButton(title: "vault.import.failure.useFile", role: .secondary) { model.source = .file }
            }
            Spacer(minLength: 0)
            PickyHubButton(title: "common.cancel", role: .secondary, action: close)
            if PickyVaultImportPresentation.offersRetry(after: failure), model.source == .chrome {
                PickyHubButton(title: "vault.import.failure.retry", role: .primary) {
                    model.reset()
                    model.readChrome()
                }
            } else if model.source == .file {
                PickyHubButton(title: "vault.import.failure.anotherFile", role: .primary) { model.reset() }
            }
        }
    }

    // MARK: - Writing and the result

    private func importing(done: Int, total: Int) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text(verbatim: L10n.t("vault.import.importing.title"))
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            ProgressView(value: Double(done), total: Double(max(total, 1)))
                .progressViewStyle(.linear)
                .tint(PickyHubTheme.Colors.action)
                .accessibilityLabel(Text(verbatim: L10n.t("vault.import.importing.title")))
                .accessibilityValue(Text(verbatim: L10n.t("vault.import.importing.count", Int64(done), Int64(total))))
            caption(L10n.t("vault.import.importing.count", Int64(done), Int64(total)))
            caption(L10n.t("vault.import.importing.close"))
        }
    }

    private func finished(_ outcome: PickyVaultImportOutcome) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(alignment: .top, spacing: 10) { // design-token-exception: glyph-to-text gap of the proposal's result line
                Image(systemName: outcome.created + outcome.updated > 0 ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                    .pickyFont(size: 14)
                    .foregroundColor(outcome.created + outcome.updated > 0 ? PickyHubTheme.Colors.success : PickyHubTheme.Colors.warning)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) { // design-token-exception: title-to-detail gap of the proposal's result line
                    Text(verbatim: PickyVaultImportPresentation.finishedTitle(outcome))
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    if outcome.created > 0 {
                        detail(L10n.t("vault.import.done.off"))
                    }
                    if outcome.created > 0, outcome.updated > 0 {
                        detail(L10n.t("vault.import.done.updated", Int64(outcome.updated)))
                    }
                    if outcome.failed > 0 {
                        detail(L10n.t("vault.import.done.failed", Int64(outcome.failed)))
                    }
                    if let trashed = model.fileTrashed {
                        detail(L10n.t(trashed ? "vault.import.done.trashed" : "vault.import.done.trashFailed"))
                    }
                }
            }
            HStack {
                Spacer(minLength: 0)
                PickyHubButton(title: "vault.import.done.button", role: .primary, action: close)
            }
        }
    }

    // MARK: - Pieces

    private func footer(confirmTitle: String?, confirmEnabled: Bool, confirm: @escaping () -> Void) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Spacer(minLength: 0)
            PickyHubButton(title: "common.cancel", role: .secondary, action: close)
            if let confirmTitle {
                PickyHubButton(title: confirmTitle, role: .primary, isEnabled: confirmEnabled, titleIsLiteral: true, action: confirm)
            }
        }
    }

    private func guideRow(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) { // design-token-exception: number-to-text gap of the proposal's numbered notes
            Text(verbatim: "\(number)")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: 20, height: 20) // design-token-exception: numeral disc of the proposal's numbered notes
                .background(Circle().fill(PickyHubTheme.Colors.navHighlight))
                .accessibilityHidden(true)
            Text(verbatim: text)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private func stepRow(_ title: String, detail: String? = nil, state: PickyHubVaultImportStepState) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) { // design-token-exception: glyph-to-text gap of the proposal's progress list
            switch state {
            case .done:
                Image(systemName: "checkmark.circle.fill").foregroundColor(PickyHubTheme.Colors.success)
            case .running:
                Image(systemName: "circle.dotted").foregroundColor(PickyHubTheme.Colors.action)
            case .pending:
                Image(systemName: "circle").foregroundColor(PickyHubTheme.Colors.muted)
            }
            VStack(alignment: .leading, spacing: 2) { // design-token-exception: title-to-detail gap of the proposal's progress list
                Text(verbatim: title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: state == .running ? .semibold : .regular)
                    .foregroundColor(state == .pending ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                if let detail {
                    Text(verbatim: detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
        .pickyFont(size: 12)
        .accessibilityElement(children: .combine)
    }

    private func caption(_ text: String) -> some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func detail(_ text: String) -> some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

enum PickyHubVaultImportStepState { case done, running, pending }
