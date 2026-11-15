//
//  PickyToggleStyles.swift
//  Picky
//
//  Switches and check boxes that keep their color while Picky is not the active app.
//

import SwiftUI

// The system switch and check box turn gray whenever their window is not the key
// window. Picky's HUD is a panel that often is not key, and the Hub is read beside
// other apps, so a gray "on" switch looked like a switch that was off or disabled.
// These styles draw the control themselves, so only the value and `isEnabled`
// change how it looks. `scripts/check-architecture-rules.js` keeps the system
// styles out of the rest of `Picky/`.

/// The colors a Picky toggle draws with: the HUD's Action Blue or the Hub's.
struct PickyTogglePalette {
    let on: Color
    /// Track of a switch that is off.
    let offTrack: Color
    /// Outline of a check box that is off.
    let offBorder: Color

    // Read when a toggle is drawn, not kept: the colors follow the live theme.
    static var hud: PickyTogglePalette {
        PickyTogglePalette(on: DS.Colors.accent, offTrack: DS.Colors.borderStrong, offBorder: DS.Colors.borderStrong)
    }

    static var hub: PickyTogglePalette {
        PickyTogglePalette(
            on: PickyHubTheme.Colors.action,
            offTrack: PickyHubTheme.Colors.border,
            offBorder: PickyHubTheme.Colors.textTertiary
        )
    }
}

/// A switch. Without `showsLabel` only the switch is drawn and the label is read by VoiceOver, which is what
/// `.labelsHidden()` did for the system switch (a custom style cannot see that modifier before macOS 15).
struct PickySwitchToggleStyle: ToggleStyle {
    var palette: PickyTogglePalette = .hud
    var showsLabel = false

    func makeBody(configuration: Configuration) -> some View {
        PickySwitchToggleBody(configuration: configuration, palette: palette, showsLabel: showsLabel)
    }
}

/// A check box with its label after it. The whole row toggles it, like the system one.
struct PickyCheckboxToggleStyle: ToggleStyle {
    var palette: PickyTogglePalette = .hud

    func makeBody(configuration: Configuration) -> some View {
        PickyCheckboxToggleBody(configuration: configuration, palette: palette)
    }
}

extension ToggleStyle where Self == PickySwitchToggleStyle {
    static var pickySwitch: PickySwitchToggleStyle { PickySwitchToggleStyle() }

    static func pickySwitch(_ palette: PickyTogglePalette, showsLabel: Bool = false) -> PickySwitchToggleStyle {
        PickySwitchToggleStyle(palette: palette, showsLabel: showsLabel)
    }
}

extension ToggleStyle where Self == PickyCheckboxToggleStyle {
    static var pickyCheckbox: PickyCheckboxToggleStyle { PickyCheckboxToggleStyle() }

    static func pickyCheckbox(_ palette: PickyTogglePalette) -> PickyCheckboxToggleStyle {
        PickyCheckboxToggleStyle(palette: palette)
    }
}

/// Sizes of the system switch and check box on macOS 26 and later, so swapping the style moves nothing.
enum PickyToggleMetrics {
    static func switchSize(_ controlSize: ControlSize) -> CGSize {
        switch controlSize {
        case .mini: CGSize(width: 36, height: 16)
        case .small: CGSize(width: 44, height: 20)
        default: CGSize(width: 54, height: 24)
        }
    }

    static func checkboxSide(_ controlSize: ControlSize) -> CGFloat {
        switch controlSize {
        case .mini: 12
        case .small: 14
        default: 16
        }
    }

    static let knobInset: CGFloat = 2
    static let knobAspect: CGFloat = 1.65
    static let disabledOpacity: Double = 0.5
}

private struct PickySwitchToggleBody: View {
    let configuration: ToggleStyleConfiguration
    let palette: PickyTogglePalette
    let showsLabel: Bool

    @Environment(\.controlSize) private var controlSize
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(spacing: DS.Spacing.space2) {
                if showsLabel { configuration.label }
                track
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyToggleButtonStyle())
        .opacity(isEnabled ? 1 : PickyToggleMetrics.disabledOpacity)
        .accessibilityRepresentation {
            Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch)
        }
    }

    private var track: some View {
        let size = PickyToggleMetrics.switchSize(controlSize)
        let inset = PickyToggleMetrics.knobInset
        let knobHeight = size.height - inset * 2
        let knobWidth = (knobHeight * PickyToggleMetrics.knobAspect).rounded()
        let travel = size.width - inset * 2 - knobWidth
        return Capsule(style: .continuous)
            .fill(configuration.isOn ? palette.on : palette.offTrack)
            .frame(width: size.width, height: size.height)
            .overlay(alignment: .leading) {
                Capsule(style: .continuous)
                    .fill(Color.white)
                    .shadow(color: Color.black.opacity(0.2), radius: 1, y: 0.5)
                    .frame(width: knobWidth, height: knobHeight)
                    .padding(.leading, inset)
                    .offset(x: configuration.isOn ? travel : 0)
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: configuration.isOn)
    }
}

private struct PickyCheckboxToggleBody: View {
    let configuration: ToggleStyleConfiguration
    let palette: PickyTogglePalette

    @Environment(\.controlSize) private var controlSize
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(spacing: 6) { // design-token-exception: the system check box's gap to its label
                box
                configuration.label
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyToggleButtonStyle())
        .opacity(isEnabled ? 1 : PickyToggleMetrics.disabledOpacity)
        .accessibilityRepresentation {
            Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.checkbox)
        }
    }

    private var box: some View {
        let side = PickyToggleMetrics.checkboxSide(controlSize)
        let shape = RoundedRectangle(cornerRadius: side * 0.25, style: .continuous)
        return shape
            .fill(configuration.isOn ? palette.on : Color.clear)
            .overlay(shape.strokeBorder(configuration.isOn ? Color.clear : palette.offBorder, lineWidth: 1))
            .overlay {
                PickyCheckmarkShape()
                    .stroke(Color.white, style: StrokeStyle(lineWidth: max(1.5, side * 0.12), lineCap: .round, lineJoin: .round))
                    .opacity(configuration.isOn ? 1 : 0)
            }
            .frame(width: side, height: side)
    }
}

private struct PickyCheckmarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + rect.width * 0.26, y: rect.minY + rect.height * 0.53))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.43, y: rect.minY + rect.height * 0.69))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.75, y: rect.minY + rect.height * 0.32))
        return path
    }
}

/// Draws the label as it is: the toggle body already shows the value and the disabled state.
private struct PickyToggleButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
    }
}
