//
//  PickyHUDDockGithubBadge.swift
//  Picky
//
//  "GitHub auto-management is on for this Pickle's pull request" mark on the dock glyph. Drawn in the schedule clock's grammar
//  (the same 9pt footprint, knocked out of the glyph by a transparent gap) on the top corner away from the labels: the clock
//  takes a bottom corner and the unread and attention marks the top corner that faces the labels, so this is the corner every
//  layout still has free. Paused adds a slash, so it does not differ from the running mark by color alone.
//

import SwiftUI

enum PickyHUDDockGithubBadgeState: Equatable {
    /// An open pull request of this Pickle is handed to it by itself when a review, a comment, or a CI failure comes.
    case managing
    /// Auto-management is on but the safety net stopped it (the popover offers "다시 시작").
    case paused

    /// Only an open pull request is handed over by itself, and nothing is while the card's "PR 지켜보기" switch is off or the
    /// account cannot see the pull request. One that still hands over wins over a paused one.
    static func resolve(_ summaries: [PickyGithubPullRequestSummary], watching: Bool) -> Self? {
        guard watching else { return nil }
        let managed = summaries.filter { $0.state == .open && $0.autoManage && !$0.isUnreadable }
        if managed.contains(where: { !$0.autoManagePaused }) { return .managing }
        return managed.isEmpty ? nil : .paused
    }

    var accessibilityText: String {
        switch self {
        case .managing: L10n.t("dock.github.autoManage")
        case .paused: L10n.t("dock.github.autoManagePaused")
        }
    }
}

enum PickyHUDDockGithubBadgeLayout {
    static let side: CGFloat = PickyHUDDockScheduleBadgeLayout.side
    static let knockoutGap: CGFloat = PickyHUDDockScheduleBadgeLayout.knockoutGap
    static let outset: CGFloat = PickyHUDDockScheduleBadgeLayout.outset

    static func offset(for alignment: Alignment) -> CGSize {
        CGSize(
            width: alignment.horizontal == .leading ? -outset : outset,
            height: alignment.vertical == .top ? -outset : outset
        )
    }
}

/// The GitHub mark, with a slash through it while paused.
struct PickyDockGithubAutoManageMark: View {
    let state: PickyHUDDockGithubBadgeState
    var side: CGFloat = PickyHUDDockGithubBadgeLayout.side

    private var color: Color {
        state == .paused ? DS.Colors.warningText : DS.Colors.textSecondary
    }

    var body: some View {
        ZStack {
            if state == .paused {
                logo
                    .mask {
                        ZStack {
                            Rectangle()
                            PickyDockBadgeSlash().stroke(lineWidth: side * 0.31).blendMode(.destinationOut)
                        }
                        .compositingGroup()
                    }
                PickyDockBadgeSlash()
                    .stroke(color, style: StrokeStyle(lineWidth: side * 0.12, lineCap: .round))
            } else {
                logo
            }
        }
        .foregroundColor(color)
        .frame(width: side, height: side)
        .accessibilityHidden(true)
    }

    private var logo: some View {
        Image("github-logo")
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
    }
}

private struct PickyDockBadgeSlash: Shape {
    func path(in rect: CGRect) -> Path {
        let inset = rect.width * 0.08
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + inset, y: rect.minY + inset))
        path.addLine(to: CGPoint(x: rect.maxX - inset, y: rect.maxY - inset))
        return path
    }
}

extension View {
    /// Cuts a gap out of this glyph at `alignment` and draws the GitHub auto-management mark in it. `nil` leaves the glyph untouched.
    @ViewBuilder
    func pickyDockGithubBadge(_ state: PickyHUDDockGithubBadgeState?, alignment: Alignment) -> some View {
        if let state {
            let layout = PickyHUDDockGithubBadgeLayout.self
            let offset = layout.offset(for: alignment)
            let knockout = layout.side + layout.knockoutGap * 2
            self
                .mask {
                    ZStack(alignment: alignment) {
                        Rectangle()
                        Color.clear
                            .frame(width: layout.side, height: layout.side)
                            .overlay(Circle().frame(width: knockout, height: knockout))
                            .offset(offset)
                            .blendMode(.destinationOut)
                    }
                    .compositingGroup()
                }
                .overlay(alignment: alignment) {
                    PickyDockGithubAutoManageMark(state: state).offset(offset)
                }
        } else {
            self
        }
    }
}
