//
//  PickyComposerBackground.swift
//  Picky
//
//  The composer's fill and border for its current state. The composer decides
//  the state (`PickyComposerPolicy.composerBorderState`); this only
//  draws it.
//

import SwiftUI

struct PickyComposerBackground: View {
    let borderState: PickyComposerBorderState
    /// Typing lands in this composer now. Drawn as a fill so it shows under every border, the running one included.
    var ownsKeyboard = false
    let isFileDropTargeted: Bool
    let bashAccentColor: Color

    var body: some View {
        RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
            .fill(fill)
            .overlay {
                // Priority: drag-hover beats everything because that's the
                // action the user is currently performing. Bash mode beats
                // the running animation so the "this submit will execute,
                // not converse" cue stays unambiguous even on a live session.
                switch borderState {
                case .fileDrop:
                    RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                        .stroke(DS.Colors.accentText.opacity(0.85), lineWidth: 1)
                case .bash:
                    RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                        .stroke(bashAccentColor.opacity(0.9), lineWidth: 1)
                case .running:
                    PickyRunningComposerBorder()
                case .focused:
                    RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                        .stroke(DS.Colors.borderStrong, lineWidth: 1)
                case .rest:
                    RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                        .stroke(DS.Colors.borderSubtle, lineWidth: 0.5)
                }
            }
    }

    private var fill: Color {
        if isFileDropTargeted { return DS.Colors.accentSubtle.opacity(0.28) }
        // Typing lifts the field: white in light mode, where surface3 would sink it into a disabled-looking grey.
        return ownsKeyboard ? Color(light: DS.Colors.surface1, dark: DS.Colors.surface3) : DS.Colors.surface2.opacity(0.55)
    }
}
