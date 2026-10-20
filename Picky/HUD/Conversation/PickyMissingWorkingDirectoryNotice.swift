//
//  PickyMissingWorkingDirectoryNotice.swift
//  Picky
//
//  Shown above the composer when a message was refused because the Pickle's
//  working folder no longer exists (for example a git worktree removed after
//  its PR merged). Picky never creates or swaps folders on its own; the user
//  picks one of the two ways to continue, and the typed message stays in the
//  composer to send afterwards.
//

import AppKit
import SwiftUI

struct PickyMissingWorkingDirectoryNotice: View {
    let metaStore: PickySessionMetaStore
    let commands: any PickySessionCommands
    let onRecovered: () -> Void

    @State private var isRecovering = false
    @State private var failure: String?
    @State private var isFolderPickerPresented = false
    /// The macOS folder panel this notice opened, so it closes when the notice goes away.
    @State private var isFolderPanelOpen = false

    private var metadata: PickySessionMetadata? { Self.metadata(metaStore) }

    /// Without the Pickle's folder there is nothing to offer; the composer keeps the plain reason.
    static func canRender(_ metaStore: PickySessionMetaStore) -> Bool { metadata(metaStore)?.cwd != nil }

    private static func metadata(_ metaStore: PickySessionMetaStore) -> PickySessionMetadata? {
        guard case .loaded(let metadata) = metaStore.metadataState else { return nil }
        return metadata
    }

    var body: some View {
        if let metadata, let cwd = metadata.cwd {
            content(sessionID: metadata.id, cwd: cwd)
        }
    }

    private func content(sessionID: String, cwd: String) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Image(systemName: "folder.badge.questionmark")
                    .foregroundStyle(DS.Colors.warningText)
                    .accessibilityHidden(true)
                Text(L10n.t("hud.workingFolder.missing.title"))
                    .pickyFont(size: 12.5, weight: .semibold)
                    .foregroundStyle(DS.Colors.textPrimary)
            }
            Text((cwd as NSString).abbreviatingWithTildeInPath)
                .pickyFont(size: 11, design: .monospaced)
                .foregroundStyle(DS.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
                .textSelection(.enabled)
                .help(cwd)
            Text(L10n.t("hud.workingFolder.missing.message"))
                .pickyFont(size: 12)
                .foregroundStyle(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if let failure {
                Label(failure, systemImage: "exclamationmark.triangle")
                    .pickyFont(size: 12)
                    .foregroundStyle(DS.Colors.destructiveText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            PickyQuestionChipFlowLayout(spacing: DS.Spacing.space2) {
                Button(L10n.t("hud.workingFolder.chooseOther")) {
                    isFolderPickerPresented = true
                }
                .buttonStyle(PickyQuestionPrimaryButtonStyle(isBusy: isRecovering))
                .recentPickleFolderPicker(
                    isPresented: $isFolderPickerPresented,
                    arrowEdge: .bottom,
                    // Checked on disk only while the picker is open: typing re-renders the composer.
                    pinnedPickleCwds: isFolderPickerPresented
                        ? PickyRecentPickleFolderPolicy.visiblePinnedCwds(commands.pinnedPickleCwds, exists: Self.isExistingDirectory) : [],
                    recentPickleCwds: isFolderPickerPresented
                        ? PickyRecentPickleFolderPolicy.visibleRecentCwds(
                            commands.recentPickleCwds, pinned: commands.pinnedPickleCwds, exists: Self.isExistingDirectory) : [],
                    onCreatePickleInRecentFolder: { folder in recover(sessionID: sessionID, cwd: folder) },
                    onChooseFolder: { chooseFolder(sessionID: sessionID) },
                    onRemoveRecentPickleFolder: commands.removeRecentPickleFolder,
                    onPinPickleFolder: commands.pinPickleFolder,
                    onUnpinPickleFolder: commands.unpinPickleFolder,
                    onReorderPinnedPickleFolders: commands.reorderPinnedPickleFolders,
                    purpose: .continuePickle
                )
                Button(L10n.t("hud.workingFolder.recreate")) {
                    recover(sessionID: sessionID, cwd: nil)
                }
                .buttonStyle(PickyQuestionSecondaryButtonStyle())
            }
            .disabled(isRecovering)
            .padding(.top, 2)
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                .fill(DS.Colors.surface2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                .strokeBorder(DS.Colors.borderSubtle, lineWidth: 0.5)
        )
        .accessibilityElement(children: .contain)
        // Switching Pickles removes the notice; a panel left open would act without visible feedback.
        .onDisappear {
            if isFolderPanelOpen { PickyHUDWorkingFolderPickerCoordinator.shared.cancelSelection() }
        }
    }

    /// The buttons stay disabled while the panel is open, so a second choice cannot race the first.
    private func chooseFolder(sessionID: String) {
        guard !isRecovering else { return }
        NSApp.activate(ignoringOtherApps: true)
        isRecovering = true
        let started = PickyHUDWorkingFolderPickerCoordinator.shared.beginSelection(copy: .continuePickle, onSelection: { url in
            isFolderPanelOpen = false
            isRecovering = false
            recover(sessionID: sessionID, cwd: url.path)
        }, onCancel: {
            isFolderPanelOpen = false
            isRecovering = false
        })
        isFolderPanelOpen = started
        if !started { isRecovering = false }
    }

    private func recover(sessionID: String, cwd: String?) {
        guard !isRecovering else { return }
        isRecovering = true
        failure = nil
        Task { @MainActor in
            defer { isRecovering = false }
            do {
                try await commands.recoverWorkingDirectory(sessionID: sessionID, cwd: cwd)
                onRecovered()
            } catch {
                failure = L10n.t("hud.workingFolder.recoverFailed", error.localizedDescription)
            }
        }
    }

    private static func isExistingDirectory(_ path: String) -> Bool {
        var isDirectory: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
    }
}
