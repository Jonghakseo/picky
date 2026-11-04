//
//  PickyMeetingHandoffSheet.swift
//  Picky
//
//  The confirmation "선택한 N개 처리하기" opens over the card. Drafts are listed (a Pickle
//  writes the Gmail draft and leaves it unsent). Pickle work asks how to split, one Pickle
//  per item or one for all of them, and in which folder to run, and says what context
//  travels along. The split starts from a suggestion the caller computes. The sheet draws
//  `PickyMeetingHandoffPresentation` and reports the choice through `onConfirm`.
//

import SwiftUI

enum PickyMeetingHandoffMode: Equatable {
    /// One Pickle per item.
    case each
    /// One Pickle works through every item.
    case group
}

struct PickyMeetingHandoffItem: Identifiable, Equatable {
    let number: Int
    let title: String

    var id: Int { number }
}

struct PickyMeetingHandoffPresentation: Equatable {
    /// Actions that end in an unsent Gmail draft.
    var drafts: [PickyMeetingHandoffItem]
    /// Work for Pickles.
    var pickles: [PickyMeetingHandoffItem]
    /// Where the split starts. Ignored when there is nothing to choose.
    var suggestedMode: PickyMeetingHandoffMode
    var pinnedFolders: [String]
    var recentFolders: [String]
    /// The folder the Pickles run in; nil lets the Host use its default.
    var initialFolder: String?

    var totalCount: Int { drafts.count + pickles.count }
}

struct PickyMeetingHandoffChoice: Equatable {
    var mode: PickyMeetingHandoffMode
    var folder: String?
}

enum PickyMeetingHandoffPolicy {
    /// Pickles the choice starts for the Pickle items.
    static func pickleCount(items: Int, mode: PickyMeetingHandoffMode) -> Int {
        guard items > 0 else { return 0 }
        return mode == .each ? items : 1
    }

    /// The split is a choice only when there are two or more Pickle items.
    static func offersSplitChoice(_ presentation: PickyMeetingHandoffPresentation) -> Bool {
        presentation.pickles.count >= 2
    }

    /// The mode the sheet starts in: the suggestion when it matters, otherwise "each", which is what one item means.
    static func initialMode(_ presentation: PickyMeetingHandoffPresentation) -> PickyMeetingHandoffMode {
        offersSplitChoice(presentation) ? presentation.suggestedMode : .each
    }

    /// The primary button: what it will do, in counts. Nothing to hand off disables it.
    static func confirmTitle(_ presentation: PickyMeetingHandoffPresentation, mode: PickyMeetingHandoffMode) -> PickyMeetingCopy {
        let drafts = presentation.drafts.count
        let pickles = pickleCount(items: presentation.pickles.count, mode: mode)
        switch (drafts > 0, pickles > 0) {
        case (true, true): return PickyMeetingCopy("meeting.handoff.confirm.both", .count(drafts), .count(pickles))
        case (true, false): return PickyMeetingCopy("meeting.handoff.confirm.drafts", .count(drafts))
        case (false, true): return PickyMeetingCopy("meeting.handoff.confirm.pickles", .count(pickles))
        case (false, false): return PickyMeetingCopy("meeting.handoff.confirm.none")
        }
    }

    static func canConfirm(_ presentation: PickyMeetingHandoffPresentation) -> Bool {
        presentation.totalCount > 0
    }

    /// Pinned folders first, then recent ones the pinned list does not repeat.
    static func folderChoices(_ presentation: PickyMeetingHandoffPresentation) -> [String] {
        var seen = Set<String>()
        return (presentation.pinnedFolders + presentation.recentFolders).filter { seen.insert($0).inserted }
    }

    /// "~/work/billing" for a path under the home folder.
    static func compactPath(_ path: String) -> String {
        let home = FileManager.default.homeDirectoryForCurrentUser.standardizedFileURL.path
        let standardized = NSString(string: path).standardizingPath
        if standardized == home { return "~" }
        if standardized.hasPrefix(home + "/") { return "~" + String(standardized.dropFirst(home.count)) }
        return path
    }
}

struct PickyMeetingHandoffSheet: View {
    let presentation: PickyMeetingHandoffPresentation
    let onConfirm: (PickyMeetingHandoffChoice) -> Void
    let onCancel: () -> Void
    /// Opens a folder chooser and returns the chosen path, nil when cancelled.
    let onChooseFolder: () -> String?

    @State private var mode: PickyMeetingHandoffMode
    @State private var folder: String?
    @State private var isChoosingFolder = false

    init(
        presentation: PickyMeetingHandoffPresentation,
        onConfirm: @escaping (PickyMeetingHandoffChoice) -> Void,
        onCancel: @escaping () -> Void,
        onChooseFolder: @escaping () -> String? = { nil }
    ) {
        self.presentation = presentation
        self.onConfirm = onConfirm
        self.onCancel = onCancel
        self.onChooseFolder = onChooseFolder
        _mode = State(initialValue: PickyMeetingHandoffPolicy.initialMode(presentation))
        _folder = State(initialValue: presentation.initialFolder)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            Text(verbatim: L10n.t("meeting.handoff.title", Int64(presentation.totalCount)))
                .pickyFont(size: 14, weight: .semibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            if !presentation.drafts.isEmpty { draftsSection }
            if !presentation.drafts.isEmpty && !presentation.pickles.isEmpty { divider }
            if !presentation.pickles.isEmpty { picklesSection }
            if PickyMeetingHandoffPolicy.canConfirm(presentation) { folderRow }
            Text(verbatim: L10n.t("meeting.handoff.context"))
                .pickyFont(size: 11)
                .foregroundStyle(DS.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: DS.Spacing.space2) {
                Spacer()
                PickyMeetingCardButton(title: L10n.t("common.cancel"), symbol: nil, role: .secondary, action: onCancel)
                PickyMeetingCardButton(
                    title: PickyMeetingHandoffPolicy.confirmTitle(presentation, mode: mode).text,
                    symbol: nil, role: .primary, isEnabled: PickyMeetingHandoffPolicy.canConfirm(presentation)
                ) { onConfirm(PickyMeetingHandoffChoice(mode: mode, folder: folder)) }
            }
        }
        .padding(DS.Spacing.space4)
        .frame(width: 360)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderStrong, lineWidth: 1))
        .shadow(
            color: .black.opacity(DS.Elevation.floatingPanelShadowOpacity),
            radius: DS.Elevation.floatingPanelShadowRadius, y: DS.Elevation.floatingPanelShadowYOffset)
        .accessibilityElement(children: .contain)
    }

    private var divider: some View {
        Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1)
    }

    private func caption(_ text: String) -> some View {
        Text(verbatim: text)
            .pickyFont(size: 11, weight: .semibold)
            .foregroundStyle(DS.Colors.textTertiary)
            .accessibilityAddTraits(.isHeader)
    }

    // MARK: Drafts

    private var draftsSection: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            ForEach(presentation.drafts) { item in
                HStack(alignment: .top, spacing: DS.Spacing.space2 + 2) {
                    Image(systemName: "envelope")
                        .font(.system(size: 12, weight: .semibold)) // design-token-exception: glyph beside a 12.5pt title.
                        .foregroundStyle(DS.Colors.accentText)
                        .padding(.top, 1) // design-token-exception: lines the glyph up with the title's first line
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: "\(item.number). \(item.title)")
                            .pickyFont(size: 12.5, weight: .medium)
                            .foregroundStyle(DS.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(verbatim: L10n.t("meeting.handoff.draft.detail"))
                            .pickyFont(size: 11)
                            .foregroundStyle(DS.Colors.textTertiary)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    // MARK: Pickles

    private var picklesSection: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            caption(L10n.t("meeting.handoff.pickles.title", Int64(presentation.pickles.count)))
            if PickyMeetingHandoffPolicy.offersSplitChoice(presentation) {
                option(
                    .each,
                    title: L10n.t("meeting.handoff.each.title"),
                    detail: L10n.t("meeting.handoff.each.detail", Int64(presentation.pickles.count)))
                option(.group, title: L10n.t("meeting.handoff.group.title"), detail: L10n.t("meeting.handoff.group.detail"))
            } else {
                ForEach(presentation.pickles) { item in
                    Text(verbatim: "\(item.number). \(item.title)")
                        .pickyFont(size: 12.5, weight: .medium)
                        .foregroundStyle(DS.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func option(_ value: PickyMeetingHandoffMode, title: String, detail: String) -> some View {
        let on = mode == value
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        return Button { mode = value } label: {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 12.5)) // design-token-exception: radio glyph sized to the 12.5pt title.
                    .foregroundStyle(on ? DS.Colors.accent : DS.Colors.textTertiary)
                    .padding(.top, 1) // design-token-exception: lines the radio glyph up with the title's first line
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).pickyFont(size: 12.5, weight: .medium).foregroundStyle(DS.Colors.textPrimary)
                    Text(verbatim: detail)
                        .pickyFont(size: 11)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DS.Spacing.space2 + 2)
            .padding(.vertical, DS.Spacing.space2)
            .overlay(shape.stroke(on ? DS.Colors.accent : DS.Colors.borderSubtle, lineWidth: 1))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    // MARK: Folder

    /// The folder the Pickles run in. Tapping the value opens the list in place (pinned and recent folders, then the
    /// system chooser) instead of a menu, so the choice stays inside the sheet.
    private var folderRow: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: DS.Spacing.space2) {
                Text(verbatim: L10n.t("meeting.handoff.folder"))
                    .pickyFont(size: 11.5, weight: .semibold)
                    .foregroundStyle(DS.Colors.textSecondary)
                    .frame(width: 36, alignment: .leading)
                Button { isChoosingFolder.toggle() } label: {
                    HStack {
                        Image(systemName: "folder").font(.system(size: 11)) // design-token-exception: glyph beside a 12pt value.
                        Text(verbatim: folder.map(PickyMeetingHandoffPolicy.compactPath) ?? L10n.t("meeting.handoff.folder.default"))
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.system(size: 9, weight: .semibold)) // design-token-exception: disclosure mark smaller than any text role.
                            .foregroundStyle(DS.Colors.textTertiary)
                    }
                    .pickyFont(size: 12)
                    .foregroundStyle(DS.Colors.textPrimary)
                    .padding(.horizontal, DS.Spacing.space2 + 2)
                    .frame(height: 28)
                    .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface3))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverAffordance()
                .accessibilityLabel(L10n.t("meeting.handoff.folder"))
                .accessibilityValue(folder.map(PickyMeetingHandoffPolicy.compactPath) ?? L10n.t("meeting.handoff.folder.default"))
                .accessibilityAddTraits(isChoosingFolder ? .isSelected : [])
            }
            if isChoosingFolder { folderChoices }
        }
    }

    private var folderChoices: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(PickyMeetingHandoffPolicy.folderChoices(presentation), id: \.self) { path in
                folderChoice(
                    title: PickyMeetingHandoffPolicy.compactPath(path), symbol: path == folder ? "checkmark" : "folder",
                    isCurrent: path == folder
                ) {
                    folder = path
                    isChoosingFolder = false
                }
            }
            folderChoice(title: L10n.t("dock.recentFolders.chooseFolder"), symbol: "folder.badge.plus", isCurrent: false) {
                if let chosen = onChooseFolder() { folder = chosen }
                isChoosingFolder = false
            }
        }
        .padding(DS.Spacing.space1)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface3))
        .padding(.leading, 36 + DS.Spacing.space2) // design-token-exception: lines the list up with the value column of the folder row (36pt label plus its gap).
    }

    private func folderChoice(title: String, symbol: String, isCurrent: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: symbol)
                    .font(.system(size: 11)) // design-token-exception: glyph beside a 12pt value.
                    .foregroundStyle(isCurrent ? DS.Colors.accentText : DS.Colors.textSecondary)
                    .frame(width: 14)
                Text(verbatim: title)
                    .pickyFont(size: 12, weight: isCurrent ? .semibold : .regular)
                    .foregroundStyle(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .frame(height: 26)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .accessibilityAddTraits(isCurrent ? .isSelected : [])
    }
}
