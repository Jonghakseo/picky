//
//  PickyHUDDaemonHealthPanel.swift
//  Picky
//
//  Persistent HUD notice for the local picky-agentd service. Unlike a toast it
//  stays until the cause clears or the user closes it; the Hub dashboard card
//  keeps the full recovery actions after it is closed.
//

import AppKit
import SwiftUI

enum PickyHUDDaemonHealthPanelPolicy {
    static let contentWidth = PickyHUDNoticeMetrics.cardContentWidth
    static let inset: CGFloat = 16
    static let screenMargin: CGFloat = 18
    static var panelWidth: CGFloat { contentWidth + inset * 2 }
}

enum PickyHUDDaemonHealthPanelLayout {
    /// Top-right of the visible frame (AppKit `maxY` is the top edge), clear of
    /// the bottom-right toast slot so a session error toast never covers it.
    static func panelFrame(visibleFrame: CGRect, panelSize: CGSize) -> CGRect {
        let margin = PickyHUDDaemonHealthPanelPolicy.screenMargin
        let width = min(panelSize.width, max(0, visibleFrame.width - margin * 2))
        let height = min(panelSize.height, max(0, visibleFrame.height - margin * 2))
        return CGRect(
            x: visibleFrame.maxX - width - margin,
            y: visibleFrame.maxY - height - margin,
            width: width,
            height: height
        )
    }
}

struct PickyHUDDaemonHealthPanelView: View {
    let presentation: PickyDaemonHealthPresentation
    let onAction: (PickyDaemonHealthAction) -> Void
    let onShowDetails: () -> Void
    let onDismiss: () -> Void

    private var isRestarting: Bool { presentation.kind == .restarting }
    private var isFailure: Bool { presentation.kind == .failed }

    var body: some View {
        PickyHUDNoticeCard(
            tone: isFailure ? .warning : .neutral,
            glyph: isFailure ? .symbol("exclamationmark.triangle.fill") : .progress,
            title: Text(verbatim: presentation.title),
            detail: Text(verbatim: presentation.detail),
            emphasized: isFailure,
            buttons: buttons,
            onDismiss: isRestarting ? nil : onDismiss
        )
    }

    /// Details first, the recovery action last as the one prominent button. Switching now stops running work, so it is
    /// offered but not prominent.
    private var buttons: [PickyHUDNoticeButton] {
        guard !isRestarting else { return [] }
        if presentation.kind == .switchingVersion {
            var buttons = [PickyHUDNoticeButton(L10n.t("daemonHealth.action.details"), perform: onShowDetails)]
            for action in presentation.allActions {
                buttons.append(PickyHUDNoticeButton(L10n.t(action.titleKey)) { onAction(action) })
            }
            return buttons
        }
        var buttons = [PickyHUDNoticeButton(L10n.t("daemonHealth.action.details"), perform: onShowDetails)]
        if let primary = presentation.primaryAction {
            buttons.append(PickyHUDNoticeButton(L10n.t(primary.titleKey), prominent: true) { onAction(primary) })
        }
        return buttons
    }
}

struct PickyHUDDaemonHealthPanelRoot: View {
    let presentation: PickyDaemonHealthPresentation
    let onAction: (PickyDaemonHealthAction) -> Void
    let onShowDetails: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        PickyHUDDaemonHealthPanelView(
            presentation: presentation,
            onAction: onAction,
            onShowDetails: onShowDetails,
            onDismiss: onDismiss
        )
        .padding(PickyHUDDaemonHealthPanelPolicy.inset)
        .fixedSize(horizontal: false, vertical: true)
    }
}
