import SwiftUI

/// Uses the original drawing when a slot has no override, including the Pickle's even-odd fill.
struct PickyThemeGlyph: View {
    let slot: PickyImageSlot
    var tint: Color?
    var silhouette = false

    var body: some View {
        if let tint {
            glyph.foregroundStyle(tint)
        } else {
            glyph
        }
    }

    @ViewBuilder private var glyph: some View {
        if let themed = PickyThemeStore.shared.image(slot) {
            Image(nsImage: themed.image)
                .resizable()
                .renderingMode(silhouette || slot == .menuBar || themed.rendering == .template ? .template : .original)
                .scaledToFit()
        } else if slot == .pickle {
            PickleLogoGlyph().fill(.foreground, style: FillStyle(eoFill: true))
        } else if let asset = slot.assetName {
            if slot == .hub || slot == .hubSymbol {
                Image(asset).resizable().scaledToFit()
            } else {
                Image(asset).resizable().renderingMode(.template).scaledToFit()
            }
        }
    }
}
