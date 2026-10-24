//
//  PickyReplaceTextOverlayView.swift
//  Picky
//
//  Draws replaceText translations over the original text: a flat box in the
//  sampled background color with the translation in the sampled text color
//  and size. Unlike `text` callouts it carries no Picky chrome, so the screen
//  reads as if it were already in the user's language.
//

import SwiftUI

struct PickyReplaceTextItem: Equatable, Identifiable {
    let id: String
    /// Source box in screen-local points, top-left origin.
    let rect: CGRect
    let text: String
    let style: PickyReplaceTextStyle

    var layout: PickyReplaceTextLayout {
        PickyReplaceTextFitPolicy.layout(text: text, rect: rect, style: style)
    }
}

struct PickyReplaceTextOverlayView: View {
    let items: [PickyReplaceTextItem]
    let screenSize: CGSize

    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(items) { item in
                replacement(item, layout: item.layout)
            }
        }
        .frame(width: screenSize.width, height: screenSize.height, alignment: .topLeading)
    }

    private func replacement(_ item: PickyReplaceTextItem, layout: PickyReplaceTextLayout) -> some View {
        let alignment: Alignment = item.style.isCentered ? .center : .leading
        let padding = PickyReplaceTextFitPolicy.horizontalPadding
        return Text(item.text)
            .font(Font(PickyReplaceTextFitPolicy.font(size: layout.fontSize, style: item.style)))
            .foregroundStyle(color(item.style.foreground))
            .lineSpacing(layout.lineSpacing)
            .lineLimit(layout.isSingleLine ? 1 : nil)
            .multilineTextAlignment(item.style.isCentered ? .center : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: max(1, layout.frame.width - padding * 2), alignment: alignment)
            .frame(width: layout.frame.width, height: layout.frame.height, alignment: alignment)
            .background(color(item.style.background).padding(-1)) // design-token-exception: bleeds 1pt to cover the other app's anti-aliased glyph edges
            .offset(x: layout.frame.minX, y: layout.frame.minY)
    }

    private func color(_ sample: PickyScreenshotSampleColor) -> Color {
        Color(.sRGB, red: sample.red, green: sample.green, blue: sample.blue)
    }
}
