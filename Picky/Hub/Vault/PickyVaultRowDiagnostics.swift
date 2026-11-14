#if DEBUG
import AppKit
import SwiftUI

/// Offscreen scroll checks observe row lifetime, not the native controls a toggle style happens to draw.
/// Disabled outside an explicit measurement; Release builds contain no markers.
enum PickyVaultRowDiagnostics {
    static var isEnabled = false

    struct Marker: NSViewRepresentable {
        let itemID: String

        func makeNSView(context: Context) -> RowView { RowView(itemID: itemID) }
        func updateNSView(_ view: RowView, context: Context) { view.itemID = itemID }
    }

    final class RowView: NSView {
        var itemID: String

        init(itemID: String) {
            self.itemID = itemID
            super.init(frame: .zero)
            setAccessibilityElement(false)
        }

        required init?(coder: NSCoder) { nil }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
}
#endif
