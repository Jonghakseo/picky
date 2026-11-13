//
//  PickyHUDDockListViews.swift
//  Picky
//
//  Rows, group headers, and placeholders of the list-style dock. Vertical
//  docks stack full-width rows; horizontal docks lay the same content out as
//  fixed-width chips, or as bounded square icon cells when the rail opts into
//  `pickyDockHorizontalLayout`.
//

import AppKit
import SwiftUI

// MARK: - Presentation policies

enum PickyHUDDockRowStatusPresentation {
    static func label(_ status: PickySessionStatus) -> String {
        switch status {
        case .queued: L10n.t("hud.state.queued")
        case .running: L10n.t("hud.conversation.status.running")
        case .waiting_for_input: L10n.t("hud.event.awaitingInput")
        case .blocked: L10n.t("hud.state.blocked")
        case .completed: L10n.t("hud.activity.summary.completed")
        case .failed: L10n.t("hud.conversation.status.failed")
        case .cancelled: L10n.t("hud.state.cancelled")
        }
    }

    /// States that ask the user for something. Running is already a blue
    /// glyph, so a trailing dot is reserved for these and for unread.
    static func needsResponse(_ status: PickySessionStatus) -> Bool {
        switch status {
        case .waiting_for_input, .blocked, .failed: true
        case .queued, .running, .completed, .cancelled: false
        }
    }

    /// Members a collapsed group header counts as unread: sessions the user
    /// has not opened since they finished, plus anything still waiting on
    /// the user (input, blocked, failed) even after it was read.
    @MainActor
    static func groupUnreadCount(members: [PickyHUDDockSession], unreadSessionIDs: Set<String>) -> Int {
        members.reduce(0) { count, member in
            count + (unreadSessionIDs.contains(member.id) || needsResponse(member.status) ? 1 : 0)
        }
    }

    /// Members a collapsed group folder marks as running.
    @MainActor
    static func groupRunningCount(members: [PickyHUDDockSession]) -> Int {
        members.reduce(0) { $0 + ($1.status == .running ? 1 : 0) }
    }

    /// Display title: the session title, then the cwd leaf, then "Pickle".
    @MainActor
    static func title(for session: PickyHUDDockSession) -> String {
        let trimmed = session.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        let leaf = (session.cwd ?? "").split(separator: "/").last.map(String.init) ?? ""
        return leaf.isEmpty ? L10n.t("common.pickle") : leaf
    }
}

enum PickyHUDDockRelativeTimePresentation {
    private static let formatter = RelativeDateTimeFormatter()

    static func text(for date: Date, relativeTo now: Date = .now) -> String {
        guard abs(date.timeIntervalSince(now)) >= 60 else {
            return L10n.t("hud.groupList.time.justNow")
        }
        // Shared formatter: re-apply the app language on every call so a
        // runtime language switch is honored.
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        return formatter.localizedString(for: date, relativeTo: now)
    }
}

enum PickyHUDDockGroupHeaderLayout {
    /// Width of a horizontal group-header chip. The name is measured with the
    /// rendered font and capped, so long names truncate instead of widening
    /// the rail.
    /// Leading padding, swatch button, gaps, the fixed summary slot, chevron,
    /// and trailing padding of a horizontal header chip.
    static let horizontalLeadingPadding: CGFloat = 5
    static let horizontalTrailingPadding: CGFloat = 7
    static let horizontalSpacing: CGFloat = 4
    /// Keeps the swatch button's slot at 13pt (S) / 14pt (M, L).
    static let swatchHitPadding: CGFloat = 2.5
    static let chevronWidth: CGFloat = 8

    /// Fixed slot for the collapsed unread dot or the hover `+`, so status
    /// changes never shift a horizontal rail.
    static func horizontalSummarySlotWidth(metrics: PickyHUDDockMetrics) -> CGFloat {
        max(metrics.rowActionSide, metrics.rowUnreadDotSide)
    }

    /// Rendered name width, capped so long names truncate.
    static func horizontalNameWidth(name: String, metrics: PickyHUDDockMetrics, fontScale: CGFloat) -> CGFloat {
        let nameFont = NSFont.systemFont(
            ofSize: PickyHUDTypography.supportingNSFont(fontScale: fontScale).pointSize,
            weight: .semibold
        )
        return min(
            ceil((name as NSString).size(withAttributes: [.font: nameFont]).width),
            metrics.horizontalHeaderNameMaxWidth
        )
    }

    static func horizontalChipWidth(
        name: String,
        count: Int,
        metrics: PickyHUDDockMetrics,
        fontScale: CGFloat
    ) -> CGFloat {
        let countFont = PickyHUDTypography.supportingNSFont(fontScale: fontScale)
        let nameWidth = horizontalNameWidth(name: name, metrics: metrics, fontScale: fontScale)
        let countWidth = ceil(("\(count)" as NSString).size(withAttributes: [.font: countFont]).width)
        let swatch = metrics.groupHeaderSwatchSide + swatchHitPadding * 2
        let width = horizontalLeadingPadding + swatch
            + horizontalSpacing + nameWidth
            + horizontalSpacing + countWidth
            + horizontalSpacing + horizontalSummarySlotWidth(metrics: metrics)
            + horizontalSpacing + chevronWidth
            + horizontalTrailingPadding
        return ceil(width)
    }
}

// MARK: - Session glyph

/// Status glyph shared by rows and chips: the Picky cursor while armed for
/// the next input, a ring around running work, and a TODO progress ring.
struct PickyHUDDockRowGlyph: View {
    let status: PickySessionStatus
    let todoState: PickyTodoState?
    let isScreenContextTarget: Bool
    let side: CGFloat
    /// Corner for the scheduled-run clock; `nil` when nothing is scheduled.
    var scheduleBadgeAlignment: Alignment? = nil
    /// GitHub auto-management mark and its corner; `nil` state draws nothing.
    var githubBadgeState: PickyHUDDockGithubBadgeState? = nil
    var githubBadgeAlignment: Alignment = .topLeading

    var body: some View {
        let color = PickyDockPickleStatusVisual.color(status)
        let progress = PickyTodoProgressPresentation(state: todoState)
        ZStack {
            if let progress {
                todoRing(progress)
            }
            if isScreenContextTarget {
                Image("PickyCursorNormal")
                    .resizable()
                    .renderingMode(.template)
                    .foregroundStyle(DS.Colors.accentText)
                    .scaledToFit()
                    .frame(width: side * 0.86, height: side * 0.86)
            } else if status == .running {
                if progress == nil {
                    Circle()
                        .stroke(color.opacity(0.72), lineWidth: 1.1)
                        .frame(width: side * 1.2, height: side * 1.2)
                }
                PickyDockMiniPickleGlyph(status: status, side: progress == nil ? side * 0.82 : side * 0.72)
            } else {
                PickyDockMiniPickleGlyph(status: status, side: progress == nil ? side : side * 0.72)
            }
        }
        .frame(width: side * 1.25, height: side * 1.25)
        .pickyDockScheduleBadge(scheduleBadgeAlignment)
        .pickyDockGithubBadge(githubBadgeState, alignment: githubBadgeAlignment)
        .accessibilityHidden(true)
    }

    private func todoRing(_ progress: PickyTodoProgressPresentation) -> some View {
        ZStack {
            Circle().stroke(DS.Colors.borderSubtle.opacity(0.7), lineWidth: 1.3)
            if progress.fraction > 0 {
                Circle()
                    .trim(from: 0, to: CGFloat(progress.fraction))
                    .stroke(
                        progress.isComplete ? DS.Colors.success : DS.Colors.info,
                        style: StrokeStyle(lineWidth: 1.3, lineCap: .round)
                    )
                    .rotationEffect(.degrees(-90))
                    .animation(.easeOut(duration: 0.2), value: progress.fraction)
            }
        }
        .frame(width: side * 1.2, height: side * 1.2)
    }
}

// MARK: - Session row

/// One Pickle in the list dock. A vertical dock renders it as a full-width
/// row, a horizontal dock as a fixed-width chip. The AppKit click host owns
/// open, the context menu, and the reorder handoff.
struct PickyHUDDockSessionRow: View {
    let session: PickyHUDDockSession
    let orientation: PickyHUDDockOrientation
    let isActive: Bool
    let isOpened: Bool
    let isScreenContextArmed: Bool
    let isScreenContextSticky: Bool
    let shortcutNumber: Int?
    let isCommandShortcutHintVisible: Bool
    let shouldFlashCompletion: Bool
    let isUnread: Bool
    let metrics: PickyHUDDockMetrics
    /// The floating copy that follows the cursor during a reorder.
    var isDragging: Bool = false
    var moveTargetGroups: [PickyDockGroup] = []
    var onMoveToGroup: (String) -> Void = { _ in }
    var onUngroup: (() -> Void)?
    var onOpen: () -> Void = {}
    var onToggleScreenContextTarget: () -> Void = {}
    var onToggleStickyScreenContextTarget: () -> Void = {}
    var onCompact: () -> Void = {}
    var onArchive: () -> Void = {}
    var onStop: () -> Void = {}
    var onDoneFlashConsumed: () -> Void = {}
    var onReorderHandoff: (NSPoint) -> Void = { _ in }
    /// Mirrors the native host's hover so the rail can show this Pickle's name
    /// in its shared title preview. Hover still drives the row's own visuals.
    var onHoverChanged: (Bool) -> Void = { _ in }
    /// Test-only body probe; production callers use the no-op default.
    var onBodyEvaluation: () -> Void = {}

    @State private var isHovered = false
    @State private var completionFlashIntensity: Double = 0
    @State private var completionFlashTask: Task<Void, Never>?
    @StateObject private var archiveReveal = PickyHUDArchiveHoverReveal()
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyDockCompactLayout) private var environmentCompactLayout
    @Environment(\.pickyDockHorizontalLayout) private var environmentHorizontalLayout
    @Environment(\.pickyCronScheduleStore) private var cronScheduleStore
    @Environment(\.pickyGithubPullRequestStore) private var githubStore

    private var isScreenContextTarget: Bool { isScreenContextArmed || isScreenContextSticky }
    private var isSelected: Bool { isOpened || isActive }

    /// Next Cron run or timed message for this Pickle. Evaluated at render;
    /// the detail line refreshes its own wording on a timer.
    private func nextSchedule(now: Date = Date()) -> PickySessionNextSchedule? {
        PickySessionNextSchedule.resolve(
            nextMessageAt: session.nextScheduledMessageAt,
            cron: cronScheduleStore?.schedules(piSessionFilePath: session.piSessionFilePath, now: now) ?? [],
            now: now
        )
    }

    /// The clock sits on the bottom corner on the same side as the unread and
    /// attention marks, so it faces the labels and never meets them.
    private var scheduleBadgeAlignment: Alignment? {
        guard nextSchedule() != nil else { return nil }
        if isHorizontalCompact { return .bottomLeading }
        if let compactLayout { return compactLayout.iconOnLeadingEdge ? .bottomTrailing : .bottomLeading }
        return .bottomTrailing
    }
    /// Reads only this session's GitHub model, so another Pickle's pull request never redraws this row.
    private var githubBadgeState: PickyHUDDockGithubBadgeState? {
        guard let model = githubStore?.model(for: session.id) else { return nil }
        return PickyHUDDockGithubBadgeState.resolve(model.summaries, watching: model.watching)
    }

    /// The top corner away from the labels: the clock takes a bottom corner and the unread and attention marks the top corner
    /// that faces the labels, so this one is free in every layout.
    private var githubBadgeAlignment: Alignment {
        if isHorizontalCompact { return .topLeading }
        if let compactLayout { return compactLayout.iconOnLeadingEdge ? .topLeading : .topTrailing }
        return .topLeading
    }
    private var showsDetailLine: Bool { metrics.showsRowDetailLine }
    private var showsShortcut: Bool { isCommandShortcutHintVisible && shortcutNumber != nil }

    /// Compact placement only applies to the vertical list. A horizontal rail
    /// draws fixed-width chips and has no edge lane to collapse into.
    private var compactLayout: PickyHUDDockCompactLayout? {
        orientation == .vertical ? environmentCompactLayout : nil
    }

    /// S vertical list: the title keeps the whole label lane, and what used
    /// to sit beside it rides on the icon lane (`usesDenseRows`).
    private var isDense: Bool { compactLayout != nil && metrics.usesDenseRows }

    /// Bounded horizontal rail: one fixed square cell, no inline title. The
    /// name is read from the rail's shared preview instead.
    private var isHorizontalCompact: Bool {
        orientation == .horizontal && environmentHorizontalLayout
    }

    private var horizontalCompactCellSide: CGFloat {
        metrics.horizontalCompactCellSide(fontScale: fontScale)
    }

    /// The archive affordance lives in the label lane, so a compact dock only
    /// offers it while the labels are actually on screen. The fixed icon lane
    /// keeps showing the Pickle's status glyph at every width. A bounded
    /// horizontal cell has no label lane at all: the rail puts a visible
    /// archive action in its shared preview instead.
    private var showsArchiveAction: Bool {
        isHovered && archiveReveal.isRevealed && !showsShortcut && !isDragging && !isHorizontalCompact
            && (compactLayout?.showsLabels ?? true)
    }

    private var frameWidth: CGFloat? {
        if isHorizontalCompact { return horizontalCompactCellSide }
        return orientation == .horizontal ? metrics.chipWidth : nil
    }

    private var frameHeight: CGFloat {
        if isHorizontalCompact { return horizontalCompactCellSide }
        return orientation == .horizontal
            ? metrics.chipHeight(fontScale: fontScale)
            : metrics.rowHeight(fontScale: fontScale)
    }

    var body: some View {
        let _ = onBodyEvaluation()
        let _ = PickyPerf.event("dock_row_body")
        content
            .padding(.horizontal, compactLayout == nil && !isHorizontalCompact ? metrics.rowHorizontalPadding : 0)
            .frame(width: frameWidth, height: frameHeight)
            .frame(maxWidth: orientation == .vertical ? .infinity : nil)
            .background(
                rowBackground
                    .padding(isHorizontalCompact ? PickyHUDDockHorizontalCompactLayout.fillInset : 0)
            )
            .opacity(session.status == .cancelled ? 0.6 : 1)
            .scaleEffect(isDragging ? 1.03 : 1)
            .shadow(color: .black.opacity(isDragging ? 0.28 : 0), radius: isDragging ? 8 : 0, y: isDragging ? 3 : 0)
            .contentShape(RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous))
            .overlay {
                if !isDragging {
                    PickyHUDDockIconClickHost(
                        onHoverChanged: { updateHover($0) },
                        onOpen: onOpen,
                        holes: clickHostHoles,
                        isScreenContextArmed: isScreenContextArmed,
                        isScreenContextSticky: isScreenContextSticky,
                        canCompact: actionAvailability.canCompact,
                        canStop: actionAvailability.canStop,
                        onToggleScreenContextTarget: onToggleScreenContextTarget,
                        onToggleStickyScreenContextTarget: onToggleStickyScreenContextTarget,
                        onCompact: onCompact,
                        onArchive: onArchive,
                        onStop: onStop,
                        moveTargetGroups: moveTargetGroups,
                        onMoveToGroup: onMoveToGroup,
                        onUngroup: onUngroup,
                        onReorderHandoff: onReorderHandoff
                    )
                }
            }
            .overlay(alignment: .trailing) {
                // The click host declines this slot, so the button owns it.
                if showsArchiveAction {
                    Button(action: onArchive) {
                        Image(systemName: "archivebox")
                            .font(.system(size: 10, weight: .semibold)) // design-token-exception: optical glyph inside the 18pt row action.
                            .foregroundStyle(DS.Colors.textSecondary)
                            .frame(width: metrics.rowActionSide, height: metrics.rowActionSide)
                            .background(
                                DS.Colors.surface3,
                                in: RoundedRectangle(cornerRadius: DS.CornerRadius.compact - 1, style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .focusable(false)
                    .help(L10n.t("group.list.action.archive"))
                    .accessibilityLabel(L10n.t("group.list.action.archive"))
                    .padding(.trailing, archiveTrailingInset)
                }
            }
            .onAppear {
                if shouldFlashCompletion { runCompletionFlash() }
            }
            .onChange(of: shouldFlashCompletion) { _, shouldFlash in
                if shouldFlash { runCompletionFlash() }
            }
            .onDisappear {
                completionFlashTask?.cancel()
                completionFlashTask = nil
                archiveReveal.cancel()
                // The native host is gone, so it can no longer report the
                // exit. Without this the rail would keep this Pickle's name in
                // its shared preview after the row disappears.
                if isHovered { updateHover(false) }
            }
            .animation(.easeOut(duration: 0.12), value: isHovered)
            .animation(.easeOut(duration: 0.12), value: archiveReveal.isRevealed)
            // The horizontal rail already shows the name in its preview row;
            // a tooltip there only repeats it. VoiceOver reads the label below.
            .help(isHorizontalCompact ? "" : PickyHUDDockRowStatusPresentation.title(for: session))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(L10n.t("dock.pickle.open.accessibility", PickyHUDDockRowStatusPresentation.title(for: session)))
            .accessibilityValue(accessibilityValue)
            .accessibilityHint(L10n.t("dock.pickle.interaction.help"))
            .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction(named: Text(L10n.t("group.list.action.archive")), onArchive)
    }

    /// The hovered archive button's own frame at the trailing edge. The band
    /// above and below it keeps belonging to the row.
    private var clickHostHoles: PickyHUDDockClickHostHoles {
        guard showsArchiveAction else { return .none }
        return PickyHUDDockClickHostHoles(trailing: .init(
            inset: archiveTrailingInset,
            width: metrics.rowActionSide,
            height: metrics.rowActionSide
        ))
    }

    /// Shared by the archive button's own padding and by the hole the click
    /// host punches for it, so the declined rect always matches the button.
    private var archiveTrailingInset: CGFloat {
        let outer = metrics.rowHorizontalPadding - 2
        guard let compactLayout else { return outer }
        return compactLayout.rowTrailingInset(outer: outer)
    }

    private func updateHover(_ hovering: Bool) {
        if isHovered != hovering { isHovered = hovering }
        archiveReveal.setHovering(hovering)
        onHoverChanged(hovering)
    }

    @ViewBuilder
    private var content: some View {
        Group {
            if isHorizontalCompact {
                horizontalCompactContent
            } else if let compactLayout {
                compactContent(compactLayout)
            } else {
                standardContent
            }
        }
    }

    private var standardContent: some View {
        HStack(spacing: metrics.rowContentSpacing) {
            glyph
            titleBlock
            Spacer(minLength: 2)
            trailingAccessory
                .opacity(showsArchiveAction ? 0 : 1)
        }
    }

    /// Same glyph, title, and accessories as the classic row, split across the
    /// fixed icon lane and the label lane. Unread and attention marks ride on
    /// the glyph so they stay readable while the labels are clipped away.
    private func compactContent(_ layout: PickyHUDDockCompactLayout) -> some View {
        PickyHUDDockCompactLanes(layout: layout) {
            // A dense row has no room beside its title, so the ⌘ number
            // replaces the glyph the way it does in a bounded horizontal cell.
            if isDense, showsShortcut, let shortcutNumber {
                PickyShortcutKeyBadge(label: "\(shortcutNumber)")
                    .transition(.opacity)
            } else {
                glyph
                    .overlay(alignment: layout.badgeAlignment) {
                        compactIconBadge
                            .offset(
                                x: layout.badgeOffset(2).width,
                                y: layout.badgeOffset(2).height
                            )
                    }
                    .overlay(alignment: layout.edgeMarkAlignment) {
                        if isDense, isScreenContextSticky {
                            stickyMark
                                .offset(layout.edgeMarkOffset(2))
                        }
                    }
            }
        } label: {
            HStack(spacing: metrics.rowContentSpacing) {
                titleBlock
                if !isDense {
                    Spacer(minLength: 2)
                    compactLabelAccessory
                        .opacity(showsArchiveAction ? 0 : 1)
                }
            }
            // design-token-exception: approved 2pt inset for compact row titles.
            .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding) + 2)
            .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
        }
    }

    /// Bounded horizontal cell: the same glyph and marks as every other
    /// layout, with the title and the inline archive button dropped. The ⌘
    /// hint replaces the glyph the way it replaces the trailing accessory in a
    /// classic row, because a 36pt cell cannot show both.
    private var horizontalCompactContent: some View {
        ZStack {
            if showsShortcut, let shortcutNumber {
                PickyShortcutKeyBadge(label: "\(shortcutNumber)")
                    .transition(.opacity)
            } else {
                glyph
                    .overlay(alignment: PickyHUDDockHorizontalCompactLayout.badgeAlignment) {
                        compactIconBadge
                            .offset(
                                x: PickyHUDDockHorizontalCompactLayout.badgeOffset(2).width,
                                y: PickyHUDDockHorizontalCompactLayout.badgeOffset(2).height
                            )
                    }
                    .overlay(alignment: PickyHUDDockHorizontalCompactLayout.markerAlignment) {
                        if isScreenContextSticky {
                            stickyMark
                                .offset(
                                    x: PickyHUDDockHorizontalCompactLayout.markerOffset(2).width,
                                    y: PickyHUDDockHorizontalCompactLayout.markerOffset(2).height
                                )
                        }
                    }
            }
        }
        .frame(width: horizontalCompactCellSide, height: horizontalCompactCellSide)
    }

    private var glyph: some View {
        PickyHUDDockRowGlyph(
            status: session.status,
            todoState: session.todoState,
            isScreenContextTarget: isScreenContextTarget,
            side: metrics.rowGlyphSide,
            scheduleBadgeAlignment: scheduleBadgeAlignment,
            githubBadgeState: githubBadgeState,
            githubBadgeAlignment: githubBadgeAlignment
        )
    }

    private var titleBlock: some View {
        VStack(alignment: .leading, spacing: 0) {
            let title = Text(PickyHUDDockRowStatusPresentation.title(for: session))
                .pickyFont(
                    size: metrics.pickleTitleFontSize - (isDense ? metrics.denseLabelFontTrim : 0),
                    weight: .medium
                )
                .foregroundStyle(
                    session.status == .completed && !isSelected && !isUnread
                        ? DS.Colors.textBody : DS.Colors.textPrimary
                )
                .lineLimit(1)
            if isDense {
                PickyHUDDockFadingLine { title }
            } else {
                title.truncationMode(.tail)
            }
            if showsDetailLine {
                detailLine
            }
        }
    }

    private var detailLine: some View {
        HStack(spacing: 0) {
            if session.status != .completed {
                Text(PickyHUDDockRowStatusPresentation.label(session.status))
                    .foregroundStyle(PickyDockPickleStatusVisual.color(session.status))
                Text(" · ").foregroundStyle(DS.Colors.textTertiary)
            }
            if nextSchedule() != nil {
                // The next schedule replaces the relative time; its wording
                // ("30분 후") goes stale, so only this part ticks.
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    if let schedule = nextSchedule(now: context.date) {
                        HStack(spacing: 3) {
                            PickyDockScheduleClockMark(side: 8.5)
                            Text(schedule.text(now: context.date))
                        }
                        .foregroundStyle(DS.Colors.textSecondary)
                    } else {
                        Text(PickyHUDDockRelativeTimePresentation.text(for: session.previewUpdatedAt))
                            .foregroundStyle(DS.Colors.textTertiary)
                    }
                }
            } else {
                Text(PickyHUDDockRelativeTimePresentation.text(for: session.previewUpdatedAt))
                    .foregroundStyle(DS.Colors.textTertiary)
            }
        }
        .font(PickyHUDTypography.meta)
        .lineLimit(1)
    }

    /// Unread wins over the status mark, matching the classic row's trailing
    /// accessory. The command-number hint is not mirrored here: it is a
    /// label-lane hint and would not fit beside a 15pt glyph.
    @ViewBuilder
    private var compactIconBadge: some View {
        if isUnread {
            Circle()
                .fill(DS.Colors.notification)
                .frame(width: metrics.rowUnreadDotSide, height: metrics.rowUnreadDotSide)
        } else if PickyHUDDockRowStatusPresentation.needsResponse(session.status) {
            PickyDockAttentionDot(status: session.status, side: metrics.rowAttentionDotSide)
        }
    }

    /// Label-lane half of the trailing accessory. Unread and attention marks
    /// moved to the glyph, so only the sticky pin and the ⌘ number remain.
    @ViewBuilder
    private var compactLabelAccessory: some View {
        HStack(spacing: 4) {
            if isScreenContextSticky {
                stickyMark
            }
            if showsShortcut, let shortcutNumber {
                PickyShortcutKeyBadge(label: "\(shortcutNumber)")
                    .transition(.opacity)
            }
        }
    }

    /// Sticky screen-context mark, shared by every layout so the pin reads the
    /// same whether it sits beside a title or on a bounded cell.
    private var stickyMark: some View {
        Image(systemName: "pin.fill")
            .font(.system(size: 9, weight: .semibold)) // design-token-exception: optical pin mark beside the row title.
            .foregroundStyle(DS.Colors.accentText)
    }

    @ViewBuilder
    private var trailingAccessory: some View {
        HStack(spacing: 4) {
            if isScreenContextSticky {
                stickyMark
            }
            if showsShortcut, let shortcutNumber {
                PickyShortcutKeyBadge(label: "\(shortcutNumber)")
                    .transition(.opacity)
            } else {
                if isUnread {
                    Circle()
                        .fill(DS.Colors.notification)
                        .frame(width: metrics.rowUnreadDotSide, height: metrics.rowUnreadDotSide)
                } else if PickyHUDDockRowStatusPresentation.needsResponse(session.status) {
                    PickyDockAttentionDot(status: session.status, side: metrics.rowAttentionDotSide)
                }
            }
        }
    }

    private var rowBackground: some View {
        let shape = RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
        return ZStack(alignment: .leading) {
            shape.fill(
                isDragging ? DS.Colors.surface3
                    : isSelected ? DS.Colors.accentSubtle
                    : isHovered ? DS.Colors.surface2 : Color.clear
            )
            shape.fill(DS.Colors.success.opacity(0.24 * completionFlashIntensity))
            if isScreenContextTarget {
                shape.strokeBorder(DS.Colors.accentText.opacity(0.85), lineWidth: 1)
            }
        }
    }

    private var actionAvailability: PickyHUDDockSessionActionAvailability {
        PickyHUDDockSessionActionAvailability.resolve(
            status: session.status,
            canRequestCompaction: session.canRequestDockCompaction
        )
    }

    private var accessibilityValue: String {
        var parts = [PickyHUDDockRowStatusPresentation.label(session.status)]
        if isUnread { parts.append(L10n.t("dock.unread")) }
        if let schedule = nextSchedule() { parts.append(schedule.text(now: Date())) }
        if let githubBadgeState { parts.append(githubBadgeState.accessibilityText) }
        return parts.joined(separator: ", ")
    }

    private func runCompletionFlash() {
        completionFlashTask?.cancel()
        onDoneFlashConsumed()
        completionFlashTask = Task { @MainActor in
            for _ in 0..<2 {
                if Task.isCancelled { return }
                withAnimation(.easeOut(duration: 0.18)) { completionFlashIntensity = 1.0 }
                try? await Task.sleep(nanoseconds: 220_000_000)
                if Task.isCancelled { return }
                withAnimation(.easeIn(duration: 0.45)) { completionFlashIntensity = 0.0 }
                try? await Task.sleep(nanoseconds: 480_000_000)
            }
        }
    }
}

// MARK: - Group header

/// Header of a group section. Clicking toggles the inline member list; the
/// color swatch opens the color menu and `+` creates a Pickle in this group.
/// A collapsed header keeps attention glyphs and an unread dot visible.
struct PickyHUDDockGroupHeaderRow<AddButton: View>: View {
    let group: PickyDockGroup
    let orientation: PickyHUDDockOrientation
    let members: [PickyHUDDockSession]
    /// See `PickyHUDDockRowStatusPresentation.groupUnreadCount`.
    let unreadCount: Int
    /// See `PickyHUDDockRowStatusPresentation.groupRunningCount`.
    var runningCount: Int = 0
    let metrics: PickyHUDDockMetrics
    let isSelected: Bool
    let isDropTargeted: Bool
    /// Keeps hover affordances visible while the group's new-Pickle popover is open.
    let isAddPresented: Bool
    let onToggleCollapsed: () -> Void
    let onSetColor: (PickyDockGroupColor) -> Void
    let onReorderBegan: () -> Void
    let onReorderChanged: (CGSize) -> Void
    let onReorderEnded: (CGSize) -> Void
    /// Mirrors the native host's hover so the rail can show this group's name
    /// in its shared title preview. Hover still drives the header's own visuals.
    var onHoverChanged: (Bool) -> Void = { _ in }
    @ViewBuilder let addButton: () -> AddButton

    @State private var isHovered = false
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyDockCompactLayout) private var environmentCompactLayout
    @Environment(\.pickyDockHorizontalLayout) private var environmentHorizontalLayout

    private var showsActions: Bool { isHovered || isAddPresented }

    private var compactLayout: PickyHUDDockCompactLayout? {
        orientation == .vertical ? environmentCompactLayout : nil
    }

    /// Bounded horizontal rail: one fixed square folder cell. The name, the
    /// color control, and `+` move to the rail's shared preview, so the native
    /// host keeps the whole cell as a single collapse/expand and reorder target.
    private var isHorizontalCompact: Bool {
        orientation == .horizontal && environmentHorizontalLayout
    }

    private var horizontalCompactCellSide: CGFloat {
        metrics.horizontalCompactCellSide(fontScale: fontScale)
    }

    /// Hover affordances that live in the label lane. A compact header keeps
    /// its hover tint on the visible lane, but never leaves the `+` or the
    /// color swatch behind the clip as a click, keyboard, or VoiceOver target.
    private var showsLabelActions: Bool {
        showsActions && !isHorizontalCompact && (compactLayout?.showsLabels ?? true)
    }

    /// S vertical list: the name keeps the label lane (`usesDenseRows`).
    private var isDense: Bool { compactLayout != nil && metrics.usesDenseRows }

    /// A dense header leaves the color to its folder; the color menu stays in
    /// the header's context menu.
    private var showsColorSwatch: Bool {
        !isHorizontalCompact && !isDense && (compactLayout?.showsLabels ?? true)
    }

    /// A dense header counts only what it hides: an expanded group shows its
    /// rows, and the hover `+` takes the count's place.
    private var showsCount: Bool {
        !isDense || (group.isCollapsed && !showsLabelActions)
    }

    /// A compact list has no padding of its own, so the classic 1pt leading
    /// inset would push the swatch onto the shell border.
    private var headerOuterPadding: CGFloat { metrics.rowHorizontalPadding }

    private var contentSpacing: CGFloat {
        orientation == .horizontal ? PickyHUDDockGroupHeaderLayout.horizontalSpacing : 6
    }

    private var leadingPadding: CGFloat {
        orientation == .horizontal ? PickyHUDDockGroupHeaderLayout.horizontalLeadingPadding : 1
    }

    private var trailingPadding: CGFloat {
        orientation == .horizontal
            ? PickyHUDDockGroupHeaderLayout.horizontalTrailingPadding
            : metrics.rowHorizontalPadding
    }

    /// Only color and add controls decline native header clicks. Compact
    /// headers use the folder for disclosure; classic headers retain a chevron.
    private var clickHostHoles: PickyHUDDockClickHostHoles {
        // A bounded cell draws no SwiftUI control of its own, so the host owns
        // every point of the square.
        guard !isHorizontalCompact else { return .none }
        let swatchSlot = metrics.groupHeaderSwatchSide + PickyHUDDockGroupHeaderLayout.swatchHitPadding * 2
        let actionWidth = orientation == .horizontal
            ? PickyHUDDockGroupHeaderLayout.horizontalSummarySlotWidth(metrics: metrics)
            : metrics.rowActionSide
        return PickyHUDDockClickHostHoles(
            leading: showsColorSwatch
                ? .init(inset: leadingControlInset, width: swatchSlot, height: swatchSlot)
                : nil,
            trailing: showsLabelActions
                ? .init(
                    inset: trailingControlInset + (compactLayout == nil
                        ? PickyHUDDockGroupHeaderLayout.chevronWidth + contentSpacing : 0),
                    width: actionWidth,
                    height: metrics.rowActionSide
                )
                : nil
        )
    }

    /// Holes are measured from the header's own bounds, so a compact header has
    /// to add the fixed icon lane back in on whichever side it occupies.
    private var leadingControlInset: CGFloat {
        guard let compactLayout else { return leadingPadding }
        return compactLayout.rowLeadingInset(outer: headerOuterPadding)
    }

    private var trailingControlInset: CGFloat {
        guard let compactLayout else { return trailingPadding }
        return compactLayout.rowTrailingInset(outer: headerOuterPadding)
    }

    private var frameWidth: CGFloat? {
        isHorizontalCompact ? horizontalCompactCellSide : nil
    }

    private var frameHeight: CGFloat {
        if isHorizontalCompact { return horizontalCompactCellSide }
        return orientation == .horizontal
            ? metrics.chipHeight(fontScale: fontScale)
            : metrics.groupHeaderHeight(fontScale: fontScale)
    }

    var body: some View {
        Group {
            if isHorizontalCompact {
                folderIcon(
                    badgeAlignment: PickyHUDDockHorizontalCompactLayout.badgeAlignment,
                    badgeOffset: PickyHUDDockHorizontalCompactLayout.badgeOffset(2),
                    runningBadgeAlignment: .bottomTrailing
                )
            } else if let compactLayout {
                PickyHUDDockCompactLanes(layout: compactLayout) {
                    folderIcon(
                        badgeAlignment: compactLayout.badgeAlignment,
                        badgeOffset: compactLayout.badgeOffset(3),
                        // Diagonal to the unread dot, which faces the labels.
                        runningBadgeAlignment: compactLayout.iconOnLeadingEdge ? .bottomLeading : .bottomTrailing,
                        runningBadgeOutset: metrics.groupRunningBadgeOutset
                    )
                } label: {
                    headerContent
                        // A dense header has no swatch before the name, so the name takes
                        // the 2pt inset Pickle titles use and lines up with them.
                        // design-token-exception: approved 2pt inset for compact row titles.
                        .padding(
                            .leading,
                            compactLayout.labelLeadingPadding(outer: headerOuterPadding) + (isDense ? 2 : 0)
                        )
                        .padding(.trailing, compactLayout.labelTrailingPadding(outer: headerOuterPadding))
                        .accessibilityHidden(!compactLayout.showsLabels)
                }
            } else {
                headerContent
                    .padding(.leading, leadingPadding)
                    .padding(.trailing, trailingPadding)
            }
        }
        .frame(width: frameWidth, height: frameHeight)
        .frame(maxWidth: orientation == .vertical ? .infinity : nil)
        .background {
            // The native host owns click (toggle) versus drag (group reorder),
            // except in the holes it leaves for the color menu and the `+`.
            // The folder lane deliberately keeps no hole, so clicking the
            // folder toggles the group like the rest of the header.
            ZStack {
                headerBackground
                    .padding(isHorizontalCompact ? PickyHUDDockHorizontalCompactLayout.fillInset : 0)
                    .allowsHitTesting(false)
                PickyHUDDockGroupTileClickHost(
                    onHoverChanged: { updateHover($0) },
                    onActivate: onToggleCollapsed,
                    holes: clickHostHoles,
                    onReorderBegan: onReorderBegan,
                    onReorderChanged: onReorderChanged,
                    onReorderEnded: onReorderEnded
                )
            }
        }
        .onDisappear {
            // The native host can no longer report the exit, so the rail would
            // otherwise keep this group's name in its shared preview.
            if isHovered { updateHover(false) }
        }
        .animation(.easeOut(duration: 0.12), value: showsActions)
        .help(isHorizontalCompact ? "" : group.displayName)
        .accessibilityElement(children: isHorizontalCompact ? .ignore : .contain)
        .accessibilityLabel(group.displayName)
        .accessibilityValue(accessibilityValue)
        .accessibilityAddTraits(isSelected ? [.isHeader, .isSelected] : .isHeader)
        .accessibilityAction(named: Text(L10n.t(group.isCollapsed ? "group.menu.expand" : "group.menu.collapse")), onToggleCollapsed)
    }

    private var accessibilityValue: String {
        var parts = [L10n.t("group.folder.accessibility.value", members.count, unreadCount)]
        if runningCount > 0 {
            parts.append(L10n.t("group.folder.accessibility.running", runningCount))
        }
        parts.append(L10n.t(group.isCollapsed ? "common.collapsed" : "common.expanded"))
        return parts.joined(separator: ", ")
    }

    private func updateHover(_ hovering: Bool) {
        if isHovered != hovering { isHovered = hovering }
        onHoverChanged(hovering)
    }

    /// Group identity that survives a layout with no room for the name: the
    /// group color on a folder, plus the collapsed unread mark that would
    /// otherwise sit in the labels.
    private func folderIcon(
        badgeAlignment: Alignment,
        badgeOffset: CGSize,
        runningBadgeAlignment: Alignment,
        runningBadgeOutset: CGFloat = PickyHUDDockGroupRunningBadgeLayout.outset
    ) -> some View {
        PickyHUDDockGroupFolderGlyph(
            group: group,
            unreadCount: unreadCount,
            side: metrics.rowActionSide,
            unreadDotSide: metrics.rowUnreadDotSide,
            badgeAlignment: badgeAlignment,
            badgeOffset: badgeOffset,
            runningCount: runningCount,
            runningBadgeAlignment: runningBadgeAlignment,
            runningBadgeOutset: runningBadgeOutset
        )
    }

    private var headerContent: some View {
        HStack(spacing: contentSpacing) {
            if showsColorSwatch {
                colorMenu
            }
            if isDense {
                PickyHUDDockFadingLine {
                    Text(group.displayName)
                        .pickyFont(
                            size: metrics.groupHeaderNameFontSize - metrics.denseLabelFontTrim,
                            weight: .semibold
                        )
                        .foregroundStyle(nameColor)
                        .lineLimit(1)
                }
                .allowsHitTesting(false)
            } else {
                Text(group.displayName)
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundStyle(nameColor)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(
                        width: orientation == .horizontal
                            ? PickyHUDDockGroupHeaderLayout.horizontalNameWidth(
                                name: group.displayName, metrics: metrics, fontScale: fontScale)
                            : nil,
                        alignment: .leading
                    )
                    .allowsHitTesting(false)
            }
            if showsCount {
                Text("\(members.count)")
                    .font(isDense ? PickyHUDTypography.meta : PickyHUDTypography.supporting)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .layoutPriority(1)
                    .fixedSize()
                    .allowsHitTesting(false)
            }
            if orientation == .vertical {
                // A dense name already takes the rest of the lane.
                if !isDense { Spacer(minLength: 2) }
                // An empty summary still costs a stack gap, which would
                // truncate a collapsed name earlier than the expanded one.
                if hasTrailingSummary {
                    trailingSummary
                }
            } else {
                // Keep a real view in the slot: a frame on an empty view
                // collapses, so the `+` would widen the chip on hover.
                ZStack { trailingSummary }
                    .frame(
                        width: PickyHUDDockGroupHeaderLayout.horizontalSummarySlotWidth(metrics: metrics),
                        height: metrics.rowActionSide
                    )
            }
            if compactLayout == nil { chevron }
        }
    }

    private var nameColor: Color {
        showsActions || isDropTargeted ? DS.Colors.textPrimary : DS.Colors.textSecondary
    }

    /// A plain button that opens a native color menu. SwiftUI `Menu` labels
    /// on macOS do not draw arbitrary shapes, so the swatch would disappear.
    private var colorMenu: some View {
        Button {
            PickyHUDDockGroupColorMenu.present(current: group.color, onSelect: onSetColor)
        } label: {
            RoundedRectangle(cornerRadius: metrics.groupHeaderSwatchCornerRadius, style: .continuous)
                .fill(group.color.accent)
                .frame(width: metrics.groupHeaderSwatchSide, height: metrics.groupHeaderSwatchSide)
                .padding(PickyHUDDockGroupHeaderLayout.swatchHitPadding)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusable(false)
        .help(PickyHUDDockGroupContextMenuPresentation.colorTitle)
        .accessibilityLabel(PickyHUDDockGroupContextMenuPresentation.colorTitle)
        .accessibilityValue(group.color.localizedName)
    }

    private var hasTrailingSummary: Bool {
        if compactLayout != nil { return showsLabelActions }
        return showsActions || (group.isCollapsed && unreadCount > 0)
    }

    /// A collapsed header shows one unread dot; per-Pickle status lives in
    /// the expanded rows. A compact header moves that dot onto the folder in
    /// the fixed lane, where it stays visible at the resting width.
    @ViewBuilder
    private var trailingSummary: some View {
        if showsLabelActions {
            addButton()
        } else if compactLayout == nil, group.isCollapsed, unreadCount > 0 {
            Circle()
                .fill(DS.Colors.notification)
                .frame(width: metrics.rowUnreadDotSide, height: metrics.rowUnreadDotSide)
                .allowsHitTesting(false)
        }
    }

    private var chevron: some View {
        Image(systemName: chevronSymbol)
            .font(.system(size: 8, weight: .bold)) // design-token-exception: optical disclosure glyph in a compact header.
            .foregroundStyle(DS.Colors.textTertiary)
            .frame(width: PickyHUDDockGroupHeaderLayout.chevronWidth)
            .allowsHitTesting(false)
    }

    private var chevronSymbol: String {
        switch orientation {
        case .vertical: group.isCollapsed ? "chevron.right" : "chevron.down"
        case .horizontal: group.isCollapsed ? "chevron.right" : "chevron.left"
        }
    }

    private var headerBackground: some View {
        let shape = RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
        let collapsedChipTint = orientation == .horizontal && group.isCollapsed
        return ZStack {
            shape.fill(
                isDropTargeted ? DS.Colors.accentSubtle
                    : showsActions ? DS.Colors.surface2
                    : isSelected ? DS.Colors.accentSubtle
                    : collapsedChipTint ? group.color.accent.opacity(0.08) : Color.clear
            )
            if isDropTargeted {
                shape.strokeBorder(DS.Colors.accentText, lineWidth: 1.2)
            }
        }
    }
}

/// Native color menu opened from a group header's color swatch.
@MainActor
enum PickyHUDDockGroupColorMenu {
    private final class Target: NSObject {
        let onSelect: (PickyDockGroupColor) -> Void
        init(onSelect: @escaping (PickyDockGroupColor) -> Void) { self.onSelect = onSelect }

        @objc func select(_ sender: NSMenuItem) {
            guard let raw = sender.representedObject as? Int,
                  let color = PickyDockGroupColor(rawValue: raw) else { return }
            onSelect(color)
        }
    }

    static func present(current: PickyDockGroupColor, onSelect: @escaping (PickyDockGroupColor) -> Void) {
        guard let event = NSApp.currentEvent, let view = event.window?.contentView else { return }
        let target = Target(onSelect: onSelect)
        let menu = NSMenu()
        // Picky sets light/dark per view, not on NSApp; follow the dock's mode.
        menu.appearance = view.effectiveAppearance
        for color in PickyDockGroupColor.palette {
            let item = NSMenuItem(title: color.localizedName, action: #selector(Target.select(_:)), keyEquivalent: "")
            item.target = target
            item.representedObject = color.rawValue
            item.image = color.menuSwatchImage
            item.state = color == current ? .on : .off
            menu.addItem(item)
        }
        // Runs a modal tracking loop, so `target` stays alive until a choice is made.
        NSMenu.popUpContextMenu(menu, with: event, for: view)
        withExtendedLifetime(target) {}
    }
}

/// `+` inside a hovered group header.
struct PickyHUDDockGroupAddButton: View {
    let side: CGFloat
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "plus")
                .font(.system(size: 10, weight: .semibold)) // design-token-exception: optical glyph inside the 18pt header action.
                .foregroundStyle(DS.Colors.textSecondary)
                .frame(width: side, height: side)
                .background(
                    DS.Colors.surface3,
                    in: RoundedRectangle(cornerRadius: DS.CornerRadius.compact - 1, style: .continuous)
                )
        }
        .buttonStyle(.plain)
        .focusable(false)
        .help(L10n.t("group.list.newPickle.accessibilityLabel"))
        .accessibilityLabel(L10n.t("group.list.newPickle.accessibilityLabel"))
        .accessibilityHint(L10n.t("group.list.newPickle.hint"))
    }
}

/// Always-present `+` at the end of an expanded group in the horizontal rail.
/// It sits next to the group's cells, so starting a Pickle in the group never
/// depends on the hover-driven preview row staying on that group.
struct PickyHUDDockGroupAddSlot: View {
    let metrics: PickyHUDDockMetrics
    let isPresented: Bool
    let onHoverChanged: (Bool) -> Void
    let action: () -> Void

    @State private var isHovered = false
    @Environment(\.pickyAppFontScale) private var fontScale

    private var isHighlighted: Bool { isHovered || isPresented }

    var body: some View {
        let cell = metrics.horizontalCompactCellSide(fontScale: fontScale)
        let width = metrics.horizontalGroupAddSlotWidth(fontScale: fontScale)
        Button(action: action) {
            Image(systemName: "plus")
                .font(.system(size: 11, weight: .semibold)) // design-token-exception: optical glyph inside the narrow group add slot.
                .foregroundStyle(isHighlighted ? DS.Colors.textPrimary : DS.Colors.textTertiary)
                .frame(width: width - 4, height: max(metrics.rowActionSide, cell - 14))
                .background(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                        .fill(isHighlighted ? DS.Colors.surface3 : Color.clear)
                )
                .frame(width: width, height: cell)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusable(false)
        .onHover { hovering in
            if isHovered != hovering { isHovered = hovering }
            onHoverChanged(hovering)
        }
        .animation(.easeOut(duration: 0.12), value: isHighlighted)
        .accessibilityLabel(L10n.t("group.list.newPickle.accessibilityLabel"))
        .accessibilityHint(L10n.t("group.list.newPickle.hint"))
    }
}

/// Drop target shown inside an expanded group with no visible members.
/// Clicking it starts a Pickle in this group.
///
/// A vertical list draws it as an empty Pickle row: the same height, title
/// column, and glyph lane the first Pickle will take, so nothing moves when one
/// lands. A horizontal rail keeps the dashed chip.
struct PickyHUDDockEmptyGroupPlaceholder: View {
    let orientation: PickyHUDDockOrientation
    let metrics: PickyHUDDockMetrics
    let isDropTargeted: Bool
    let onCreatePickle: () -> Void

    @State private var isHovered = false
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyDockCompactLayout) private var environmentCompactLayout
    @Environment(\.pickyDockHorizontalLayout) private var environmentHorizontalLayout

    /// Equal gap between the vertical row's hover/drop fill and the group card
    /// on the left, right, and bottom.
    static let verticalFillInset: CGFloat = 4

    private var compactLayout: PickyHUDDockCompactLayout? {
        orientation == .vertical ? environmentCompactLayout : nil
    }

    /// Bounded horizontal rail: the drop hint shrinks to the same square cell
    /// as every other entry, keeping only the `+`.
    private var isHorizontalCompact: Bool {
        orientation == .horizontal && environmentHorizontalLayout
    }

    var body: some View {
        Button(action: onCreatePickle) {
            if orientation == .vertical {
                verticalRow
            } else {
                horizontalChip
            }
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            if isHovered != hovering { isHovered = hovering }
        }
        .accessibilityLabel(L10n.t("dock.startPickle"))
        .accessibilityHint(L10n.t("dock.startPickle.hint"))
    }

    // MARK: Vertical empty row

    private var rowTint: Color {
        isDropTargeted ? DS.Colors.accentText : isHovered ? DS.Colors.textSecondary : DS.Colors.textTertiary
    }

    /// Names what happens next: dropping, clicking, or either at rest.
    private var rowCopy: String {
        if isDropTargeted { return L10n.t("dock.group.empty.dropTarget") }
        if isHovered { return L10n.t("dock.startPickle") }
        return L10n.t("dock.group.empty.dropHint")
    }

    private var rowFill: Color {
        isDropTargeted ? DS.Colors.accentSubtle : isHovered ? DS.Colors.surface2 : Color.clear
    }

    private var verticalRow: some View {
        Group {
            if let compactLayout {
                PickyHUDDockCompactLanes(layout: compactLayout) {
                    emptyGlyph
                } label: {
                    rowLabel
                        .padding(.leading, compactLayout.labelLeadingPadding(outer: metrics.rowHorizontalPadding) + 2
                            + (compactLayout.iconOnLeadingEdge ? 0 : metrics.groupMemberIndent))
                        .padding(.trailing, compactLayout.labelTrailingPadding(outer: metrics.rowHorizontalPadding)
                            + (compactLayout.iconOnLeadingEdge ? metrics.groupMemberIndent : 0))
                        .accessibilityHidden(!compactLayout.showsLabels)
                }
            } else {
                HStack(spacing: metrics.rowContentSpacing) {
                    emptyGlyph
                    rowLabel
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, metrics.rowHorizontalPadding + metrics.groupMemberIndent)
            }
        }
        .frame(height: metrics.rowHeight(fontScale: fontScale))
        .frame(maxWidth: .infinity)
        .background(
            // The card already keeps `groupCardInnerBottom` under its last row,
            // so the vertical inset only adds the difference.
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(rowFill)
                .padding(.horizontal, Self.verticalFillInset)
                .padding(.vertical, max(0, Self.verticalFillInset - metrics.groupCardInnerBottom))
        )
        // The expanded group card owns the drop outline; a second one inside
        // it reads as noise.
        .contentShape(Rectangle())
    }

    private var rowLabel: some View {
        Text(rowCopy)
            .pickyFont(size: metrics.pickleTitleFontSize, weight: .regular)
            .foregroundStyle(rowTint)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    /// Sized like a Pickle row glyph so the lane reads as "a Pickle goes here".
    private var emptyGlyph: some View {
        let side = metrics.rowGlyphSide
        let lineWidth: CGFloat = 1.2
        // An even ring-to-plus gap keeps the plus on whole points at every
        // preset; an odd gap lands it half a point toward the bottom right.
        var plusSide = (side * 0.46).rounded()
        if Int(side - plusSide) % 2 != 0 { plusSide += 1 }
        // Whole dash/gap pairs, so no seam doubles a dash.
        let dash = CGFloat.pi * (side - lineWidth) / 24
        let isSolid = isHovered || isDropTargeted
        return ZStack {
            Circle()
                .strokeBorder(rowTint, style: StrokeStyle(lineWidth: lineWidth, dash: isSolid ? [] : [dash, dash]))
                .allowsHitTesting(false)
            // Drawn rather than an SF Symbol, whose baseline and side bearings
            // sit it a fraction of a point off the ring's center.
            PickyHUDDockPlusMark()
                .stroke(rowTint, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .frame(width: plusSide, height: plusSide)
        }
        .frame(width: side, height: side)
    }

    // MARK: Horizontal chip

    private var horizontalFrameWidth: CGFloat {
        isHorizontalCompact ? metrics.horizontalCompactCellSide(fontScale: fontScale) : metrics.chipWidth
    }

    private var horizontalFrameHeight: CGFloat {
        isHorizontalCompact
            ? metrics.horizontalCompactCellSide(fontScale: fontScale)
            : metrics.chipHeight(fontScale: fontScale)
    }

    private var chipTint: Color {
        isDropTargeted ? DS.Colors.accentText : DS.Colors.textTertiary
    }

    /// Keeps a bounded cell's dashed outline off its neighbours, matching the
    /// inset the session and group cells use for their fills.
    private var chromeInset: CGFloat {
        isHorizontalCompact ? PickyHUDDockHorizontalCompactLayout.fillInset : 0
    }

    private var horizontalChip: some View {
        Group {
            if isHorizontalCompact {
                Image(systemName: "plus")
                    .font(PickyHUDTypography.supporting)
                    .foregroundStyle(chipTint)
            } else {
                // The hint never shrinks to fit: when it does not fit the slot it gives way to the same "+" the compact slot uses.
                ViewThatFits(in: .horizontal) {
                    Text(L10n.t("dock.group.empty.dropHint"))
                        .font(PickyHUDTypography.meta)
                        .foregroundStyle(chipTint)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(.horizontal, DS.Spacing.space1)
                    Image(systemName: "plus")
                        .font(PickyHUDTypography.supporting)
                        .foregroundStyle(chipTint)
                }
            }
        }
        .frame(width: horizontalFrameWidth, height: horizontalFrameHeight)
        .background(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(isDropTargeted ? DS.Colors.accentSubtle : Color.clear)
                .padding(chromeInset)
        )
        .overlay(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .strokeBorder(
                    isDropTargeted ? DS.Colors.accentText : DS.Colors.borderStrong,
                    style: StrokeStyle(lineWidth: 1, dash: [3, 3])
                )
                .allowsHitTesting(false)
                .padding(chromeInset)
        )
        .contentShape(Rectangle())
    }
}

/// A `+` centered exactly in its frame.
struct PickyHUDDockPlusMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        path.move(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        return path
    }
}
