// Phone bezel for PWA captures. Copied from the README promo renderer.
import AppKit
import SwiftUI

struct PhoneFrame: View {
    // iPhone 18 Pro: https://www.apple.com/iphone-18-pro/specs/
    // 1206×2622 pixels at 460 ppi, in a 71.9×150 mm body.
    static let screenSize = CGSize(width: 402, height: 874)
    static let bodyAspect: CGFloat = 71.9 / 150
    static let screenToBodyHeight: CGFloat = (2622 / 460 * 25.4) / 150
    // Staged system chrome; the PWA capture excludes these strips.
    static let statusHeight: CGFloat = 62
    static let homeHeight: CGFloat = 34

    let screen: String
    var previous: String? = nil
    var mix: Double = 1
    /// Outer device height, including the bezel.
    var height: CGFloat = 760

    static func screenScale(height: CGFloat) -> CGFloat {
        height * screenToBodyHeight / screenSize.height
    }

    var body: some View {
        let unit = Self.screenScale(height: height)
        let width = height * Self.bodyAspect
        let displayWidth = Self.screenSize.width * unit
        let displayHeight = Self.screenSize.height * unit
        ZStack {
            RoundedRectangle(cornerRadius: 66 * unit, style: .continuous)
                .fill(Color(white: 0.06))
                .overlay(RoundedRectangle(cornerRadius: 66 * unit, style: .continuous)
                    .strokeBorder(Color(white: 0.32), lineWidth: 2 * unit))
            ZStack {
                if let previous { phoneImage(previous) }
                phoneImage(screen).opacity(previous == nil ? 1 : mix)
            }
            .frame(width: displayWidth, height: displayHeight)
            .clipShape(RoundedRectangle(cornerRadius: 54 * unit, style: .continuous))
            Capsule().fill(Color.black).frame(width: 112 * unit, height: 32 * unit)
                .offset(y: -displayHeight / 2 + 27 * unit)
        }
        // A fixed outer frame prevents the enclosing scene from stretching the shell.
        .frame(width: width, height: height)
        .fixedSize()
        .shadow(color: .black.opacity(0.55), radius: 40, x: 0, y: 24)
    }

    private func phoneImage(_ name: String) -> some View {
        let unit = Self.screenScale(height: height)
        let dark = !name.hasSuffix("-light")
        let foreground = dark ? Color.white : Color.black
        let background = dark ? Color(red: 0.11, green: 0.11, blue: 0.12) : Color.white
        return VStack(spacing: 0) {
            HStack {
                Text("2:14").font(.system(size: 15 * unit, weight: .semibold))
                Spacer()
                HStack(spacing: 5 * unit) {
                    Text(Image(systemName: "cellularbars")); Text(Image(systemName: "wifi")); Text(Image(systemName: "battery.75percent"))
                }.font(.system(size: 13 * unit, weight: .semibold))
            }
            .foregroundStyle(foreground)
            .padding(.horizontal, 30 * unit)
            .frame(height: Self.statusHeight * unit)
            .background(background)
            Image(nsImage: StageLayers.load(name)).resizable().interpolation(.high)
                .frame(width: Self.screenSize.width * unit,
                       height: (Self.screenSize.height - Self.statusHeight - Self.homeHeight) * unit)
            Capsule().fill(foreground)
                .frame(width: 134 * unit, height: 5 * unit)
                .frame(width: Self.screenSize.width * unit, height: Self.homeHeight * unit)
                .background(background)
        }
    }
}
