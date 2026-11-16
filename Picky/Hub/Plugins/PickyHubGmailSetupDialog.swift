//
//  PickyHubGmailSetupDialog.swift
//  Picky
//
//  The Gmail card's setup: why Gmail is connected through the user's own
//  Google Cloud project, then either a Pickle that does the console work in
//  Chrome, or four manual steps that end with the client file dropped here.
//  The file is checked and kept by agentd (`setGmailClient`), never by the app.
//

import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct PickyHubGmailSetupDialog: View {
    enum Method: Equatable { case pickle, manual }
    enum FileState: Equatable {
        case empty
        case checking
        case saved(projectId: String?)
        case rejected(String)
    }

    /// Opens on the manual steps (from "set up again" after a client stopped working, the steps are what is left to redo).
    var startsWithManualSteps = false
    let onCancel: () -> Void
    let onDelegate: () -> Void
    let onSubmitFile: (String) async -> PickyHubConnectorsViewModel.GmailClientFileOutcome
    let onConnect: () -> Void

    @State private var showsManualSteps = false
    @State private var method: Method = .pickle
    @State private var file: FileState = .empty
    @State private var isDropTargeted = false

    /// Google's client files are under 1 KB; anything this large is not one.
    private static let maximumFileBytes = 20_000

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if showsManualSteps || startsWithManualSteps {
                manualSteps
            } else {
                choice
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onAppear { showsManualSteps = startsWithManualSteps }
    }

    // MARK: Choice

    private var choice: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(title: L10n.t("hub.connectors.gmail.setup.title"), onClose: onCancel)
            Text("hub.connectors.gmail.setup.subtitle")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, DS.Spacing.space2)
            whyBox
                .padding(.top, PickyHubTheme.Spacing.field)
            VStack(spacing: DS.Spacing.space2) {
                PickyHubGmailSetupOption(
                    isSelected: method == .pickle,
                    title: L10n.t("hub.connectors.gmail.setup.pickle.title"),
                    badge: L10n.t("hub.connectors.gmail.setup.recommended"),
                    detail: L10n.t("hub.connectors.gmail.setup.pickle.detail")
                ) { method = .pickle }
                PickyHubGmailSetupOption(
                    isSelected: method == .manual,
                    title: L10n.t("hub.connectors.gmail.setup.manual.title"),
                    badge: nil,
                    detail: L10n.t("hub.connectors.gmail.setup.manual.detail")
                ) { method = .manual }
            }
            .padding(.top, PickyHubTheme.Spacing.field)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(
                    title: method == .pickle ? "hub.connectors.gmail.setup.pickle.confirm" : "hub.connectors.gmail.setup.next",
                    role: .primary
                ) {
                    if method == .pickle { onDelegate() } else { showsManualSteps = true }
                }
            }
            .padding(.top, PickyHubTheme.Spacing.field)
        }
    }

    private var whyBox: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "lock.shield")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .accessibilityHidden(true)
                Text("hub.connectors.gmail.why.title")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
            }
            Text("hub.connectors.gmail.why.body")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("hub.connectors.gmail.why.local")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
        .accessibilityElement(children: .combine)
    }

    // MARK: Manual steps

    private var manualSteps: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(title: L10n.t("hub.connectors.gmail.manual.title"), onClose: onCancel)
            Text("hub.connectors.gmail.manual.subtitle")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, DS.Spacing.space2)
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(PickyGmailSetup.ConsolePage.allCases.enumerated()), id: \.offset) { index, page in
                    PickyHubGmailSetupStepRow(number: index + 1, page: page)
                }
            }
            .padding(.top, PickyHubTheme.Spacing.field)
            dropZone
                .padding(.top, PickyHubTheme.Spacing.field)
            HStack(spacing: 8) {
                Button { onDelegate() } label: {
                    Text("hub.connectors.gmail.manual.switchToPickle")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.action)
                }
                .buttonStyle(.plain)
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.connectors.gmail.manual.connect", role: .primary, isEnabled: isSaved, action: onConnect)
            }
            .padding(.top, PickyHubTheme.Spacing.field)
        }
    }

    private var isSaved: Bool {
        if case .saved = file { return true }
        return false
    }

    private var dropZone: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: dropIcon)
                .pickyFont(size: 18, weight: .regular)
                .foregroundColor(dropIconColor)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                switch file {
                case .empty, .checking:
                    Text("hub.connectors.gmail.file.drop")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(action: chooseFile) {
                        Text("hub.connectors.gmail.file.choose")
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.action)
                    }
                    .buttonStyle(.plain)
                    .disabled(file == .checking)
                case .saved(let projectId):
                    Text("hub.connectors.gmail.file.saved")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(verbatim: projectId.map { L10n.t("hub.connectors.gmail.file.saved.project", $0) } ?? L10n.t("hub.connectors.gmail.file.saved.detail"))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                case .rejected(let message):
                    Text(verbatim: message)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.danger)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(action: chooseFile) {
                        Text("hub.connectors.gmail.file.chooseAgain")
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.action)
                    }
                    .buttonStyle(.plain)
                }
            }
            Spacer(minLength: 0)
            if file == .checking { ProgressView().controlSize(.small) }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .fill(isDropTargeted ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .stroke(dropBorderColor, style: StrokeStyle(lineWidth: 1, dash: isSaved ? [] : [5, 4]))
                .allowsHitTesting(false)
        )
        .dropDestination(for: URL.self) { urls, _ in
            guard let url = urls.first else { return false }
            submit(url)
            return true
        } isTargeted: { isDropTargeted = $0 }
        .accessibilityElement(children: .contain)
    }

    private var dropIcon: String {
        switch file {
        case .empty, .checking: "doc.badge.plus"
        case .saved: "checkmark.circle.fill"
        case .rejected: "xmark.octagon.fill"
        }
    }

    private var dropIconColor: Color {
        switch file {
        case .empty, .checking: PickyHubTheme.Colors.textTertiary
        case .saved: PickyHubTheme.Colors.success
        case .rejected: PickyHubTheme.Colors.danger
        }
    }

    private var dropBorderColor: Color {
        if isDropTargeted { return PickyHubTheme.Colors.action }
        if case .rejected = file { return PickyHubTheme.Colors.danger.opacity(0.6) }
        return PickyHubTheme.Colors.border
    }

    private func chooseFile() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.begin { response in
            guard response == .OK, let url = panel.url else { return }
            Task { @MainActor in submit(url) }
        }
    }

    private func submit(_ url: URL) {
        guard file != .checking else { return }
        // A dragged web link would make `Data(contentsOf:)` read the network on the main thread.
        guard url.isFileURL else {
            file = .rejected(L10n.t("hub.connectors.gmail.file.invalid"))
            return
        }
        // Check the size first so a huge file is never read into memory.
        if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > Self.maximumFileBytes {
            file = .rejected(L10n.t("hub.connectors.gmail.file.invalid"))
            return
        }
        let text: String
        do {
            let data = try Data(contentsOf: url)
            guard data.count <= Self.maximumFileBytes else {
                file = .rejected(L10n.t("hub.connectors.gmail.file.invalid"))
                return
            }
            text = String(decoding: data, as: UTF8.self)
        } catch {
            file = .rejected(L10n.t("hub.connectors.gmail.file.unreadable"))
            return
        }
        file = .checking
        Task { @MainActor in
            switch await onSubmitFile(text) {
            case .saved(let projectId): file = .saved(projectId: projectId)
            case .rejected(let message): file = .rejected(message)
            }
        }
    }
}

/// One of the two setup methods, drawn as a radio row.
private struct PickyHubGmailSetupOption: View {
    let isSelected: Bool
    let title: String
    let badge: String?
    let detail: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .pickyFont(size: 15, weight: .regular)
                    .foregroundColor(isSelected ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(verbatim: title)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        if let badge { PickyHubBadgePill(text: badge) }
                    }
                    Text(verbatim: detail)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
            }
            .padding(DS.Spacing.space3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(
                radius: PickyHubTheme.Radius.control,
                fill: isSelected ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.modal,
                border: isSelected ? PickyHubTheme.Colors.action.opacity(0.5) : PickyHubTheme.Colors.border
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}

/// A numbered manual step with a link to its console page.
private struct PickyHubGmailSetupStepRow: View {
    let number: Int
    let page: PickyGmailSetup.ConsolePage

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(verbatim: "\(number)")
                .pickyFont(size: 12, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
                .frame(width: 22, height: 22)
                .background(Circle().fill(PickyHubTheme.Colors.actionTint))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: L10n.t("hub.connectors.gmail.manual.step\(number).title"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: L10n.t("hub.connectors.gmail.manual.step\(number).detail"))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Button {
                guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
                NSWorkspace.shared.open(page.url)
            } label: {
                HStack(spacing: 3) {
                    Text("hub.connectors.gmail.manual.openConsole")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    Image(systemName: "arrow.up.right")
                        .pickyFont(size: 10, weight: .medium)
                        .accessibilityHidden(true)
                }
                .foregroundColor(PickyHubTheme.Colors.action)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isLink)
        }
    }
}
