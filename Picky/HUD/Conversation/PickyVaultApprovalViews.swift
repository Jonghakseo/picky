//
//  PickyVaultApprovalViews.swift
//  Picky
//
//  The line a Vault approval shows beside its buttons while the question denies itself after a limit: "No answer in 24 seconds
//  denies it". The conversation bubble and the main agent's question panel draw the same one.
//

import SwiftUI

struct PickyVaultApprovalDeadlineLine: View {
    let deadline: Date

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let remaining = PickyVaultApprovalPresentation.remainingSeconds(until: deadline, now: context.date)
            if remaining > 0 {
                HStack(spacing: 4) {
                    Image(systemName: "timer")
                        .accessibilityHidden(true)
                    Text(verbatim: L10n.t("vault.approval.deadline", Int64(remaining)))
                        .monospacedDigit()
                        .lineLimit(1)
                }
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
                .accessibilityElement(children: .combine)
            }
        }
    }
}
