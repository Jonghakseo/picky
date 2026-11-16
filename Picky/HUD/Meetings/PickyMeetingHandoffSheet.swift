//
//  PickyMeetingHandoffSheet.swift
//  Picky
//
//  The confirmation "피클에 맡기기…" opens, on the meeting card and in the Hub. It lists the actions that can be handed off as
//  checkboxes, asks in which folder the Pickle works, and says what context travels along. Everything checked goes to one Pickle,
//  drafts included (it writes the Gmail draft and leaves it unsent). The sheet draws `PickyMeetingHandoffPresentation` and
//  reports the numbers and the folder through `onConfirm`; the card hosts it in a small window beside itself
//  (`PickyMeetingHandoffWindowController`), the Hub in its modal host (`PickyHubModalHost`).
//

import SwiftUI

struct PickyMeetingHandoffItem: Identifiable, Equatable {
    let number: Int
    let title: String
    /// The Pickle ends in an unsent Gmail draft.
    let isDraft: Bool

    var id: Int { number }
}

struct PickyMeetingHandoffPresentation: Equatable {
    /// Every action that can be handed off, in the list's order.
    var items: [PickyMeetingHandoffItem]
    /// The numbers that start checked.
    var initiallyChecked: Set<Int>
    /// The folder the Pickle works in; nil lets the Host use its default.
    var initialFolder: String?
}

struct PickyMeetingHandoffChoice: Equatable {
    /// The checked actions, ascending.
    var numbers: [Int]
    var folder: String?
}

enum PickyMeetingHandoffPolicy {
    /// Only what the sheet lists can be checked, so a number that is not there any more counts for nothing.
    static func checkedNumbers(_ presentation: PickyMeetingHandoffPresentation, checked: Set<Int>) -> [Int] {
        presentation.items.map(\.number).filter(checked.contains).sorted()
    }

    /// The primary button: "피클 하나에 3개 맡기기", or the reason it is off.
    static func confirmTitle(checkedCount: Int) -> PickyMeetingCopy {
        checkedCount > 0 ? PickyMeetingCopy("meeting.handoff.confirm.pickles", .count(checkedCount)) : PickyMeetingCopy("meeting.handoff.confirm.none")
    }

    static func canConfirm(checkedCount: Int) -> Bool {
        checkedCount > 0
    }

    /// The line about Gmail shows only while a draft is among the checked.
    static func showsDraftNote(_ presentation: PickyMeetingHandoffPresentation, checked: Set<Int>) -> Bool {
        presentation.items.contains { $0.isDraft && checked.contains($0.number) }
    }

    /// What the sheet reports; nil while nothing is checked.
    static func choice(_ presentation: PickyMeetingHandoffPresentation, checked: Set<Int>, folder: String?) -> PickyMeetingHandoffChoice? {
        let numbers = checkedNumbers(presentation, checked: checked)
        return numbers.isEmpty ? nil : PickyMeetingHandoffChoice(numbers: numbers, folder: folder)
    }
}

/// Where the card's window puts the sheet: next to the card, on the screen the card is on, instead of the middle of it.
enum PickyMeetingHandoffPlacement {
    static let gap: CGFloat = 12
    static let screenMargin: CGFloat = 12

    /// `card` is the card's visible rect (without the panel's transparent inset) and `visibleFrame` the screen's, both in AppKit
    /// screen coordinates. The sheet goes on the side of the card that faces the middle of the screen, so it never covers the dock;
    /// when that side has no room it takes the other one, and when neither has it stays inside the screen over the card. Its top
    /// lines up with the card's.
    static func frame(sheetSize: CGSize, card: CGRect, visibleFrame: CGRect) -> CGRect {
        let towardLeft = card.midX >= visibleFrame.midX
        let left = card.minX - gap - sheetSize.width
        let right = card.maxX + gap
        let fits: (CGFloat) -> Bool = { $0 >= visibleFrame.minX + screenMargin && $0 + sheetSize.width <= visibleFrame.maxX - screenMargin }
        let preferred = towardLeft ? left : right
        let other = towardLeft ? right : left
        var x = fits(preferred) ? preferred : (fits(other) ? other : preferred)
        x = max(visibleFrame.minX + screenMargin, min(x, visibleFrame.maxX - screenMargin - sheetSize.width))
        let top = card.maxY
        let y = max(visibleFrame.minY + screenMargin, min(top - sheetSize.height, visibleFrame.maxY - screenMargin - sheetSize.height))
        return CGRect(origin: CGPoint(x: x, y: y), size: sheetSize)
    }
}

struct PickyMeetingHandoffSheet: View {
    /// How the sheet is hosted.
    enum HostingStyle {
        /// In a window of its own: the sheet draws its own surface and border.
        case panel
        /// Inside the Hub's modal, which already draws the surface, the border, and the width.
        case hubModal
    }

    /// The colors of the window the sheet sits in, so a theme can restyle the dock and the Hub apart.
    private struct Palette {
        let textPrimary: Color
        let textSecondary: Color
        let textTertiary: Color
        let check: Color
        let field: Color

        static var dock: Self {
            Self(textPrimary: DS.Colors.textPrimary, textSecondary: DS.Colors.textSecondary, textTertiary: DS.Colors.textTertiary,
                 check: DS.Colors.accent, field: DS.Colors.surface3)
        }

        static var hub: Self {
            Self(textPrimary: PickyHubTheme.Colors.textPrimary, textSecondary: PickyHubTheme.Colors.textSecondary,
                 textTertiary: PickyHubTheme.Colors.textTertiary, check: PickyHubTheme.Colors.action, field: PickyHubTheme.Colors.navHighlight)
        }
    }

    private var palette: Palette { hosting == .hubModal ? .hub : .dock }

    let presentation: PickyMeetingHandoffPresentation
    var hosting: HostingStyle = .panel
    /// The dock's folder lists, for the folder popover. Nil in renders and tests: the field then shows its folder and opens nothing.
    var folders: PickyHubMeetingHandOffFolders?
    let onConfirm: (PickyMeetingHandoffChoice) -> Void
    let onCancel: () -> Void

    @State private var checked: Set<Int>
    @State private var folder: String?
    @State private var isChoosingFolder = false
    /// The macOS folder panel this sheet opened, so it closes when the sheet goes away.
    @State private var isFolderPanelOpen = false

    init(
        presentation: PickyMeetingHandoffPresentation,
        hosting: HostingStyle = .panel,
        folders: PickyHubMeetingHandOffFolders? = nil,
        onConfirm: @escaping (PickyMeetingHandoffChoice) -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.presentation = presentation
        self.hosting = hosting
        self.folders = folders
        self.onConfirm = onConfirm
        self.onCancel = onCancel
        _checked = State(initialValue: presentation.initiallyChecked)
        _folder = State(initialValue: presentation.initialFolder)
    }

    var body: some View {
        let count = PickyMeetingHandoffPolicy.checkedNumbers(presentation, checked: checked).count
        let content = VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            Text(verbatim: L10n.t("meeting.handoff.title"))
                .pickyFont(size: 14, weight: .semibold)
                .foregroundStyle(palette.textPrimary)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                ForEach(presentation.items) { item in itemRow(item) }
            }
            folderRow
            VStack(alignment: .leading, spacing: 4) { // design-token-exception: two note lines read as one block
                Text(verbatim: L10n.t("meeting.handoff.context"))
                if PickyMeetingHandoffPolicy.showsDraftNote(presentation, checked: checked) {
                    Text(verbatim: L10n.t("meeting.handoff.draftNote"))
                }
            }
            .pickyFont(size: 11)
            .foregroundStyle(palette.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: DS.Spacing.space2) {
                Spacer()
                buttons(count: count)
            }
        }
        switch hosting {
        case .panel:
            content
                .padding(DS.Spacing.space4)
                .frame(width: 360)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2))
                .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderStrong, lineWidth: 1))
                .accessibilityElement(children: .contain)
        case .hubModal:
            content
                .padding(PickyHubTheme.Spacing.cardInset)
                .accessibilityElement(children: .contain)
        }
    }

    /// The dock's card buttons in its panel, the Hub's own buttons in a Hub dialog.
    @ViewBuilder
    private func buttons(count: Int) -> some View {
        let confirmTitle = PickyMeetingHandoffPolicy.confirmTitle(checkedCount: count).text
        let canConfirm = PickyMeetingHandoffPolicy.canConfirm(checkedCount: count)
        let confirm = {
            if let choice = PickyMeetingHandoffPolicy.choice(presentation, checked: checked, folder: folder) { onConfirm(choice) }
        }
        switch hosting {
        case .panel:
            PickyMeetingCardButton(title: L10n.t("common.cancel"), symbol: nil, role: .secondary, action: onCancel)
            PickyMeetingCardButton(title: confirmTitle, symbol: nil, role: .primary, isEnabled: canConfirm, action: confirm)
        case .hubModal:
            PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
            PickyHubButton(title: confirmTitle, role: .primary, isEnabled: canConfirm, titleIsLiteral: true, action: confirm)
        }
    }

    // MARK: Items

    private func itemRow(_ item: PickyMeetingHandoffItem) -> some View {
        let isChecked = checked.contains(item.number)
        return Button {
            if isChecked { checked.remove(item.number) } else { checked.insert(item.number) }
        } label: {
            HStack(alignment: .top, spacing: DS.Spacing.space2 + 2) {
                Image(systemName: isChecked ? "checkmark.square.fill" : "square")
                    .font(.system(size: 13, weight: .medium)) // design-token-exception: checkbox glyph sized to the row's first text line.
                    .foregroundStyle(isChecked ? palette.check : palette.textTertiary)
                    .padding(.top, 1) // design-token-exception: lines the glyph up with the title's first line
                Text(verbatim: item.title)
                    .pickyFont(size: 12.5, weight: .medium)
                    .foregroundStyle(palette.textPrimary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 6)
                if item.isDraft {
                    HStack(spacing: 4) { // design-token-exception: glyph and word of a quiet tag
                        Image(systemName: "envelope").font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph beside caption-size tag text.
                        Text(verbatim: L10n.t("meeting.action.chip.draft"))
                    }
                    .pickyFont(size: 10.5, weight: .semibold)
                    .foregroundStyle(palette.textTertiary)
                    .fixedSize()
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .accessibilityLabel(L10n.t(isChecked ? "meeting.action.deselect" : "meeting.action.select", item.title as NSString))
        .accessibilityAddTraits(isChecked ? .isSelected : [])
    }

    // MARK: Folder

    /// The folder the Pickle works in. The field stays when nothing is checked, so the sheet keeps its shape while the user checks
    /// again. Pressing it opens the dock's New menu folder list (`recentPickleFolderPicker`), so the folders and their pin, unpin, and
    /// remove controls are the dock's own.
    private var folderRow: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(verbatim: L10n.t("meeting.handoff.folder"))
                .pickyFont(size: 11.5, weight: .semibold)
                .foregroundStyle(palette.textSecondary)
                .lineLimit(1)
                .fixedSize()
                .frame(minWidth: 36, alignment: .leading)
            Button { if folders != nil { isChoosingFolder = true } } label: {
                HStack {
                    Image(systemName: "folder").font(.system(size: 11)) // design-token-exception: glyph beside a 12pt value.
                    Text(verbatim: folder.map { PickyHomeRelativePath.abbreviate($0) } ?? L10n.t("meeting.handoff.folder.default"))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 9, weight: .semibold)) // design-token-exception: disclosure mark smaller than any text role.
                        .foregroundStyle(palette.textTertiary)
                }
                .pickyFont(size: 12)
                .foregroundStyle(palette.textPrimary)
                .padding(.horizontal, DS.Spacing.space2 + 2)
                .frame(height: 28)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(palette.field))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverAffordance()
            .modifier(PickyMeetingHandoffFolderPicker(
                folders: folders, isPresented: $isChoosingFolder, isFolderPanelOpen: $isFolderPanelOpen, onChoose: { folder = $0 }))
            .accessibilityLabel(L10n.t("meeting.handoff.folder"))
            .accessibilityValue(folder.map { PickyHomeRelativePath.abbreviate($0) } ?? L10n.t("meeting.handoff.folder.default"))
        }
    }
}

/// The dock's folder popover on the sheet's folder field. Choosing a folder, in the list or in the macOS panel, sets the field. The
/// popover shows the folders alone: the sheet already says what happens.
private struct PickyMeetingHandoffFolderPicker: ViewModifier {
    let folders: PickyHubMeetingHandOffFolders?
    @Binding var isPresented: Bool
    @Binding var isFolderPanelOpen: Bool
    let onChoose: (String) -> Void

    func body(content: Content) -> some View {
        if let folders {
            content
                .recentPickleFolderPicker(
                    isPresented: $isPresented,
                    arrowEdge: .bottom,
                    // Read and checked on disk only while the popover is open.
                    pinnedPickleCwds: isPresented
                        ? PickyRecentPickleFolderPolicy.visiblePinnedCwds(folders.pinned(), exists: Self.isExistingDirectory) : [],
                    recentPickleCwds: isPresented ? visibleRecent(folders) : [],
                    frequentPickleCwds: isPresented
                        ? PickyRecentPickleFolderPolicy.visibleFrequentCwds(folders.frequent(), pinned: folders.pinned(), exists: Self.isExistingDirectory)
                        : [],
                    onCreatePickleInRecentFolder: { onChoose($0) },
                    onChooseFolder: chooseFolder,
                    onRemoveRecentPickleFolder: folders.removeRecent,
                    onForgetFrequentPickleFolder: folders.forgetFrequent,
                    onPinPickleFolder: folders.pin,
                    onUnpinPickleFolder: folders.unpin,
                    onReorderPinnedPickleFolders: folders.reorderPinned,
                    purpose: .handOffMeetingAction
                )
                .onDisappear {
                    if isFolderPanelOpen { PickyHUDWorkingFolderPickerCoordinator.shared.cancelSelection() }
                }
        } else {
            content
        }
    }

    private func visibleRecent(_ folders: PickyHubMeetingHandOffFolders) -> [String] {
        let pinned = folders.pinned()
        let frequent = PickyRecentPickleFolderPolicy.visibleFrequentCwds(folders.frequent(), pinned: pinned, exists: Self.isExistingDirectory)
        return PickyRecentPickleFolderPolicy.visibleRecentCwds(folders.recent(), pinned: pinned, frequent: frequent, exists: Self.isExistingDirectory)
    }

    private func chooseFolder() {
        NSApp.activate(ignoringOtherApps: true)
        isFolderPanelOpen = PickyHUDWorkingFolderPickerCoordinator.shared.beginSelection(
            copy: .newPickle,
            onSelection: { url in
                isFolderPanelOpen = false
                onChoose(url.path)
            },
            onCancel: { isFolderPanelOpen = false }
        )
    }

    nonisolated static func isExistingDirectory(_ path: String) -> Bool {
        var isDirectory: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
    }
}
