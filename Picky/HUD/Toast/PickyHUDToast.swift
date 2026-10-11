//
//  PickyHUDToast.swift
//  Picky
//
//  Shared chrome for screen-level HUD toasts: a short, transient notice beside
//  the desktop edge with one optional action. Callers own the panel, placement,
//  and lifetime (see `PickyHUDArchiveUndoToast` for the panel factory and
//  bottom-right layout). Spec: design/COMPONENTS.md "HUD toast".
//

import SwiftUI

struct PickyHUDToastView: View {
    /// Meaning of the leading icon. Tone never replaces the title: the text says what happened.
    enum Tone: Equatable {
        /// A completed change the user may want to undo (archive).
        case notice
        /// A requested action did not happen.
        case error

        var tint: Color {
            switch self {
            case .notice: DS.Colors.warningText
            case .error: DS.Colors.destructiveText
            }
        }

        var iconBackground: Color {
            switch self {
            case .notice: DS.Colors.warning.opacity(0.15)
            case .error: DS.Colors.destructiveText.opacity(0.14)
            }
        }
    }

    struct Action {
        let title: LocalizedStringKey
        let perform: () -> Void
    }

    let tone: Tone
    let systemImage: String
    let title: Text
    var detail: Text?
    /// Undo-style toasts show a single truncated name; error causes may need two lines.
    var detailLineLimit = 1
    /// Caps the text column so a toast with an action stays compact. `nil` lets the
    /// text use the width the caller gives the toast.
    var textMaxWidth: CGFloat?
    var action: Action?
    var onDismiss: (() -> Void)?

    var body: some View {
        // Two-line causes pin the icon to the title; single-line toasts center everything.
        HStack(alignment: detail != nil && detailLineLimit > 1 ? .top : .center, spacing: 9) {
            Image(systemName: systemImage)
                .pickyFont(size: 11, weight: .semibold)
                .foregroundColor(tone.tint)
                .frame(width: 22, height: 22)
                .background(Circle().fill(tone.iconBackground))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 1) {
                title
                    .pickyFont(size: 11.5, weight: .semibold, design: .rounded)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    detail
                        .pickyFont(size: 10, weight: .medium, design: .rounded)
                        .foregroundColor(DS.Colors.textTertiary)
                        .lineLimit(detailLineLimit)
                        .truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: detailLineLimit > 1)
                }
            }
            .frame(maxWidth: textMaxWidth ?? .infinity, alignment: .leading)

            if let action {
                // Padding and capsule live inside the label so the whole visible
                // pill is the hit target, not only the text glyphs.
                Button(action: action.perform) {
                    Text(action.title)
                        .pickyFont(size: 10.5, weight: .semibold, design: .rounded)
                        .foregroundColor(DS.Colors.accentText)
                        .padding(.horizontal, DS.Spacing.space2)
                        .padding(.vertical, DS.Spacing.space1)
                        .background(
                            Capsule(style: .continuous)
                                .fill(DS.Colors.accentText.opacity(0.12))
                                .overlay(Capsule(style: .continuous).strokeBorder(DS.Colors.accentText.opacity(0.24), lineWidth: 0.7))
                        )
                        .contentShape(Capsule(style: .continuous))
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }

            if let onDismiss {
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .pickyFont(size: 9, weight: .semibold)
                        .foregroundColor(DS.Colors.textTertiary)
                        .padding(DS.Spacing.space1)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(L10n.t("common.dismiss"))
                .accessibilityLabel(L10n.t("common.dismiss"))
            }
        }
        .padding(.horizontal, PickyHUDNoticeMetrics.horizontalInset)
        .padding(.vertical, PickyHUDNoticeMetrics.toastVerticalInset)
        .background(
            PickyHUDMaterialFill(
                    shape: RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous),
                    fallback: DS.Colors.surface1
                )
                .overlay(RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous).fill(DS.Colors.surface1.opacity(0.28)))
                .overlay(RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous).strokeBorder(DS.Colors.borderSubtle.opacity(0.55), lineWidth: 0.8))
        )
        .shadow(color: Color.black.opacity(PickyHUDNoticeMetrics.shadowOpacity), radius: PickyHUDNoticeMetrics.shadowRadius, y: PickyHUDNoticeMetrics.shadowYOffset)
    }
}
