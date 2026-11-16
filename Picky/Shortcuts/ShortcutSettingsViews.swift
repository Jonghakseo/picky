//
//  ShortcutSettingsViews.swift
//  Picky
//
//  Reusable bits that render the Shortcuts card in Hub settings: a small key-cap chip, a row that shows the current
//  shortcut + Change/Save/Cancel buttons, and an optional capture hint.
//

import AppKit
import SwiftUI

// MARK: - Single key cap

struct ShortcutKeyCapView: View {
    let cap: PickyShortcutKeyCap

    var body: some View {
        HStack(spacing: 4) {
            if let glyph = cap.glyph {
                Image(systemName: glyph)
                    .pickyFont(size: 9, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            Text(cap.label)
                .pickyFont(size: 11, weight: .semibold, design: .monospaced)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous)
                .fill(PickyHubTheme.Colors.canvas)
                .overlay(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous)
                        .stroke(PickyHubTheme.Colors.border.opacity(0.6), lineWidth: 0.5)
                )
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(cap.accessibilityLabel)
    }
}

// MARK: - Row

/// A single row inside the Shortcuts section. Owns its `ShortcutCaptureRecorder`
/// so two rows can capture independently. The host (Settings view) hands in the
/// persisted spec and a "save spec" callback that runs when the user confirms.
struct ShortcutSettingsRow: View {
    let title: String
    let subtitle: String
    let allowance: ShortcutCaptureRecorder.Allowance
    let currentSpec: PickyShortcutSpec
    let onSave: (PickyShortcutSpec) -> Void

    @StateObject private var recorder: ShortcutCaptureRecorder

    init(
        title: String,
        subtitle: String,
        allowance: ShortcutCaptureRecorder.Allowance,
        currentSpec: PickyShortcutSpec,
        onSave: @escaping (PickyShortcutSpec) -> Void
    ) {
        self.title = title
        self.subtitle = subtitle
        self.allowance = allowance
        self.currentSpec = currentSpec
        self.onSave = onSave
        _recorder = StateObject(wrappedValue: ShortcutCaptureRecorder(allowance: allowance))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSettingsRow(
                titleText: Text(verbatim: title),
                detailText: Text(verbatim: subtitle),
                controlMaxWidth: 420,
                showsDivider: !showsStatusMessage
            ) {
                HStack(spacing: DS.Spacing.space2) {
                    keyCapsRow
                    actionButtons
                }
            }
            if showsStatusMessage, let message = recorder.statusMessage {
                PickyHubSettingsRowContent {
                    Text(message)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var showsStatusMessage: Bool {
        recorder.isCapturing && recorder.statusMessage != nil
    }

    @ViewBuilder
    private var keyCapsRow: some View {
        let displayedSpec = recorder.isCapturing ? (recorder.draftSpec ?? currentSpec) : currentSpec
        let caps = displayedSpec.keyCaps
        if caps.isEmpty {
            Text("shortcuts.row.notSet")
                .pickyFont(size: 10.5, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
        } else {
            HStack(spacing: 6) {
                ForEach(caps) { cap in
                    ShortcutKeyCapView(cap: cap)
                }
            }
        }
    }

    @ViewBuilder
    private var actionButtons: some View {
        if recorder.isCapturing {
            HStack(spacing: 6) {
                Button("common.cancel") { recorder.cancel() }
                    .buttonStyle(ShortcutChipButtonStyle(kind: .secondary))
                    .keyboardShortcut(.escape, modifiers: [])

                Button("common.save") {
                    if let spec = recorder.commit() {
                        onSave(spec)
                    } else {
                        recorder.cancel()
                    }
                }
                .buttonStyle(ShortcutChipButtonStyle(kind: .primary))
                .disabled(recorder.draftSpec == nil)
            }
        } else {
            Button("common.change") { recorder.start() }
                .buttonStyle(ShortcutChipButtonStyle(kind: .secondary))
        }
    }
}

// MARK: - Button style

/// Matches `PickyHubButton` so Change, Cancel, and Save read like every other
/// settings action. A SwiftUI button keeps the Escape shortcut on Cancel.
struct ShortcutChipButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary }
    let kind: Kind
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
            .foregroundColor(kind == .primary ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(kind == .primary ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.canvas)
            )
            .overlay(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .stroke(kind == .primary ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1)
            )
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : PickyHubTheme.Control.disabledOpacity)
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
    }
}
