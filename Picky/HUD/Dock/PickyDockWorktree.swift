import SwiftUI

struct PickyDockWorktree: Identifiable, Equatable {
    let id: String
    let repository: String
    let groupID: String?
    let started: Date
    var failed = false

    func elapsed(at date: Date) -> String? {
        let seconds = Int(date.timeIntervalSince(started))
        guard !failed, seconds >= 3 else { return nil }
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }
}

extension PickyHUDDockState {
    func projection(layout: PickyDockLayout) -> PickyDockProjection {
        PickyDockProjector.project(layout: layout, visibleSessionIDs: snapshot.activeSessions.reversed().map(\.id),
                                   worktrees: worktrees)
    }
}

extension PickyDockProjector {
    // Only the display plan gets these slots. The Host layout, drag destinations,
    // card universe and keyboard shortcuts must never acquire a placeholder.
    static func project(
        layout: PickyDockLayout, visibleSessionIDs: [String], worktrees: [PickyDockWorktree]
    ) -> PickyDockProjection {
        var layout = layout
        var ids = visibleSessionIDs
        for request in worktrees {
            ids.append(request.id)
            guard let groupID = request.groupID, layout.container(forSessionID: request.id) == nil,
                  let index = layout.entries.firstIndex(where: {
                      if case .group(let group) = $0 { return group.id == groupID && !group.isCollapsed }
                      return false
                  }), case .group(var group) = layout.entries[index] else { continue }
            group.memberSessionIDs.append(request.id)
            layout.entries[index] = .group(group)
        }
        var result = PickyDockProjector.project(layout: layout, visibleSessionIDs: ids)
        result.worktrees = worktrees
        return result
    }
}

struct PickyDockWorktreeRow: View {
    let request: PickyDockWorktree
    let orientation: PickyHUDDockOrientation
    let metrics: PickyHUDDockMetrics
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyDockCompactLayout) private var compact
    @Environment(\.pickyDockHorizontalLayout) private var horizontal
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var status: String {
        request.failed ? L10n.t("dock.worktree.failed.accessibility", request.repository)
            : L10n.t("dock.worktree.creating.accessibility", request.repository)
    }

    private var label: some View { PickyDockWorktreeLabel(request: request) }

    var body: some View {
        let cell = orientation == .horizontal && horizontal
        let side = metrics.horizontalCompactCellSide(fontScale: fontScale)
        let height = orientation == .vertical
            ? metrics.rowHeight(fontScale: fontScale) : metrics.chipHeight(fontScale: fontScale)
        let width = orientation == .horizontal ? metrics.chipWidth : nil
        Group {
            if cell {
                icon
            } else if orientation == .vertical, let compact {
                PickyHUDDockCompactLanes(layout: compact) { icon } label: {
                    if compact.showsLabels {
                        label.padding(.leading, compact.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
                            .padding(.trailing, compact.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
                    }
                }
            } else {
                HStack(spacing: metrics.rowContentSpacing) { icon; label }
                    .padding(.horizontal, metrics.rowHorizontalPadding)
            }
        }
        .frame(width: cell ? side : width, height: cell ? side : height)
        .frame(maxWidth: orientation == .vertical ? .infinity : nil)
        .background(request.failed ? DS.Colors.surface2 : DS.Colors.accentSubtle,
                    in: RoundedRectangle(cornerRadius: metrics.rowCornerRadius))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: status))
        .help(status)
        .id("session:\(request.id)")
    }

    @ViewBuilder private var icon: some View {
        if request.failed {
            Image(systemName: "exclamationmark.circle").foregroundStyle(DS.Colors.destructiveText)
        } else {
            Image(systemName: "progress.indicator").foregroundStyle(DS.Colors.accentText)
                .symbolEffect(.variableColor.iterative, options: .repeating, isActive: !reduceMotion)
        }
    }
}

struct PickyDockWorktreeLabel: View {
    let request: PickyDockWorktree
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        HStack(spacing: DS.Spacing.space1) {
            if request.failed {
                Text(L10n.t("dock.worktree.failed"))
                    .foregroundStyle(DS.Colors.destructiveText).fontWeight(.semibold).layoutPriority(1)
                Spacer(minLength: 0)
            } else {
                Image(systemName: "arrow.triangle.branch").foregroundStyle(DS.Colors.accentText)
            }
            Text(request.repository).truncationMode(.middle)
                .foregroundStyle(request.failed ? DS.Colors.textSecondary : DS.Colors.textPrimary)
            if !request.failed {
                Spacer(minLength: 0)
                TimelineView(.periodic(from: request.started, by: 1)) { context in
                    if let elapsed = request.elapsed(at: context.date) {
                        Text(elapsed).font(Font(PickyHUDTypography.metaNSFont(fontScale: fontScale)))
                            .monospacedDigit().foregroundStyle(DS.Colors.textSecondary).layoutPriority(1)
                    }
                }
            }
        }.lineLimit(1).font(Font(PickyHUDTypography.supportingNSFont(fontScale: fontScale)))
    }
}
