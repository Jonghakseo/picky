// Phone bezel for PWA captures. Copied from the README promo renderer.
import AppKit
import SwiftUI

struct PhoneFrame: View {
    let screen: String
    var previous: String? = nil
    var mix: Double = 1
    var height: CGFloat = 760
    var body: some View {
        let width = height * 390 / 844
        let bezel: CGFloat = height * 0.016
        ZStack {
            RoundedRectangle(cornerRadius: width * 0.16, style: .continuous).fill(Color(white: 0.06))
                .frame(width: width + bezel * 2, height: height + bezel * 2)
                .overlay(RoundedRectangle(cornerRadius: width * 0.16, style: .continuous).stroke(Color(white: 0.32), lineWidth: 2))
            ZStack {
                if let previous { phoneImage(previous) }
                phoneImage(screen).opacity(previous == nil ? 1 : mix)
            }
            .frame(width: width, height: height)
            .clipShape(RoundedRectangle(cornerRadius: width * 0.135, style: .continuous))
            Capsule().fill(Color.black).frame(width: width * 0.3, height: height * 0.04)
                .offset(y: -height / 2 + height * 0.032)
        }
        .shadow(color: .black.opacity(0.55), radius: 40, x: 0, y: 24)
    }
    /// iOS status bar strip above the PWA viewport (Chrome captures only the web content).
    private func phoneImage(_ name: String) -> some View {
        let unit = height / 844
        let dark = !name.hasSuffix("-light")
        return VStack(spacing: 0) {
            HStack {
                Text("2:14").font(.system(size: 15 * unit, weight: .semibold))
                Spacer()
                HStack(spacing: 5 * unit) {
                    Text(Image(systemName: "cellularbars")); Text(Image(systemName: "wifi")); Text(Image(systemName: "battery.75percent"))
                }.font(.system(size: 13 * unit, weight: .semibold))
            }
            .foregroundStyle(dark ? Color.white : Color.black)
            .padding(.horizontal, 30 * unit)
            .frame(height: 50 * unit)
            .background(dark ? Color(red: 0.11, green: 0.11, blue: 0.12) : Color.white)
            Image(nsImage: StageLayers.load(name)).resizable().interpolation(.high)
                .scaledToFill()
                .frame(width: height * 390 / 844, height: height - 50 * unit, alignment: .top)
                .clipped()
        }
    }
}
