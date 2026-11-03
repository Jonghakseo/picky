//
//  PickyGithubPullRequestChipView.swift
//  Picky
//
//  The PR chip of the conversation card's context line (docs/github-connector-plan.md 5.5): the number in the PR's state color,
//  then the review verdict, the unresolved-thread count, and the CI mark of an open pull request, and a blue dot when something
//  new is waiting. A review that is only waiting draws nothing (it is how every open pull request starts) unless two or more
//  people are asked, which draws the approval count ("1/2"); CI is its glyph
//  alone. The geometry (5 x 2 padding, the 0.5pt outline, the 5% light and 10% dark tint) is the badge's before it,
//  so the context line does not shift. Every glyph has its own shape, so no state is color alone.
//

import SwiftUI

extension PickyGithubChipPresentation.State {
    var color: Color {
        switch self {
        case .open: DS.Integration.GitHub.prOpen
        case .merged: DS.Integration.GitHub.prMerged
        case .closed: DS.Integration.GitHub.prClosed
        case .draft: DS.Integration.GitHub.prDraft
        }
    }
}

extension PickyGithubChipPresentation.Review {
    var symbol: String? {
        switch self {
        case .none, .waiting: nil
        case .approved: "checkmark.circle.fill"
        case .changesRequested: "arrow.uturn.backward.circle.fill"
        }
    }

    /// Changes requested is a state that waits for the user, not a failure: the warning color, not the red.
    var color: Color {
        switch self {
        case .none, .waiting: DS.Colors.textSecondary
        case .approved: DS.Colors.successText
        case .changesRequested: DS.Colors.warningText
        }
    }
}

extension PickyGithubChipPresentation.CI {
    var symbol: String? {
        switch self {
        case .none: nil
        case .passing: "checkmark"
        case .failing: "xmark"
        case .running: "circle.dotted"
        }
    }

    var color: Color {
        switch self {
        case .none: DS.Colors.textTertiary
        case .passing: DS.Colors.successText
        case .failing: DS.Colors.destructiveText
        case .running: DS.Colors.info
        }
    }
}

struct PickyGithubPullRequestChipView: View {
    let presentation: PickyGithubChipPresentation
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let stateColor = presentation.state.color
        HStack(spacing: DS.Spacing.space1) {
            Image("github-logo")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 11, height: 11)
                .foregroundColor(stateColor)
                .accessibilityHidden(true)
            Text(verbatim: "#\(presentation.number)")
                .font(PickyHUDTypography.metaMonospacedSemibold)
                .foregroundColor(stateColor)
            if let word = presentation.stateWordKey {
                Text(L10n.t(word))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(stateColor)
            }
            if presentation.showsProgress {
                progressGlyphs
            }
        }
        .lineLimit(1)
        // Light keeps the tint at 5%: the fg-grade state colors sit near the 4.5:1 AA floor on white, so a 10% tint
        // would drag them under it. Dark has more headroom and keeps the 10% tint for chip legibility.
        .padding(.horizontal, 5) // design-token-exception: the chip keeps the 5 x 2 geometry it shares with the link badges, so the context line does not shift
        .padding(.vertical, 2) // design-token-exception: same 5 x 2 geometry as the link badges
        .background(Capsule().fill(stateColor.opacity(colorScheme == .dark ? 0.10 : 0.05)))
        .overlay(Capsule().stroke(stateColor.opacity(0.32), lineWidth: 0.5))
        .overlay(alignment: .topTrailing) {
            if presentation.hasUnreadActivity {
                Circle()
                    .fill(DS.Colors.accent)
                    .frame(width: 6, height: 6)
                    .overlay(Circle().stroke(DS.Colors.surface1, lineWidth: 1.5))
                    .offset(x: 2, y: -2)
                    .accessibilityHidden(true)
            }
        }
        .fixedSize()
    }

    /// The review verdict, the thread count, and the CI mark, after the number. Approved with CI passing is one check, not two.
    @ViewBuilder
    private var progressGlyphs: some View {
        if presentation.review == .waiting, let approvals = presentation.approvals {
            // Not everyone asked has approved: an open check and the count, in the neutral color, so it never reads as done.
            HStack(spacing: 2) {
                Image(systemName: "checkmark.circle")
                    .font(PickyHUDTypography.metaSemibold)
                Text(verbatim: "\(approvals.approved)/\(approvals.total)")
                    .font(PickyHUDTypography.metaMonospacedSemibold)
            }
            .foregroundColor(DS.Colors.textSecondary)
            .accessibilityHidden(true)
        } else if let symbol = presentation.review.symbol {
            Image(systemName: symbol)
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(presentation.review.color)
                .accessibilityHidden(true)
        }
        if presentation.unresolvedThreads > 0 {
            HStack(spacing: 2) {
                Image(systemName: "text.bubble")
                    .font(PickyHUDTypography.metaSemibold)
                Text(verbatim: "\(presentation.unresolvedThreads)")
                    .font(PickyHUDTypography.metaMonospacedSemibold)
            }
            .foregroundColor(DS.Colors.textSecondary)
            .accessibilityHidden(true)
        }
        if let symbol = presentation.ci.symbol, !(presentation.ci == .passing && presentation.review == .approved) {
            Image(systemName: symbol)
                .font(PickyHUDTypography.badgeIconBold)
                .foregroundColor(presentation.ci.color)
                .accessibilityHidden(true)
        }
    }
}
