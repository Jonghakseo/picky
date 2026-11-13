//
//  PickyHubVaultOtpDialog.swift
//  Picky
//
//  Adds an OTP to a login (docs/vault-implementation.md 10): either handed to Picky ("Picky opens the site's 2-step verification,
//  reads its QR, and types the confirmation code") or put in by hand, from a QR image (dropped, picked, pasted, or found on the
//  screen) or from the setup key or `otpauth://` link. Once a key is read the dialog shows who it is for and the code it makes now,
//  and "Add" keeps the seed in the Keychain (PickyVaultStore.registerOtp). The seed lives in this dialog's state until then.
//

import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Puts text on the clipboard, marked as concealed so clipboard histories that honor the convention skip it.
@MainActor
func copyToClipboard(_ text: String) {
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    pasteboard.setString(text, forType: .string)
    pasteboard.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
}

// MARK: - Current code

/// "OTP  482 913  18s  Copy": the code now, counted down from the seed once a second (a clock, not an animation).
struct PickyHubVaultOtpCodeRow: View {
    let label: String
    let totp: PickyTOTP
    let onCopy: (String) -> Void

    /// The clock ticks on whole seconds, which is where every period (a whole number of seconds from the Unix epoch) turns over, so
    /// the code on screen changes within a moment of its second and a past code is not shown for most of one.
    private static var wholeSecond: Date { Date(timeIntervalSince1970: Date().timeIntervalSince1970.rounded(.down)) }

    var body: some View {
        TimelineView(.periodic(from: Self.wholeSecond, by: 1)) { context in
            let preview = PickyVaultOtpPreview(totp: totp)
            let seconds = preview.secondsRemaining(at: context.date)
            PickyHubVaultSummaryRow(label: label, value: preview.code(at: context.date)) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    HStack(spacing: 4) { // design-token-exception: glyph-to-seconds gap of the proposal's code row
                        Image(systemName: "timer")
                            .pickyFont(size: 11)
                            .accessibilityHidden(true)
                        Text(verbatim: L10n.t("vault.otp.seconds", Int64(seconds)))
                            .pickyFont(size: PickyHubTheme.Typography.caption)
                            .monospacedDigit()
                    }
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityElement(children: .combine)
                    // The code of the moment of the press, not of the last tick: a tick can be a second old, and a period may have turned since.
                    PickyHubTextLink(title: "vault.detail.otp.copy") { onCopy(totp.code(at: Date())) }
                }
            }
        }
    }
}

// MARK: - Dialog

struct PickyHubVaultOtpDialog: View {
    @ObservedObject var store: PickyVaultStore
    let item: PickyVaultItem
    var actions: PickyHubVaultActions?
    /// Back to the item's detail.
    let onClose: () -> Void

    private enum Source { case image, key }
    private enum Delegation: Equatable {
        case idle, sending
        case sent(PickyVaultOtpDelegation)
        case failed
    }

    @State private var source = Source.image
    @State private var keyText = ""
    @State private var preview: PickyVaultOtpPreview?
    @State private var readFrom = Source.image
    @State private var issue: PickyVaultOtpIssue?
    @State private var failure: String?
    @State private var isReadingScreen = false
    @State private var isAdding = false
    @State private var isDropTargeted = false
    @State private var delegation = Delegation.idle

    /// `preloadedPreview` and `preloadedDelegation`: states to show on open (a render of the dialog after a key was read, or after
    /// the registration was handed over).
    init(
        store: PickyVaultStore,
        item: PickyVaultItem,
        actions: PickyHubVaultActions?,
        preloadedPreview: PickyVaultOtpPreview? = nil,
        preloadedDelegation: PickyVaultOtpDelegation? = nil,
        onClose: @escaping () -> Void
    ) {
        self.store = store
        self.item = item
        self.actions = actions
        self.onClose = onClose
        _preview = State(initialValue: preloadedPreview)
        _delegation = State(initialValue: preloadedDelegation.map { .sent($0) } ?? .idle)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: item.name, title: L10n.t("vault.otp.add.title"), onClose: onClose)
            if let preview {
                previewBody(preview)
            } else {
                entryBody
            }
            if let message = failure ?? (preview == nil ? issue?.message : nil) {
                PickyHubInlineStatus(tone: .error, message: message)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isAdding, action: onClose)
                if preview != nil {
                    PickyHubButton(title: "vault.otp.add.confirm", role: .primary, isBusy: isAdding, action: add)
                }
            }
        }
    }

    // MARK: Entry

    @ViewBuilder
    private var entryBody: some View {
        if actions != nil { delegateCard }
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubVaultSectionTitle(title: L10n.t("vault.otp.manual.title"))
            HStack {
                PickyHubVaultSegmentedControl(
                    options: [
                        .init(value: Source.image, title: L10n.t("vault.otp.source.image")),
                        .init(value: Source.key, title: L10n.t("vault.otp.source.key")),
                    ],
                    selection: $source,
                    accessibilityLabel: L10n.t("vault.otp.source.label")
                )
                Spacer(minLength: 0)
            }
            switch source {
            case .image: imageZone
            case .key: keyField
            }
            caution
        }
        .onChange(of: source) { _, _ in
            issue = nil
            failure = nil
        }
    }

    // MARK: Hand it to an agent

    private var delegate: PickyVaultOtpDelegate { PickyVaultOtpDelegate(subject: item.subject) }

    private var delegateCard: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(spacing: 6) { // design-token-exception: glyph-to-title gap of the proposal's hand-over card
                Image(systemName: "sparkles")
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .accessibilityHidden(true)
                Text(verbatim: L10n.t(delegate == .main ? "vault.otp.delegate.title.main" : "vault.otp.delegate.title.pickle"))
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
            }
            switch delegation {
            case .sent(let who):
                Text(verbatim: L10n.t(who == .main ? "vault.otp.delegate.sent" : "vault.otp.delegate.sent.pickle"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: L10n.t("vault.otp.delegate.sent.hint"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    switch who {
                    case .main:
                        PickyHubButton(title: "vault.otp.delegate.openConversation", role: .primary) { open(who) }
                    case .pickle:
                        PickyHubButton(title: "vault.otp.delegate.openPickle", role: .primary) { open(who) }
                    }
                }
            default:
                Text(verbatim: L10n.t("vault.otp.delegate.body"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: L10n.t(item.enabled ? "vault.otp.delegate.caution" : "vault.otp.delegate.off"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                if delegation == .failed {
                    PickyHubInlineStatus(tone: .error, message: L10n.t("vault.otp.delegate.failed"))
                }
                PickyHubButton(
                    title: delegate == .main ? "vault.otp.delegate.action.main" : "vault.otp.delegate.action.pickle",
                    role: .primary,
                    isBusy: delegation == .sending,
                    isEnabled: item.enabled,
                    action: hand
                )
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.actionTint)
    }

    private func hand() {
        guard let actions, delegation != .sending else { return }
        delegation = .sending
        Task { @MainActor in
            do {
                delegation = .sent(try await actions.delegateOtp(item))
            } catch {
                delegation = .failed
            }
        }
    }

    private func open(_ who: PickyVaultOtpDelegation) {
        switch who {
        case .main: actions?.openConversation()
        case .pickle(let id): actions?.openPickle(id)
        }
    }

    // MARK: Direct entry

    /// The drop zone: an image dropped on it, picked from a file, pasted from the clipboard (a screenshot taken to the clipboard goes in
    /// with one paste), or found on the screen.
    private var imageZone: some View {
        VStack(spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: "qrcode.viewfinder")
                .pickyFont(size: 22, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            Text(verbatim: L10n.t("vault.otp.image.title"))
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Text(verbatim: L10n.t("vault.otp.image.detail"))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "vault.otp.image.choose", role: .secondary, action: chooseFile)
                PickyHubButton(title: "vault.otp.image.paste", role: .secondary, action: pasteFromClipboard)
                    .keyboardShortcut("v", modifiers: .command)
                if let finder = actions?.findQROnScreen {
                    PickyHubButton(title: "vault.otp.image.screen", role: .secondary, isBusy: isReadingScreen) { readScreen(finder) }
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(PickyHubTheme.Spacing.cardInset)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .fill(isDropTargeted ? PickyHubTheme.Colors.actionTint : Color.clear)
        )
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .strokeBorder(isDropTargeted ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, style: StrokeStyle(lineWidth: 1, dash: [5, 4])) // design-token-exception: dashed drop-zone outline of the proposal
                .allowsHitTesting(false)
        )
        .onDrop(of: [.fileURL, .image], isTargeted: $isDropTargeted, perform: drop)
        .onPasteCommand(of: [.image, .fileURL, .plainText]) { _ in pasteFromClipboard() }
    }

    private var keyField: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            PickyHubVaultField(title: L10n.t("vault.otp.key.title"), hint: L10n.t("vault.otp.key.hint")) {
                PickyHubVaultTextField(
                    text: $keyText,
                    placeholder: "JBSWY3DPEHPK3PXP",
                    accessibilityLabel: L10n.t("vault.otp.key.title"),
                    monospaced: true,
                    isInvalid: issue != nil
                )
            }
            HStack {
                Spacer(minLength: 0)
                PickyHubButton(title: "vault.otp.key.read", role: .secondary, isEnabled: !keyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, action: readKey)
            }
        }
    }

    private var caution: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) { // design-token-exception: glyph-to-text gap of the proposal's notice line
            Image(systemName: "exclamationmark.circle")
                .pickyFont(size: 12)
                .foregroundColor(PickyHubTheme.Colors.warning)
                .accessibilityHidden(true)
            Text(verbatim: L10n.t("vault.otp.caution"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Read

    @ViewBuilder
    private func previewBody(_ preview: PickyVaultOtpPreview) -> some View {
        HStack(spacing: 8) { // design-token-exception: glyph-to-text gap of the proposal's read-result line
            Image(systemName: "checkmark.circle.fill")
                .pickyFont(size: 13)
                .foregroundColor(PickyHubTheme.Colors.success)
                .accessibilityHidden(true)
            Text(verbatim: L10n.t(readFrom == .image ? "vault.otp.read.image" : "vault.otp.read.key"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Spacer(minLength: 0)
            PickyHubTextLink(title: readFrom == .image ? "vault.otp.read.another.image" : "vault.otp.read.another.key") {
                self.preview = nil
                source = readFrom
                failure = nil
                issue = nil
            }
        }
        PickyHubVaultSummaryBox {
            PickyHubVaultSummaryRow(label: L10n.t("vault.otp.issuer"), value: preview.issuer ?? L10n.t("vault.otp.unknown"), monospaced: false)
            PickyHubVaultSummaryRow(label: L10n.t("vault.otp.account"), value: preview.account ?? L10n.t("vault.otp.unknown"))
            PickyHubVaultSummaryRow(label: L10n.t("vault.otp.method.label"), value: preview.methodText, monospaced: false)
            PickyHubVaultOtpCodeRow(label: L10n.t("vault.otp.current"), totp: preview.totp) { copyToClipboard($0) }
        }
        caution
        Text(verbatim: L10n.t("vault.otp.confirm.hint"))
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func show(_ result: Result<PickyTOTP, PickyVaultOtpIssue>, from origin: Source) {
        switch result {
        case .success(let totp):
            readFrom = origin
            issue = nil
            failure = nil
            preview = PickyVaultOtpPreview(totp: totp)
        case .failure(let found):
            issue = found
            failure = nil
        }
    }

    private func readKey() {
        show(PickyVaultOtpInput.totp(fromText: keyText), from: .key)
        // The key was read; what was typed is not needed any more.
        if preview != nil { keyText = "" }
    }

    private func chooseFile() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        show(PickyVaultOtpInput.totp(fromFileAt: url), from: .image)
    }

    private func pasteFromClipboard() {
        // A setup key pasted into the picture tab is read as a key, and the dialog says so.
        let read = PickyVaultOtpInput.read(fromPasteboard: .general)
        show(read.result, from: read.origin == .text ? .key : .image)
    }

    private func drop(_ providers: [NSItemProvider]) -> Bool {
        guard let provider = providers.first else { return false }
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                let result = url.map { PickyVaultOtpInput.totp(fromFileAt: $0) } ?? .failure(.dropUnreadable)
                Task { @MainActor in show(result, from: .image) }
            }
            return true
        }
        if provider.canLoadObject(ofClass: NSImage.self) {
            _ = provider.loadObject(ofClass: NSImage.self) { object, _ in
                let result = (object as? NSImage).map { PickyVaultOtpInput.totp(fromImage: $0) } ?? .failure(.dropUnreadable)
                Task { @MainActor in show(result, from: .image) }
            }
            return true
        }
        return false
    }

    private func readScreen(_ finder: @escaping () async -> Result<PickyTOTP, PickyVaultOtpIssue>) {
        guard !isReadingScreen else { return }
        isReadingScreen = true
        issue = nil
        Task { @MainActor in
            defer { isReadingScreen = false }
            show(await finder(), from: .image)
        }
    }

    // MARK: Add

    private func add() {
        guard let preview, !isAdding else { return }
        isAdding = true
        failure = nil
        // An item whose seed this Mac lost keeps the approval it had; a first OTP starts at the Host's default.
        let keptSettings = item.otp
        Task { @MainActor in
            defer { isAdding = false }
            do {
                try await store.registerOtp(itemID: item.id, totp: preview.totp, settings: keptSettings)
                onClose()
            } catch {
                failure = PickyVaultErrorText.message(for: error)
            }
        }
    }
}
