import AppKit
import Combine
import SwiftUI
import UniformTypeIdentifiers

enum PickyRecentPickleFolderPickerSelection {
    /// Run the selection while the presenting rail still owns its routing state.
    /// Dismissing first clears that state through the popover binding.
    static func perform(action: () -> Void, dismiss: () -> Void) {
        action()
        dismiss()
    }
}

/// What choosing a folder does. The dock starts a new Pickle; a Pickle whose folder was
/// deleted continues its conversation in the chosen folder; the hand-off confirmation of a
/// meeting picks the folder its Pickle works in, and says what happens itself, so that popover
/// shows the folder list alone.
enum PickyRecentPickleFolderPickerPurpose {
    case newPickle
    case continuePickle
    case handOffMeetingAction

    /// Nil where the surface around the popover already says it.
    var title: String? {
        switch self {
        case .newPickle: L10n.t("dock.newMenu")
        case .continuePickle: L10n.t("hud.workingFolder.picker.title")
        case .handOffMeetingAction: nil
        }
    }

    var detail: String? {
        switch self {
        case .newPickle: L10n.t("dock.newMenu.folderHint")
        case .continuePickle: L10n.t("hud.workingFolder.picker.detail")
        case .handOffMeetingAction: nil
        }
    }

    var emptyMessage: String {
        switch self {
        // With no folder yet, this is where a new user first meets the word, so it says what a Pickle does.
        case .newPickle: L10n.t("dock.recentFolders.empty.newPickle")
        case .handOffMeetingAction: L10n.t("dock.recentFolders.empty")
        case .continuePickle: L10n.t("hud.workingFolder.picker.empty")
        }
    }

    func rowAccessibilityLabel(_ folderName: String) -> String {
        switch self {
        case .newPickle, .handOffMeetingAction: L10n.t("dock.startPickleIn", folderName)
        case .continuePickle: L10n.t("hud.workingFolder.picker.continueIn", folderName)
        }
    }
}

/// The meeting entry under "New Group…". Given only while meeting recording is wired up, so the menu is unchanged without it.
/// Idle, it starts a recording; while one runs, the same place opens the recording's card, because only one meeting records
/// at a time.
struct PickyNewMenuMeetingEntry {
    enum State: Equatable {
        case idle
        case recording(elapsed: TimeInterval)
    }

    let state: State
    let onStart: () -> Void
    let onOpenRecording: () -> Void

    init(state: State, onStart: @escaping () -> Void = {}, onOpenRecording: @escaping () -> Void = {}) {
        self.state = state
        self.onStart = onStart
        self.onOpenRecording = onOpenRecording
    }
}

enum PickyNewMenuMeetingEntryPolicy {
    struct Row: Equatable {
        let title: PickyMeetingCopy
        let symbol: String
        /// "23:41" while recording.
        let elapsed: String?
        var isRecording: Bool { elapsed != nil }
    }

    static func row(for state: PickyNewMenuMeetingEntry.State) -> Row {
        switch state {
        case .idle:
            Row(title: PickyMeetingCopy("dock.newMenu.meeting.start"), symbol: "mic", elapsed: nil)
        case .recording(let elapsed):
            Row(title: PickyMeetingCopy("dock.newMenu.meeting.open"), symbol: "mic.fill", elapsed: PickyMeetingTimeFormat.elapsed(elapsed))
        }
    }

    /// The menu offers a meeting only where it starts a new thing: not when it continues a Pickle in another folder.
    static func isOffered(_ entry: PickyNewMenuMeetingEntry?, purpose: PickyRecentPickleFolderPickerPurpose) -> Bool {
        entry != nil && purpose == .newPickle
    }
}

private struct PickyNewMenuMeetingEntryKey: EnvironmentKey {
    static let defaultValue: PickyNewMenuMeetingEntry? = nil
}

extension EnvironmentValues {
    /// The meeting entry of the dock's New menu, or nil. Set by the meeting integration.
    var pickyNewMenuMeetingEntry: PickyNewMenuMeetingEntry? {
        get { self[PickyNewMenuMeetingEntryKey.self] }
        set { self[PickyNewMenuMeetingEntryKey.self] = newValue }
    }
}

struct PickyRecentPickleFolderPolicy {
    /// The folder that holds `cwd`, written from the home folder as "~" ("~/work" for "/Users/me/work/picky"): the second line of a
    /// folder row, under the folder's own name.
    static func parentPath(of cwd: String, homeDirectory: String) -> String {
        let parent = NSString(string: NSString(string: cwd).standardizingPath).deletingLastPathComponent
        if parent == homeDirectory { return "~" }
        if parent.hasPrefix(homeDirectory + "/") { return "~" + String(parent.dropFirst(homeDirectory.count)) }
        return parent
    }

    static func visibleCwds(_ cwds: [String], exists: (String) -> Bool) -> [String] {
        visibleRecentCwds(cwds, pinned: [], exists: exists)
    }

    static func visiblePinnedCwds(_ pinnedCwds: [String], exists: (String) -> Bool) -> [String] {
        pinnedCwds.filter(exists)
    }

    /// The frequent folders the Host named, minus pinned or missing ones, at most `maxVisibleFrequentPickleCwds`.
    static func visibleFrequentCwds(_ frequentCwds: [String], pinned pinnedCwds: [String], exists: (String) -> Bool) -> [String] {
        let pinned = Set(pinnedCwds)
        return Array(frequentCwds.filter { exists($0) && !pinned.contains($0) }.prefix(maxVisibleFrequentPickleCwds))
    }

    /// Recent folders not already shown as pinned or frequent: each folder appears once in the picker.
    static func visibleRecentCwds(
        _ recentCwds: [String],
        pinned pinnedCwds: [String],
        frequent visibleFrequent: [String] = [],
        exists: (String) -> Bool
    ) -> [String] {
        let visiblePinned = visiblePinnedCwds(pinnedCwds, exists: exists)
        let shown = Set(pinnedCwds).union(visibleFrequent)
        let limit = visiblePinned.isEmpty
            ? PickySettings.maxVisibleRecentPickleCwds
            : PickySettings.maxVisibleRecentPickleCwdsWhenPinned
        return Array(recentCwds.filter { exists($0) && !shown.contains($0) }.prefix(limit))
    }

    static let maxVisibleFrequentPickleCwds = 3

    /// The folders a new worktree can be made of: the ones that are the top of a git checkout (a `.git` folder, or the `.git`
    /// file of a worktree). A folder deeper inside a repository is left out, because the Pickle would start at the top of the
    /// new worktree and not in that folder. Only a file check: the Host runs git, and refuses what is not a repository.
    static func repositoryCwds(_ cwds: [String], fileExists: (String) -> Bool) -> Set<String> {
        Set(cwds.filter { fileExists(NSString(string: $0).appendingPathComponent(".git")) })
    }
}

extension View {
    func recentPickleFolderPicker(
        isPresented: Binding<Bool>,
        onPresentationAcknowledged: @escaping () -> Void = {},
        arrowEdge: Edge,
        pinnedPickleCwds: [String],
        recentPickleCwds: [String],
        frequentPickleCwds: [String] = [],
        onCreatePickleInRecentFolder: @escaping (String) -> Void,
        onCreatePickleInNewWorktree: ((String) -> Void)? = nil,
        onChooseFolder: @escaping () -> Void,
        onRemoveRecentPickleFolder: @escaping (String) -> Void,
        onForgetFrequentPickleFolder: @escaping (String) -> Void = { _ in },
        onPinPickleFolder: @escaping (String) -> Void,
        onUnpinPickleFolder: @escaping (String) -> Void,
        onReorderPinnedPickleFolders: @escaping ([String]) -> Void = { _ in },
        availableSessionsForGroupCreation: [PickyHUDDockSession] = [],
        existingGroupColors: [PickyDockGroupColor] = [],
        onCreateGroup: ((_ name: String, _ memberIDs: [String], _ color: PickyDockGroupColor) -> Void)? = nil,
        purpose: PickyRecentPickleFolderPickerPurpose = .newPickle
    ) -> some View {
        // The popover's content does not inherit the environment, so the meeting entry is read here and handed over.
        PickyNewMenuMeetingEntryReader { meetingEntry in
            pickyInstantPopover(isPresented: isPresented, arrowEdge: arrowEdge) {
                let _ = PickyPerf.event("new_pickle_content_build")
                PickyRecentPickleFolderPickerView(
                    isPresented: isPresented,
                    pinnedPickleCwds: pinnedPickleCwds,
                    recentPickleCwds: recentPickleCwds,
                    frequentPickleCwds: frequentPickleCwds,
                    onCreatePickleInRecentFolder: onCreatePickleInRecentFolder,
                    onCreatePickleInNewWorktree: onCreatePickleInNewWorktree,
                    onChooseFolder: onChooseFolder,
                    onRemoveRecentPickleFolder: onRemoveRecentPickleFolder,
                    onForgetFrequentPickleFolder: onForgetFrequentPickleFolder,
                    onPinPickleFolder: onPinPickleFolder,
                    onUnpinPickleFolder: onUnpinPickleFolder,
                    onReorderPinnedPickleFolders: onReorderPinnedPickleFolders,
                    availableSessionsForGroupCreation: availableSessionsForGroupCreation,
                    existingGroupColors: existingGroupColors,
                    onCreateGroup: onCreateGroup,
                    purpose: purpose,
                    meetingEntry: meetingEntry
                )
                .onAppear {
                    PickyPerf.event("new_pickle_content_appear")
                    onPresentationAcknowledged()
                }
            }
        }
    }
}

/// Hands the environment's meeting entry to a view built from it.
private struct PickyNewMenuMeetingEntryReader<Content: View>: View {
    @Environment(\.pickyNewMenuMeetingEntry) private var entry
    @ViewBuilder let content: (PickyNewMenuMeetingEntry?) -> Content

    var body: some View { content(entry) }
}

struct PickyRecentPickleFolderPickerView: View {
    @Binding var isPresented: Bool
    let pinnedPickleCwds: [String]
    let recentPickleCwds: [String]
    var frequentPickleCwds: [String] = []
    let onCreatePickleInRecentFolder: (String) -> Void
    /// Starts a Pickle in a new worktree of the folder. Given by the dock's New menu only; nil shows no worktree button.
    var onCreatePickleInNewWorktree: ((String) -> Void)? = nil
    let onChooseFolder: () -> Void
    let onRemoveRecentPickleFolder: (String) -> Void
    var onForgetFrequentPickleFolder: (String) -> Void = { _ in }
    let onPinPickleFolder: (String) -> Void
    let onUnpinPickleFolder: (String) -> Void
    let onReorderPinnedPickleFolders: ([String]) -> Void
    let availableSessionsForGroupCreation: [PickyHUDDockSession]
    /// The colors of the groups in the dock, which a new group's color avoids where it can.
    var existingGroupColors: [PickyDockGroupColor] = []
    let onCreateGroup: ((_ name: String, _ memberIDs: [String], _ color: PickyDockGroupColor) -> Void)?
    var purpose: PickyRecentPickleFolderPickerPurpose = .newPickle
    var meetingEntry: PickyNewMenuMeetingEntry?

    /// Popover mode. Default flow shows the folder picker; tapping
    /// "New Group" swaps the same popover to the creator dialog so the
    /// user picks a name and initial members in one step instead of
    /// being kicked into an inline rename of an empty group.
    @State private var isShowingGroupCreator = false
    /// Drawn each time the creator opens, so its swatch holds still while it is shown and the group gets that color.
    @State private var newGroupColorDraw = 0.0

    /// Local, mutable copy of the pinned order so drag reordering animates
    /// smoothly while the popover is open. The persisted order is committed via
    /// `onReorderPinnedPickleFolders` when a drag finishes; `pinnedPickleCwds`
    /// stays the source of truth and re-syncs this copy on change.
    @State private var pinnedOrder: [String] = []
    @State private var draggingPinnedCwd: String?
    /// The listed folders that are git checkouts, read from disk when the list appears or changes, not on every hover.
    @State private var repositoryCwds: Set<String> = []

    private var listedCwds: [String] { pinnedPickleCwds + frequentPickleCwds + recentPickleCwds }

    /// The row's worktree action, or nil where the row has no worktree button.
    private func worktreeAction(for cwd: String) -> (() -> Void)? {
        guard purpose == .newPickle, let onCreatePickleInNewWorktree, repositoryCwds.contains(cwd) else { return nil }
        return {
            PickyRecentPickleFolderPickerSelection.perform(
                action: { onCreatePickleInNewWorktree(cwd) },
                dismiss: { isPresented = false }
            )
        }
    }

    private func readRepositoryCwds() {
        guard purpose == .newPickle, onCreatePickleInNewWorktree != nil else { return }
        repositoryCwds = PickyRecentPickleFolderPolicy.repositoryCwds(listedCwds, fileExists: FileManager.default.fileExists(atPath:))
    }

    var body: some View {
        let _ = PickyPerf.event("new_pickle_content_body")
        if isShowingGroupCreator, let onCreateGroup {
            let color = PickyDockGroupColor.forNewGroup(existing: existingGroupColors, random: newGroupColorDraw)
            PickyDockGroupCreatorView(
                availableSessions: availableSessionsForGroupCreation,
                suggestedColor: color,
                onCreate: { name, memberIDs in
                    isShowingGroupCreator = false
                    isPresented = false
                    onCreateGroup(name, memberIDs, color)
                },
                onCancel: {
                    isShowingGroupCreator = false
                }
            )
        } else {
            folderPickerContent
        }
    }

    private var folderPickerContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            // A meeting starts at a set time, so its entry is the first thing under the title, set apart from the folder choices.
            if PickyNewMenuMeetingEntryPolicy.isOffered(meetingEntry, purpose: purpose), let meetingEntry {
                meetingEntryButton(meetingEntry)
                Divider()
            }
            if pinnedPickleCwds.isEmpty, frequentPickleCwds.isEmpty, recentPickleCwds.isEmpty {
                emptyState
            } else {
                // What choosing a folder does is said right above the folders it is about.
                VStack(alignment: .leading, spacing: 6) {
                    folderHint
                    folderList
                }
            }
            Divider()
            Button {
                PickyRecentPickleFolderPickerSelection.perform(
                    action: onChooseFolder,
                    dismiss: { isPresented = false }
                )
            } label: {
                Label(L10n.t("dock.recentFolders.chooseFolder"), systemImage: "folder.badge.plus")
                    .frame(maxWidth: .infinity, minHeight: 28)
            }
            .buttonStyle(.borderless)
            .padding(.vertical, 2)
            .accessibilityHint(L10n.t("dock.recentFolders.chooseFolder.hint"))
            if onCreateGroup != nil {
                Button {
                    newGroupColorDraw = Double.random(in: 0..<1)
                    isShowingGroupCreator = true
                } label: {
                    Label(L10n.t("dock.recentFolders.newGroup"), systemImage: "square.stack.3d.up")
                        .frame(maxWidth: .infinity, minHeight: 28)
                }
                .buttonStyle(.borderless)
                .padding(.vertical, 2)
                .accessibilityHint(L10n.t("dock.recentFolders.newGroup.hint"))
            }
        }
        .padding(14)
        .frame(width: 286)
    }

    private func meetingEntryButton(_ entry: PickyNewMenuMeetingEntry) -> some View {
        let row = PickyNewMenuMeetingEntryPolicy.row(for: entry.state)
        return Button {
            PickyRecentPickleFolderPickerSelection.perform(
                action: row.isRecording ? entry.onOpenRecording : entry.onStart,
                dismiss: { isPresented = false }
            )
        } label: {
            HStack(spacing: 6) {
                // Idle, the icon takes the borderless button's own tint like the other entries; recording it is red.
                Image(systemName: row.symbol)
                    .foregroundStyle(row.isRecording ? AnyShapeStyle(DS.Colors.destructive) : AnyShapeStyle(.tint))
                Text(row.title.text)
                if let elapsed = row.elapsed {
                    Text(elapsed).monospacedDigit().foregroundStyle(DS.Colors.destructiveText)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 28)
        }
        .buttonStyle(.borderless)
        .padding(.vertical, 2)
        .accessibilityLabel(row.elapsed.map { "\(row.title.text), \($0)" } ?? row.title.text)
        .accessibilityHint(L10n.t(row.isRecording ? "dock.newMenu.meeting.open.hint" : "dock.newMenu.meeting.start.hint"))
    }

    @ViewBuilder private var header: some View {
        if let title = purpose.title {
            Text(title)
                .pickyFont(size: 14, weight: .medium)
                .foregroundStyle(DS.Colors.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// The caption above the folder list: it says what choosing a folder does, which reads as a sentence.
    @ViewBuilder private var folderHint: some View {
        if let detail = purpose.detail {
            Text(detail)
                .pickyFont(size: 11, weight: .medium)
                .foregroundStyle(DS.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 4) // design-token-exception: lines the caption up with the section titles below it.
        }
    }

    private var folderList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                if !pinnedPickleCwds.isEmpty {
                    sectionTitle(L10n.t("dock.recentFolders.pinned.title"), systemImage: "pin.fill")
                    VStack(spacing: 2) {
                        ForEach(pinnedOrder, id: \.self) { cwd in
                            PickyRecentPickleFolderRow(
                                cwd: cwd,
                                purpose: purpose,
                                isPinned: true,
                                isReorderable: pinnedOrder.count > 1,
                                isDragging: draggingPinnedCwd == cwd,
                                onCreate: {
                                    PickyRecentPickleFolderPickerSelection.perform(
                                        action: { onCreatePickleInRecentFolder(cwd) },
                                        dismiss: { isPresented = false }
                                    )
                                },
                                onCreateInWorktree: worktreeAction(for: cwd),
                                onPin: {},
                                onUnpin: {
                                    onUnpinPickleFolder(cwd)
                                },
                                onRemove: {}
                            )
                            .onDrag {
                                draggingPinnedCwd = cwd
                                return NSItemProvider(object: cwd as NSString)
                            }
                            .onDrop(
                                of: [UTType.text],
                                delegate: PickyPinnedFolderReorderDropDelegate(
                                    item: cwd,
                                    order: $pinnedOrder,
                                    dragging: $draggingPinnedCwd,
                                    onCommit: { onReorderPinnedPickleFolders(pinnedOrder) }
                                )
                            )
                        }
                    }
                }

                if !pinnedPickleCwds.isEmpty, !frequentPickleCwds.isEmpty {
                    Divider()
                        .padding(.vertical, 2) // design-token-exception: same 2pt as the New Group button above
                }

                if !frequentPickleCwds.isEmpty {
                    sectionTitle(L10n.t("dock.recentFolders.frequent.title"), systemImage: "chart.bar")
                    VStack(spacing: 2) {
                        ForEach(frequentPickleCwds, id: \.self) { cwd in
                            PickyRecentPickleFolderRow(
                                cwd: cwd,
                                purpose: purpose,
                                isPinned: false,
                                removeAccessibilityLabel: L10n.t("dock.recentFolders.forgetFrequent"),
                                onCreate: {
                                    PickyRecentPickleFolderPickerSelection.perform(
                                        action: { onCreatePickleInRecentFolder(cwd) },
                                        dismiss: { isPresented = false }
                                    )
                                },
                                onCreateInWorktree: worktreeAction(for: cwd),
                                onPin: {
                                    onPinPickleFolder(cwd)
                                },
                                onUnpin: {},
                                onRemove: {
                                    onForgetFrequentPickleFolder(cwd)
                                }
                            )
                        }
                    }
                }

                if !(pinnedPickleCwds.isEmpty && frequentPickleCwds.isEmpty), !recentPickleCwds.isEmpty {
                    Divider()
                        .padding(.vertical, 2) // design-token-exception: same 2pt gap as the divider above the frequent folders
                }

                if !recentPickleCwds.isEmpty {
                    if !(pinnedPickleCwds.isEmpty && frequentPickleCwds.isEmpty) {
                        sectionTitle(L10n.t("dock.recentFolders.recent.title"), systemImage: "clock")
                    }
                    VStack(spacing: 2) {
                        ForEach(recentPickleCwds, id: \.self) { cwd in
                            PickyRecentPickleFolderRow(
                                cwd: cwd,
                                purpose: purpose,
                                isPinned: false,
                                onCreate: {
                                    PickyRecentPickleFolderPickerSelection.perform(
                                        action: { onCreatePickleInRecentFolder(cwd) },
                                        dismiss: { isPresented = false }
                                    )
                                },
                                onCreateInWorktree: worktreeAction(for: cwd),
                                onPin: {
                                    onPinPickleFolder(cwd)
                                },
                                onUnpin: {},
                                onRemove: {
                                    onRemoveRecentPickleFolder(cwd)
                                }
                            )
                        }
                    }
                }
            }
        }
        // Fits three pinned, three frequent, and three recent rows with their headers without scrolling.
        .frame(maxHeight: 560)
        .onAppear {
            pinnedOrder = pinnedPickleCwds
            readRepositoryCwds()
        }
        .onChange(of: pinnedPickleCwds) { _, newValue in
            if draggingPinnedCwd == nil { pinnedOrder = newValue }
        }
        .onChange(of: listedCwds) { _, _ in readRepositoryCwds() }
    }

    private func sectionTitle(_ title: String, systemImage: String) -> some View {
        Label(title, systemImage: systemImage)
            .pickyFont(size: 11, weight: .semibold)
            .foregroundStyle(DS.Colors.textTertiary)
            .labelStyle(.titleAndIcon)
            .padding(.horizontal, DS.Spacing.space1)
            .accessibilityAddTraits(.isHeader)
    }

    private var emptyState: some View {
        Text(purpose.emptyMessage)
            .pickyFont(size: 12)
            .foregroundStyle(DS.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 8)
    }
}

private struct PickyRecentPickleFolderRow: View {
    let cwd: String
    let purpose: PickyRecentPickleFolderPickerPurpose
    let isPinned: Bool
    var removeAccessibilityLabel: String = L10n.t("dock.recentFolders.remove")
    var isReorderable: Bool = false
    var isDragging: Bool = false
    let onCreate: () -> Void
    /// Nil for a folder that is not a git checkout, and outside the New menu: the row then has no worktree button.
    var onCreateInWorktree: (() -> Void)?
    let onPin: () -> Void
    let onUnpin: () -> Void
    let onRemove: () -> Void
    @State private var isHovered = false

    var body: some View {
        HStack(spacing: 6) {
            Button(action: onCreate) {
                HStack(spacing: 9) {
                    Image(systemName: isPinned ? "folder.fill" : "folder")
                        .pickyFont(size: 14, weight: .medium)
                        .foregroundStyle(DS.Colors.accentText)
                        .frame(width: 22, height: 22)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(displayName)
                            .pickyFont(size: 13, weight: .medium)
                            .foregroundStyle(DS.Colors.textPrimary)
                            .lineLimit(1)
                        // The folder's own name is above; this line says where it lives, and the tooltip has the whole path.
                        Text(parentPath)
                            .pickyFont(size: 11)
                            .foregroundStyle(DS.Colors.textSecondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, 8)
                .padding(.vertical, 7)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(cwd)
            .accessibilityLabel(purpose.rowAccessibilityLabel(displayName))
            .accessibilityHint(compactPath)

            if let onCreateInWorktree {
                rowActionButton(
                    systemImage: "arrow.triangle.branch",
                    accessibilityLabel: L10n.t("dock.recentFolders.startInWorktree"),
                    accessibilityHint: L10n.t("dock.recentFolders.startInWorktree.hint"),
                    action: onCreateInWorktree
                )
                // The pin and remove buttons sit beside it with the same weight, so this one says what it does on hover.
                .help(L10n.t("dock.recentFolders.startInWorktree"))
            }

            if isPinned {
                if isReorderable {
                    reorderHandle
                }
                rowActionButton(
                    systemImage: "pin.slash",
                    accessibilityLabel: L10n.t("dock.recentFolders.unpin"),
                    accessibilityHint: L10n.t("dock.recentFolders.unpin.hint"),
                    action: onUnpin
                )
            } else {
                rowActionButton(
                    systemImage: "pin",
                    accessibilityLabel: L10n.t("dock.recentFolders.pin"),
                    accessibilityHint: L10n.t("dock.recentFolders.pin.hint"),
                    action: onPin
                )
                rowActionButton(
                    systemImage: "xmark",
                    accessibilityLabel: removeAccessibilityLabel,
                    accessibilityHint: L10n.t("dock.recentFolders.remove.hint"),
                    action: onRemove
                )
            }
        }
        .background(isHovered ? DS.Colors.surface2 : Color.clear)
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous))
        .opacity(isDragging ? 0.5 : 1)
        .onHover { isHovered = $0 }
    }

    private var reorderHandle: some View {
        Image(systemName: "line.3.horizontal")
            .pickyFont(size: 10, weight: .medium)
            .foregroundStyle(DS.Colors.textTertiary)
            .frame(width: 22, height: 22)
            .contentShape(Rectangle())
            .opacity(isHovered ? 0.9 : 0.35)
            .help(L10n.t("dock.recentFolders.reorder.hint"))
            .accessibilityLabel(L10n.t("dock.recentFolders.reorder"))
            .accessibilityHint(L10n.t("dock.recentFolders.reorder.hint"))
    }

    private func rowActionButton(
        systemImage: String,
        accessibilityLabel: String,
        accessibilityHint: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .pickyFont(size: 10, weight: .medium)
                .foregroundStyle(DS.Colors.textTertiary)
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(isHovered ? 1 : 0.35)
        .accessibilityLabel(accessibilityLabel)
        .accessibilityHint(accessibilityHint)
    }

    private var displayName: String {
        let last = URL(fileURLWithPath: cwd, isDirectory: true).lastPathComponent
        return last.isEmpty ? cwd : last
    }

    private var parentPath: String {
        PickyRecentPickleFolderPolicy.parentPath(of: cwd, homeDirectory: FileManager.default.homeDirectoryForCurrentUser.standardizedFileURL.path)
    }

    private var compactPath: String {
        PickyHomeRelativePath.abbreviate(cwd)
    }
}

/// Reorders the pinned-folder list as a dragged row hovers over its peers.
/// The visual order is mutated locally on `dropEntered`; the final order is
/// persisted once, on `performDrop`, so a single reorder produces a single
/// settings write.
private struct PickyPinnedFolderReorderDropDelegate: DropDelegate {
    let item: String
    @Binding var order: [String]
    @Binding var dragging: String?
    let onCommit: () -> Void

    func validateDrop(info: DropInfo) -> Bool {
        dragging != nil
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .move)
    }

    func dropEntered(info: DropInfo) {
        guard let dragging, dragging != item,
              let from = order.firstIndex(of: dragging),
              let to = order.firstIndex(of: item) else { return }
        withAnimation(.easeInOut(duration: 0.18)) {
            order.move(fromOffsets: IndexSet(integer: from), toOffset: to > from ? to + 1 : to)
        }
    }

    func performDrop(info: DropInfo) -> Bool {
        dragging = nil
        onCommit()
        return true
    }
}
