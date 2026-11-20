//
//  PickyHubMeetingMaterials.swift
//  Picky
//
//  자료, the third thing the user gives a meeting on its notes tab, under 맥락 and 메모: links Picky read and boiled down to a short
//  text, and texts the user wrote. The briefing before the meeting and the notes after it read them. A link written in the memo or
//  the context shows up here by itself and leaves with the link; the rest are added and removed here. The Host keeps the materials
//  and reads the links (`setMeetingMemo`, `addMeetingMaterial`, ...); this view shows them and sends the commands.
//

import SwiftUI

// MARK: - Presentation

enum PickyHubMeetingMaterialsPresentation {
    /// The longest text one material keeps (`MEETING_MATERIAL_TEXT_MAX_CHARS` on the Host).
    static let textLimit = 8000

    /// What a link's row is called and drawn with, from the link's host. Display only: which links can be read is decided by the
    /// tools the Task worker has, so a host that is not listed here reads the same and shows under its own name.
    struct Source: Equatable {
        let name: String
        let symbol: String
    }

    private static let knownSources: [(suffix: String, pathPrefix: String?, source: Source)] = [
        ("notion.so", nil, Source(name: "Notion", symbol: "doc.text")),
        ("notion.site", nil, Source(name: "Notion", symbol: "doc.text")),
        ("slack.com", nil, Source(name: "Slack", symbol: "bubble.left.and.bubble.right")),
        ("github.com", nil, Source(name: "GitHub", symbol: "chevron.left.forwardslash.chevron.right")),
        ("atlassian.net", "/wiki", Source(name: "Confluence", symbol: "doc.text")),
        ("atlassian.net", nil, Source(name: "Jira", symbol: "checklist")),
        ("linear.app", nil, Source(name: "Linear", symbol: "checklist")),
        ("docs.google.com", nil, Source(name: "Google Docs", symbol: "doc.text")),
        ("drive.google.com", nil, Source(name: "Google Drive", symbol: "folder")),
        ("figma.com", nil, Source(name: "Figma", symbol: "square.on.circle")),
    ]

    /// nil for a text that belongs to no link.
    static func source(of material: PickyMeetingMaterial) -> Source? {
        guard let link = material.url, let url = URL(string: link), let host = url.host?.lowercased() else { return nil }
        for known in knownSources where host == known.suffix || host.hasSuffix(".\(known.suffix)") {
            if let prefix = known.pathPrefix, !url.path.hasPrefix(prefix) { continue }
            return known.source
        }
        return Source(name: host.hasPrefix("www.") ? String(host.dropFirst(4)) : host, symbol: "globe")
    }

    static func symbol(of material: PickyMeetingMaterial) -> String {
        // A link nobody read yet is only a link, whatever its host.
        if material.url != nil, material.state != .read { return "link" }
        return source(of: material)?.symbol ?? "text.alignleft"
    }

    static func originLabel(_ origin: PickyMeetingMaterial.Origin) -> String {
        switch origin {
        case .memo: L10n.t("hub.meetings.materials.origin.memo")
        case .context: L10n.t("hub.meetings.materials.origin.context")
        case .briefing: L10n.t("hub.meetings.materials.origin.briefing")
        case .added: L10n.t("hub.meetings.materials.origin.added")
        }
    }

    /// The line under a material's title: where it is from, who put it there, and when it was read or written.
    static func meta(
        _ material: PickyMeetingMaterial, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale
    ) -> String {
        var parts: [String] = []
        if let source = source(of: material) { parts.append(source.name) }
        let isUserText = material.state == .read && material.textBy == .user
        if isUserText {
            parts.append(L10n.t("hub.meetings.materials.source.text"))
        } else {
            parts.append(originLabel(material.origin))
        }
        if material.state == .read, let readAt = material.readAt {
            let when = moment(readAt, now: now, calendar: calendar, locale: locale)
            parts.append(L10n.t(isUserText ? "hub.meetings.materials.addedAt" : "hub.meetings.materials.readAt", when))
        }
        return parts.joined(separator: " · ")
    }

    /// The time of day for today, the day and the time for any other day.
    static func moment(_ date: Date, now: Date, calendar: Calendar, locale: Locale) -> String {
        let time = PickyHubMeetingsPresentation.timeOfDay(date, calendar: calendar, locale: locale)
        if calendar.isDate(date, inSameDayAs: now) { return time }
        let day = date.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month().day())
        return "\(day) \(time)"
    }

    static func failureMessage(_ failure: PickyMeetingMaterial.Failure?) -> String {
        switch failure {
        case .noTool: L10n.t("hub.meetings.materials.failure.noTool")
        case .noAccess: L10n.t("hub.meetings.materials.failure.noAccess")
        case .notFound: L10n.t("hub.meetings.materials.failure.notFound")
        case .timedOut: L10n.t("hub.meetings.materials.failure.timedOut")
        case .failed, nil: L10n.t("hub.meetings.materials.failure.failed")
        }
    }

    /// A link in the memo or the context leaves when the user deletes it there, so only the others can be removed here.
    static func canRemove(_ material: PickyMeetingMaterial) -> Bool {
        material.origin == .added || material.origin == .briefing
    }

    /// A link Picky read, or failed to: it can be read again. A text the user wrote is theirs to edit instead.
    static func canReadAgain(_ material: PickyMeetingMaterial) -> Bool {
        material.url != nil && material.state != .reading && material.textBy != .user
    }

    static func hasUserText(_ material: PickyMeetingMaterial) -> Bool {
        material.state == .read && material.textBy == .user
    }

    static func unreadCount(_ materials: [PickyMeetingMaterial]) -> Int {
        materials.filter { $0.state == .failed }.count
    }

    /// The folded row's one line: the first line of the context and of the memo, then how many materials there are. nil when the
    /// meeting has none of the three.
    static func documentsPreview(context: String?, memo: String?, materials: [PickyMeetingMaterial]) -> String? {
        var parts = [PickyHubMeetingsPresentation.documentsPreview(context: context, memo: memo)].compactMap { $0 }
        if !materials.isEmpty { parts.append(L10n.t("hub.meetings.materials.count", Int64(materials.count))) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// What the notes read of the materials: the text of each one that has a text. When this changes on a meeting with notes, the
    /// notes are older than the materials.
    static func readTexts(_ materials: [PickyMeetingMaterial]) -> [String: String] {
        Dictionary(uniqueKeysWithValues: materials.compactMap { material in
            material.state == .read ? material.text.map { (material.id, $0) } : nil
        })
    }

    static func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func isTooLong(_ text: String) -> Bool {
        trimmed(text).count > textLimit
    }
}

// MARK: - Section

struct PickyHubMeetingMaterialsSection: View {
    /// The icon column of a row and the gap after it: the lines under a title start this far in, and so does the rule between rows.
    static let iconColumn: CGFloat = 20
    static let titleIndent = iconColumn + DS.Spacing.space2
    struct Actions {
        /// Adds a link or a text. Answers whether the Host took it, so the field keeps the words when not.
        var add: (String) async -> Bool = { _ in false }
        var remove: (String) -> Void = { _ in }
        var readAgain: (String) -> Void = { _ in }
        /// Saves the user's own text for a material (its id, the text).
        var saveText: (String, String) async -> Bool = { _, _ in false }
    }

    let materials: [PickyMeetingMaterial]
    let actions: Actions
    /// The time rows are dated against (render galleries); the clock when nil.
    var now: Date? = nil
    /// Opens with these rows expanded, the add field open, or a row's text field open (render galleries).
    var startsExpanded: Set<String> = []
    var startsAdding = false
    var startsWriting: String? = nil

    @State private var expanded: Set<String> = []
    @State private var isAdding = false
    @State private var addDraft = ""
    /// The material whose text the user is writing, and the text.
    @State private var writingID: String?
    @State private var textDraft = ""
    @State private var isSaving = false
    @FocusState private var focus: Field?
    @Environment(\.openURL) private var openURL

    private enum Field: Hashable { case add, text }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(l10n: "hub.meetings.materials.title")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if !materials.isEmpty, !isAdding {
                    PickyHubMeetingMaterialLink(title: "hub.meetings.materials.add") { openAddForm() }
                }
            }
            if materials.isEmpty, !isAdding {
                Text(l10n: "hub.meetings.materials.hint")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    PickyHubButton(title: "hub.meetings.materials.addFirst", role: .secondary, systemImage: "plus") { openAddForm() }
                        .fixedSize()
                    Spacer(minLength: 0)
                }
            }
            if !materials.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(materials.enumerated()), id: \.element.id) { index, material in
                        row(material)
                        if index < materials.count - 1 {
                            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1).padding(.leading, PickyHubTheme.Panel.inset + Self.titleIndent)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
            }
            if isAdding { addForm.padding(.top, materials.isEmpty ? 0 : 6) }
        }
        .onAppear {
            expanded.formUnion(startsExpanded)
            if startsAdding { isAdding = true }
            if let startsWriting, let material = materials.first(where: { $0.id == startsWriting }) { openTextForm(material) }
        }
    }

    // MARK: Rows

    @ViewBuilder
    private func row(_ material: PickyMeetingMaterial) -> some View {
        let isOpen = expanded.contains(material.id)
        let hasText = material.state == .read
        VStack(alignment: .leading, spacing: 8) {
            if hasText, writingID != material.id {
                Button { toggle(material.id) } label: { header(material, isOpen: isOpen) }
                    .buttonStyle(.plain)
                    .accessibilityValue(Text(l10n: isOpen ? "common.expanded" : "common.collapsed"))
            } else {
                header(material, isOpen: false)
            }
            if writingID == material.id {
                textForm(material).padding(.leading, Self.titleIndent)
            } else if material.state == .failed {
                links(material).padding(.leading, Self.titleIndent)
            } else if hasText, isOpen {
                detail(material).padding(.leading, Self.titleIndent)
            }
        }
        .padding(.horizontal, PickyHubTheme.Panel.inset)
        .padding(.vertical, PickyHubTheme.Panel.rowVertical)
    }

    private func header(_ material: PickyMeetingMaterial, isOpen: Bool) -> some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2) {
            Image(systemName: PickyHubMeetingMaterialsPresentation.symbol(of: material))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: Self.iconColumn)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: material.title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: PickyHubMeetingMaterialsPresentation.meta(material, now: now ?? Date()))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                if material.state == .failed {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Image(systemName: "exclamationmark.triangle.fill").pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold).accessibilityHidden(true)
                        Text(verbatim: PickyHubMeetingMaterialsPresentation.failureMessage(material.failure))
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.warning)
                }
            }
            Spacer(minLength: 8)
            switch material.state {
            case .reading:
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text(l10n: "hub.meetings.materials.reading")
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            case .read:
                Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                    .pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .padding(.top, 3) // design-token-exception: centers the chevron on the first line of the title
                    .accessibilityHidden(true)
            case .failed:
                EmptyView()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    /// What Picky kept of the document, or the user's own text, with what can be done with the material.
    private func detail(_ material: PickyMeetingMaterial) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !PickyHubMeetingMaterialsPresentation.hasUserText(material) {
                Text(l10n: "hub.meetings.materials.summaryLabel")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            PickyMarkdownDocumentView(markdown: material.text ?? "")
            links(material)
        }
    }

    private func links(_ material: PickyMeetingMaterial) -> some View {
        let quiet = PickyHubTheme.Colors.textSecondary
        return HStack(spacing: 14) {
            if material.state == .failed {
                PickyHubMeetingMaterialLink(title: "hub.meetings.materials.paste") { openTextForm(material) }
            } else if PickyHubMeetingMaterialsPresentation.hasUserText(material) {
                PickyHubMeetingMaterialLink(title: "hub.meetings.document.edit") { openTextForm(material) }
            }
            if material.state == .read, let link = material.url, let url = URL(string: link) {
                PickyHubMeetingMaterialLink(title: "hub.meetings.materials.open", color: material.textBy == .user ? quiet : PickyHubTheme.Colors.action) { openURL(url) }
            }
            if PickyHubMeetingMaterialsPresentation.canReadAgain(material) {
                PickyHubMeetingMaterialLink(title: "hub.meetings.materials.readAgain", color: quiet) { actions.readAgain(material.id) }
            }
            if PickyHubMeetingMaterialsPresentation.canRemove(material) {
                PickyHubMeetingMaterialLink(title: "hub.meetings.materials.remove", color: quiet) { actions.remove(material.id) }
            }
        }
    }

    private func toggle(_ id: String) {
        if expanded.contains(id) { expanded.remove(id) } else { expanded.insert(id) }
    }

    // MARK: Forms

    private func openAddForm() {
        addDraft = ""
        isAdding = true
        focus = .add
    }

    private func openTextForm(_ material: PickyMeetingMaterial) {
        textDraft = PickyHubMeetingMaterialsPresentation.hasUserText(material) ? (material.text ?? "") : ""
        writingID = material.id
        focus = .text
    }

    private var addForm: some View {
        let isTooLong = PickyHubMeetingMaterialsPresentation.isTooLong(addDraft)
        let isEmpty = PickyHubMeetingMaterialsPresentation.trimmed(addDraft).isEmpty
        return VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            field($addDraft, placeholder: "hub.meetings.materials.placeholder", focusedOn: .add, onCancel: { isAdding = false })
            note(isTooLong ? "hub.meetings.materials.tooLong" : "hub.meetings.materials.addNote", isWarning: isTooLong)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "hub.meetings.materials.add", isBusy: isSaving, isEnabled: !isEmpty && !isTooLong) { add() }
                    .fixedSize()
                PickyHubButton(title: "common.cancel", role: .secondary) { isAdding = false }
                    .fixedSize()
                Spacer(minLength: 0)
            }
        }
    }

    private func textForm(_ material: PickyMeetingMaterial) -> some View {
        let isTooLong = PickyHubMeetingMaterialsPresentation.isTooLong(textDraft)
        let isEmpty = PickyHubMeetingMaterialsPresentation.trimmed(textDraft).isEmpty
        return VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            field($textDraft, placeholder: "hub.meetings.materials.textPlaceholder", focusedOn: .text, onCancel: { writingID = nil })
            if isTooLong {
                note("hub.meetings.materials.tooLong", isWarning: true)
            } else if material.url != nil {
                note("hub.meetings.materials.pasteNote", isWarning: false)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "common.save", isBusy: isSaving, isEnabled: !isEmpty && !isTooLong) { saveText(material.id) }
                    .fixedSize()
                PickyHubButton(title: "common.cancel", role: .secondary) { writingID = nil }
                    .fixedSize()
                Spacer(minLength: 0)
            }
        }
    }

    private func field(_ text: Binding<String>, placeholder: PickyL10nKey, focusedOn field: Field, onCancel: @escaping () -> Void) -> some View {
        TextField(placeholder.resolved, text: text, axis: .vertical)
            .lineLimit(2...10)
            .textFieldStyle(.plain)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused($focus, equals: field)
            .onExitCommand(perform: onCancel)
            .pickyHubInputChrome(isFocused: focus == field, isMultiline: true)
    }

    private func note(_ key: PickyL10nKey, isWarning: Bool) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(isWarning ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func add() {
        guard !isSaving else { return }
        let content = PickyHubMeetingMaterialsPresentation.trimmed(addDraft)
        isSaving = true
        Task { @MainActor in
            defer { isSaving = false }
            if await actions.add(content) { isAdding = false }
        }
    }

    private func saveText(_ id: String) {
        guard !isSaving else { return }
        let text = PickyHubMeetingMaterialsPresentation.trimmed(textDraft)
        isSaving = true
        Task { @MainActor in
            defer { isSaving = false }
            if await actions.saveText(id, text) {
                writingID = nil
                expanded.insert(id)
            }
        }
    }
}

/// A small text button inside the materials: "추가", "원문 열기", "다시 읽기", "빼기".
private struct PickyHubMeetingMaterialLink: View {
    let title: PickyL10nKey
    var color: Color = PickyHubTheme.Colors.action
    let action: () -> Void

    var body: some View {
        Button(title.resolved, action: action)
            .buttonStyle(.borderless)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(color)
    }
}
