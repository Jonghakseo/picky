//
//  PickyErrorDetailsView.swift
//  Picky
//
//  The original text of a failure, for whoever wants to read or report it.
//  Closed until asked for. agentd already took credentials out of the text.
//

import SwiftUI

struct PickyErrorDetailsView: View {
    let details: String
    @Binding var isExpanded: Bool
    var onCopy: ((String) -> Void)? = nil

    /// A stack can run to hundreds of lines; the box scrolls instead of pushing the conversation away.
    private static let maximumHeight: CGFloat = 160

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                link(isExpanded ? "hud.error.details.hide" : "hud.error.details.show") { isExpanded.toggle() }
                if let onCopy {
                    link("hud.error.details.copy") { onCopy(details) }
                }
            }
            if isExpanded {
                ScrollView(.vertical) {
                    Text(verbatim: details)
                        .font(PickyHUDTypography.labelMonospacedMedium)
                        .foregroundColor(DS.Colors.textSecondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(7)
                }
                .frame(maxHeight: Self.maximumHeight)
                .fixedSize(horizontal: false, vertical: true)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous).fill(DS.Colors.surface2.opacity(0.86)))
            }
        }
    }

    private func link(_ key: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(verbatim: L10n.t(key))
                .font(PickyHUDTypography.labelMedium)
                .foregroundColor(DS.Colors.textTertiary)
                .underline()
        }
        .buttonStyle(.plain)
    }
}
