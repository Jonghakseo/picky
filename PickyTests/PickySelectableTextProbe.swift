//
//  PickySelectableTextProbe.swift
//  PickyTests
//

import AppKit

/// A run of text the user can select and copy, with the view that hosts it.
struct PickySelectableText {
    let string: String
    let view: NSView
    let isEditable: Bool
}

/// The text in `view` a user can select, read the way Copy reaches it.
///
/// SwiftUI's `.textSelection(.enabled)` backs each selectable `Text` with its own AppKit view. Up to the macOS 26 SDK
/// that view was an `NSTextField`; from the macOS 27 SDK it is a text interaction view with no string property, which
/// answers the standard Services protocol instead. Reading through that protocol (select all, then write the selection
/// to a private pasteboard) checks what a user can copy without depending on either backing class. The general
/// pasteboard is never touched.
@MainActor
func pickySelectableTexts(in view: NSView) -> [PickySelectableText] {
    // A hidden view shows nothing to select. From the macOS 27 SDK, SwiftUI keeps the views of rows a filter removed,
    // hidden, instead of removing them.
    guard !view.isHidden else { return [] }
    var found: [PickySelectableText] = []
    if let field = view as? NSTextField {
        if field.isSelectable {
            found.append(PickySelectableText(string: field.stringValue, view: field, isEditable: field.isEditable))
        }
    } else if let text = view as? NSTextView {
        if text.isSelectable {
            found.append(PickySelectableText(string: text.string, view: text, isEditable: text.isEditable))
        }
    } else if let requestor = view as? NSServicesMenuRequestor,
              view.responds(to: #selector(NSText.selectAll(_:))),
              let string = pickyCopiedText(of: view, requestor: requestor) {
        found.append(PickySelectableText(string: string, view: view, isEditable: view is NSTextInputClient))
    }
    return found + view.subviews.flatMap { pickySelectableTexts(in: $0) }
}

@MainActor
private func pickyCopiedText(of view: NSView, requestor: NSServicesMenuRequestor) -> String? {
    let pasteboard = NSPasteboard(name: NSPasteboard.Name("picky-tests-selection-\(UUID().uuidString)"))
    defer { pasteboard.releaseGlobally() }
    pasteboard.clearContents()
    view.perform(#selector(NSText.selectAll(_:)), with: nil)
    guard requestor.writeSelection?(to: pasteboard, types: [.string]) == true else { return nil }
    return pasteboard.string(forType: .string)
}
