//
//  PickyHUDToast.swift
//  Picky
//
//  A short, transient notice with one optional action, built from the shared
//  notice family (`PickyHUDNotice.swift`). Callers own the panel or window,
//  placement, and lifetime (see `PickyHUDArchiveUndoToast` for the screen
//  panel factory and bottom-right layout). Spec: design/COMPONENTS.md "HUD notice".
//

import SwiftUI

struct PickyHUDToastView: View {
    typealias Tone = PickyHUDNoticeTone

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
        HStack(alignment: .center, spacing: PickyHUDNoticeMetrics.iconTextGap) {
            PickyHUDNoticeHeadline(
                tone: tone,
                glyph: .symbol(systemImage),
                title: title,
                detail: detail,
                detailLineLimit: detailLineLimit,
                textMaxWidth: textMaxWidth
            )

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
                        .fixedSize()
                        .contentShape(Capsule(style: .continuous))
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }

            if let onDismiss {
                PickyHUDNoticeDismissButton(action: onDismiss)
            }
        }
        .padding(.horizontal, PickyHUDNoticeMetrics.horizontalInset)
        .padding(.vertical, PickyHUDNoticeMetrics.toastVerticalInset)
        .pickyHUDNoticeChrome(tone: tone)
    }
}
