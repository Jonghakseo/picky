//
//  PickyPermissionGuideRow.swift
//  Picky
//
//  Marks a permission row as the card the guide flies to System Settings. While it is away the
//  row's place stays empty with a dashed outline.
//

import AppKit
import SwiftUI

extension View {
    @ViewBuilder
    func pickyPermissionGuideRow(_ permission: PickyGuidedPermission?, guide: PickyPermissionGuide) -> some View {
        if let permission {
            modifier(PickyPermissionGuideRow(permission: permission, guide: guide))
        } else {
            self
        }
    }
}

private struct PickyPermissionGuideRow: ViewModifier {
    let permission: PickyGuidedPermission
    @ObservedObject var guide: PickyPermissionGuide

    func body(content: Content) -> some View {
        let isAway = guide.active == permission
        content
            .opacity(isAway ? 0 : 1)
            .disabled(isAway)
            .accessibilityHidden(isAway)
            .overlay {
                if isAway {
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control)
                        .strokeBorder(PickyHubTheme.Colors.border, style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
                        .padding(DS.Spacing.space1)
                        .allowsHitTesting(false)
                    // The panel's back button is out of reach while System Settings is minimized or hidden.
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        Text(l10n: "permissionGuide.row.away")
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        PickyHubTextLink(title: "common.cancel") { guide.end(.cancelled) }
                    }
                }
            }
            .background(PickyPermissionRowAnchor(permission: permission))
    }
}

private struct PickyPermissionRowAnchor: NSViewRepresentable {
    let permission: PickyGuidedPermission

    func makeNSView(context: Context) -> PickyPermissionRowAnchorView {
        let view = PickyPermissionRowAnchorView(permission: permission)
        PickyPermissionRowAnchorView.all.add(view)
        return view
    }

    func updateNSView(_ view: PickyPermissionRowAnchorView, context: Context) {
        view.fontScale = context.environment.pickyAppFontScale
    }
}

/// Where a row is on screen. The setup screen, the dashboard, and Settings each have one.
final class PickyPermissionRowAnchorView: NSView {
    static let all = NSHashTable<PickyPermissionRowAnchorView>.weakObjects()

    let permission: PickyGuidedPermission
    var fontScale: CGFloat = 1

    init(permission: PickyGuidedPermission) {
        self.permission = permission
        super.init(frame: .zero)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    static func visible(_ permission: PickyGuidedPermission) -> PickyPermissionRowAnchorView? {
        all.allObjects.first {
            $0.permission == permission && $0.window?.isVisible == true
                && !$0.isHiddenOrHasHiddenAncestor && !$0.visibleRect.isEmpty
        }
    }

    var screenFrame: CGRect? { window?.convertToScreen(convert(bounds, to: nil)) }

    /// The row as the user sees it, drawn from its window.
    var picture: NSImage? {
        guard let content = window?.contentView else { return nil }
        return content.pickySnapshot(of: content.convert(bounds, from: self))
    }
}
