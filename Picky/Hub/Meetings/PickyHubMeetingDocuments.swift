//
//  PickyHubMeetingDocuments.swift
//  Picky
//
//  The two documents the user writes on a meeting's notes tab, both Markdown: 맥락 (who is who, names, what the meeting is
//  for; the transcriber and the summary use it) and 메모 (anything the user wants to note, before, during, or after; the card adds a
//  timed line for each memo while recording, and the summary reads it). Each shows formatted, with checkboxes that can be ticked
//  in place, and opens the Markdown editor to change it. Saving runs nothing again by itself.
//

import SwiftUI

enum PickyHubMeetingDocumentKind {
    case context
    case memo

    var titleKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.title"
        case .memo: "hub.meetings.memo.title"
        }
    }

    var hintKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.hint"
        case .memo: "hub.meetings.memo.hint"
        }
    }

    var writeKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.write"
        case .memo: "hub.meetings.memo.write"
        }
    }

    var placeholderKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.placeholder"
        case .memo: "hub.meetings.memo.placeholder"
        }
    }
}

struct PickyHubMeetingDocumentSection: View {
    let kind: PickyHubMeetingDocumentKind
    /// The document as the Host has it now.
    let text: String?
    let isSaving: Bool
    /// The recording time to insert (`04:12`), while the meeting records; nil hides the toolbar's clock.
    var currentTime: (() -> String?)?
    /// Saves the text; `base` is the document the editor started from (memos only). Answers whether the Host took it.
    let onSave: (_ text: String, _ base: String?) async -> Bool
    /// Opens with the editor showing (render galleries).
    var startsEditing = false

    @State private var isEditing = false
    @State private var draft = ""
    @State private var base = ""
    @State private var editorHeight: CGFloat = 0
    @State private var controller = PickyMarkdownEditorController()

    private static let minimumEditorHeight: CGFloat = 84
    private static let maximumEditorHeight: CGFloat = 320

    private var saved: String { text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }

    /// Where the document stands against the one the editor opened with: the card added lines, or something else changed it.
    private var editState: PickyHubMeetingsPresentation.DocumentEditState {
        kind == .memo ? PickyHubMeetingsPresentation.documentEditState(base: base, current: text ?? "") : .unchanged
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(l10n: kind.titleKey)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if !isEditing, !saved.isEmpty {
                    Button(L10n.t("hub.meetings.document.edit")) { open() }
                        .buttonStyle(.borderless)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.action)
                }
            }
            if isEditing {
                editor
            } else if saved.isEmpty {
                Text(l10n: kind.hintKey)
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    PickyHubButton(title: kind.writeKey.key, role: .secondary, systemImage: "square.and.pencil", isBusy: isSaving) { open() }
                        .fixedSize()
                    Spacer(minLength: 0)
                }
            } else {
                PickyMarkdownDocumentView(markdown: saved, onToggleTask: { line in
                    guard let toggled = PickyMarkdownDocument.togglingTask(in: saved, line: line) else { return }
                    Task { _ = await onSave(toggled, kind == .memo ? saved : nil) }
                })
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
            }
        }
        .onAppear { if startsEditing, !isEditing { open() } }
    }

    private func open() {
        draft = saved
        base = text ?? ""
        isEditing = true
    }

    private func save() {
        guard !isSaving, editState != .changed else { return }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = self.base
        Task { @MainActor in
            if await onSave(text, kind == .memo ? base : nil) { isEditing = false }
        }
    }

    // MARK: - Editor

    private var editor: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            VStack(alignment: .leading, spacing: 0) {
                PickyMarkdownToolbar(controller: controller, currentTime: currentTime)
                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
                PickyMarkdownEditor(
                    text: $draft,
                    controller: controller,
                    onSubmit: save,
                    onCancel: { isEditing = false },
                    onMeasuredContentHeight: { editorHeight = $0 }
                )
                .frame(height: min(Self.maximumEditorHeight, max(Self.minimumEditorHeight, editorHeight)))
                .overlay(alignment: .topLeading) {
                    if draft.isEmpty {
                        Text(l10n: kind.placeholderKey)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .lineSpacing(3)
                            .allowsHitTesting(false)
                    }
                }
                .padding(.vertical, 10)
                .accessibilityLabel(Text(l10n: kind.titleKey))
                if editState != .unchanged {
                    editNotice.padding(.bottom, 10)
                }
            }
            .pickyHubInputChrome(isFocused: true, isMultiline: true)
            if kind == .context {
                Text(l10n: "hub.meetings.context.hint")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "common.save", isBusy: isSaving, isEnabled: editState != .changed, action: save)
                    .fixedSize()
                PickyHubButton(title: "common.cancel", role: .secondary) { isEditing = false }
                    .fixedSize()
                Spacer(minLength: 0)
                Text(l10n: "hub.meetings.document.shortcuts")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                    .accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder
    private var editNotice: some View {
        switch editState {
        case .unchanged:
            EmptyView()
        case .appended(let count):
            PickyHubMeetingDocumentNotice(symbol: "arrow.down.to.line", tone: .info, message: L10n.t("hub.meetings.document.appended", count))
        case .changed:
            VStack(alignment: .leading, spacing: 6) {
                PickyHubMeetingDocumentNotice(symbol: "exclamationmark.triangle", tone: .warning, message: L10n.t("hub.meetings.document.conflict"))
                PickyHubButton(title: "hub.meetings.document.reload", role: .secondary, systemImage: "arrow.clockwise") {
                    draft = text ?? ""
                    base = text ?? ""
                }
                .fixedSize()
            }
        }
    }
}

private struct PickyHubMeetingDocumentNotice: View {
    enum Tone { case info, warning }
    let symbol: String
    let tone: Tone
    let message: String

    private var color: Color { tone == .info ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.warning }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).pickyFont(size: 11, weight: .semibold).accessibilityHidden(true)
            Text(verbatim: message).fixedSize(horizontal: false, vertical: true)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(color)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(color.opacity(0.1)))
    }
}

/// The editor's buttons: heading, bold, bulleted list, checklist, and, while the meeting records, the current recording time.
private struct PickyMarkdownToolbar: View {
    let controller: PickyMarkdownEditorController
    let currentTime: (() -> String?)?

    var body: some View {
        HStack(spacing: 2) {
            button("textformat.size", "markdown.toolbar.heading") { controller.perform(.style(.heading)) }
            button("bold", "markdown.toolbar.bold") { controller.perform(.bold) }
            button("list.bullet", "markdown.toolbar.list") { controller.perform(.style(.bullet)) }
            button("checklist", "markdown.toolbar.task") { controller.perform(.style(.task)) }
            if let currentTime {
                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1, height: 14).padding(.horizontal, 4)
                button("clock", "markdown.toolbar.time") {
                    if let time = currentTime() { controller.perform(.insertTime(time)) }
                }
            }
            Spacer(minLength: 0)
            Text(l10n: "markdown.badge")
                .pickyFont(size: 11)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
        }
        .padding(.vertical, 6)
    }

    private func button(_ symbol: String, _ label: PickyL10nKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .pickyFont(size: 12, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: 26, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .help(label.resolved)
        .accessibilityLabel(Text(l10n: label))
    }
}

/// Under the two documents of a finished meeting: their changes apply the next time, so the notes or the transcript can be
/// made again here.
struct PickyHubMeetingRerunRow: View {
    let canSummarizeAgain: Bool
    let canTranscribeAgain: Bool
    let isSummarizing: Bool
    let isTranscribing: Bool
    let onSummarizeAgain: () -> Void
    let onTranscribeAgain: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(l10n: "hub.meetings.context.applyHint")
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if canSummarizeAgain {
                    PickyHubButton(title: "hub.meetings.context.resummarize", role: .secondary, systemImage: "text.badge.checkmark",
                                   isBusy: isSummarizing, action: onSummarizeAgain)
                        .fixedSize()
                }
                if canTranscribeAgain {
                    PickyHubButton(title: "hub.meetings.context.retranscribe", role: .secondary, systemImage: "waveform",
                                   isBusy: isTranscribing, action: onTranscribeAgain)
                        .fixedSize()
                }
                Spacer(minLength: 0)
            }
        }
    }
}
