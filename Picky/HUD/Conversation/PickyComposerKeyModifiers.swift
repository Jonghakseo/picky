//
//  PickyComposerKeyModifiers.swift
//  Picky
//

import AppKit
import SwiftUI

extension EventModifiers {
    /// The chord modifiers the composer's key policies care about, bridged from an AppKit event.
    init(nsEventFlags flags: NSEvent.ModifierFlags) {
        self = []
        if flags.contains(.shift) { insert(.shift) }
        if flags.contains(.option) { insert(.option) }
        if flags.contains(.control) { insert(.control) }
        if flags.contains(.command) { insert(.command) }
    }
}
