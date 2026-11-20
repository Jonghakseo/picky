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
    /// The meeting's materials (`PickyHubMeetingMaterials.swift`). They have a section of their own; here they are only the third
    /// thing whose change offers to write the notes again.
    case materials

    var titleKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.title"
        case .memo: "hub.meetings.memo.title"
        case .materials: "hub.meetings.materials.title"
        }
    }

    var hintKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.hint"
        case .memo: "hub.meetings.memo.hint"
        case .materials: "hub.meetings.materials.hint"
        }
    }

    var writeKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.write"
        case .memo: "hub.meetings.memo.write"
        case .materials: "hub.meetings.materials.addFirst"
        }
    }

    var placeholderKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.placeholder"
        case .memo: "hub.meetings.memo.placeholder"
        case .materials: "hub.meetings.materials.placeholder"
        }
    }

    /// The line that offers to write the notes again right after this document was saved.
    var changedKey: PickyL10nKey {
        switch self {
        case .context: "hub.meetings.context.changed"
        case .memo: "hub.meetings.memo.changed"
        case .materials: "hub.meetings.materials.changed"
        }
    }
}

/// The one line that stands for 맥락, 메모, and 자료 on a meeting with notes: a chevron, the title, and the first words of what is
/// written. Opening it shows them; with them open it is only their heading.
struct PickyHubMeetingDocumentsToggleRow: View {
    let isExpanded: Bool
    /// The collapsed row's preview (`PickyHubMeetingMaterialsPresentation.documentsPreview`); nil when there is nothing.
    let preview: String?
    /// Materials whose link could not be read: said while the row is folded, so a failure is not hidden under it.
    var unreadMaterials = 0
    let onToggle: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    /// The row's inner inset, the same open or folded so the chevron does not move; the open sections are indented by it too.
    static let horizontalInset: CGFloat = 12

    var body: some View {
        Button(action: onToggle) {
            HStack(spacing: 8) {
                Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                    .pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold)
                    .frame(width: 10)
                    .accessibilityHidden(true)
                Text(l10n: "hub.meetings.docs.title")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                if !isExpanded, let preview {
                    Text(verbatim: preview)
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 0)
                if !isExpanded, unreadMaterials > 0 {
                    HStack(spacing: 4) {
                        Image(systemName: "exclamationmark.triangle.fill").pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold).accessibilityHidden(true)
                        Text(verbatim: L10n.t("hub.meetings.materials.unread", Int64(unreadMaterials)))
                    }
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.warning)
                    .fixedSize()
                }
            }
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .padding(.horizontal, Self.horizontalInset)
            .frame(maxWidth: .infinity, minHeight: PickyHubTheme.Control.minimumHeight, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isExpanded ? (isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear) : PickyHubTheme.Colors.surface)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .accessibilityLabel(Text(l10n: "hub.meetings.docs.title"))
        .accessibilityValue(Text(l10n: isExpanded ? "common.expanded" : "common.collapsed"))
    }
}

/// After the user saved 맥락 or 메모 on a meeting with notes: says so and offers to write the notes again with it.
struct PickyHubMeetingDocumentOffer: View {
    let kind: PickyHubMeetingDocumentKind
    let isBusy: Bool
    let onSummarizeAgain: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "info.circle")
                .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            Text(l10n: kind.changedKey)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            PickyHubButton(title: "hub.meetings.context.resummarize", role: .secondary, systemImage: "text.badge.checkmark", isBusy: isBusy, action: onSummarizeAgain)
                .fixedSize()
        }
        .padding(.horizontal, PickyHubTheme.Panel.inset)
        .padding(.vertical, PickyHubTheme.Panel.rowVertical)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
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
                .padding(PickyHubTheme.Panel.inset)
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
                .padding(.vertical, DS.Spacing.space2)
                .accessibilityLabel(Text(l10n: kind.titleKey))
                if editState != .unchanged {
                    editNotice.padding(.bottom, DS.Spacing.space2)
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
            Image(systemName: symbol).pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold).accessibilityHidden(true)
            Text(verbatim: message).fixedSize(horizontal: false, vertical: true)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(color)
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, DS.Spacing.space2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).fill(color.opacity(0.1)))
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
                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1, height: 14).padding(.horizontal, DS.Spacing.space1)
                button("clock", "markdown.toolbar.time") {
                    if let time = currentTime() { controller.perform(.insertTime(time)) }
                }
            }
            Spacer(minLength: 0)
            Text(l10n: "markdown.badge")
                .pickyFont(size: PickyHubTheme.Typography.glyph)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
        }
        .padding(.vertical, DS.Spacing.space1)
    }

    private func button(_ symbol: String, _ label: PickyL10nKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .pickyFont(size: PickyHubTheme.Typography.glyphButton, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: 26, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .help(label.resolved)
        .accessibilityLabel(Text(l10n: label))
    }
}
