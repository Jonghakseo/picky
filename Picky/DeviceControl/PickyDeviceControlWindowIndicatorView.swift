//
//  PickyDeviceControlWindowIndicatorView.swift
//  Picky
//
//  The mark on the window an agent operates (docs/device-control-design.md 8.11): a border in the mascot's blue and a
//  tag on the top edge that names the operator.
//

import Combine
import SwiftUI

@MainActor
final class PickyDeviceControlWindowIndicatorModel: ObservableObject {
    @Published var layout: PickyDeviceControlWindowIndicatorLayout.Result?
    @Published var operatorInfo: PickyDeviceControlOperator
    @Published var isVisible = false
    /// The run ended and its caller is expected to send the next step (design 8.12).
    @Published var isWaiting = false

    init(operatorInfo: PickyDeviceControlOperator) {
        self.operatorInfo = operatorInfo
    }
}

struct PickyDeviceControlWindowIndicatorView: View {
    static let borderWidth: CGFloat = 3
    static let waitingBorderWidth: CGFloat = 2

    @ObservedObject var model: PickyDeviceControlWindowIndicatorModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .topLeading) {
            if let layout = model.layout, !layout.isHidden {
                let border = layout.borderRect
                let shape = RoundedRectangle(cornerRadius: layout.borderRadius, style: .continuous)
                Group {
                    if model.isWaiting {
                        // Waiting for the caller's next run: thinner, dashed, no glow; the window is still held.
                        shape.stroke(DS.Colors.overlayCursorBlue.opacity(0.55), style: StrokeStyle(lineWidth: Self.waitingBorderWidth, dash: [7, 5]))
                            .allowsHitTesting(false)
                    } else {
                        shape.stroke(DS.Colors.overlayCursorBlue, lineWidth: Self.borderWidth)
                            .shadow(color: DS.Colors.overlayCursorBlue.opacity(0.5), radius: 6)
                    }
                }
                .frame(width: border.width, height: border.height)
                .position(x: border.midX, y: border.midY)
                if let tag = layout.tag {
                    PickyDeviceControlOperatorTag(operatorInfo: model.operatorInfo, edge: tag.edge, isWaiting: model.isWaiting)
                        .frame(maxWidth: tag.maxWidth)
                        .frame(width: tag.maxWidth, height: 60, alignment: tag.edge == .above ? .bottom : .top)
                        .position(x: tag.centerX, y: tag.edge == .above ? tag.edgeY - 30 : tag.edgeY + 30)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .opacity(model.isVisible ? 1 : 0)
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.fast), value: model.isVisible)
        .allowsHitTesting(false)
        // The cursor activity chip already says what is being operated; the mark repeats it for the eye only.
        .accessibilityHidden(true)
    }
}

/// "<icon> <name> Operating" on the window's top edge, or "<icon> <name> Preparing next step" in an outline while the
/// caller is about to send its next run. The name is never followed by a particle, so any saved agent name or Pickle
/// title reads correctly in Korean.
struct PickyDeviceControlOperatorTag: View {
    let operatorInfo: PickyDeviceControlOperator
    let edge: PickyDeviceControlWindowIndicatorLayout.TagEdge
    var isWaiting = false

    var body: some View {
        let radii = edge == .above
            ? RectangleCornerRadii(topLeading: 8, bottomLeading: 0, bottomTrailing: 0, topTrailing: 8)
            : RectangleCornerRadii(topLeading: 0, bottomLeading: 8, bottomTrailing: 8, topTrailing: 0)
        let shape = UnevenRoundedRectangle(cornerRadii: radii, style: .continuous)
        HStack(spacing: 6) {
            icon
            Text(operatorInfo.name)
                .pickyFont(size: 12, weight: .semibold)
                .lineLimit(1)
                .truncationMode(.tail)
            if operatorInfo.isSubagent {
                // Fixed, so a long Pickle title truncates before the word that says it is not the Pickle itself.
                Text(L10n.t("deviceControl.windowIndicator.subagent"))
                    .pickyFont(size: 12, weight: .semibold)
                    .fixedSize()
            }
            Text(L10n.t(isWaiting ? "deviceControl.windowIndicator.waiting" : "deviceControl.windowIndicator.operating"))
                .pickyFont(size: 12)
                .opacity(0.85)
                .fixedSize()
        }
        .foregroundStyle(isWaiting ? DS.Colors.overlayCursorBlue : Color.white)
        .padding(.horizontal, 10)
        .frame(minHeight: PickyDeviceControlWindowIndicatorLayout.tagHeight)
        .background {
            if isWaiting {
                shape.fill(Color(nsColor: .windowBackgroundColor).opacity(0.94))
                    .overlay(shape.stroke(DS.Colors.overlayCursorBlue.opacity(0.55), lineWidth: 1))
            } else {
                shape.fill(DS.Colors.overlayCursorBlue)
            }
        }
    }

    @ViewBuilder private var icon: some View {
        switch operatorInfo.kind {
        case .mainAgent:
            Image("PickyCursorNormal").resizable().renderingMode(.template).scaledToFit().frame(width: 13, height: 13)
        case .pickle:
            PickleLogoGlyph().fill(isWaiting ? DS.Colors.overlayCursorBlue : Color.white, style: FillStyle(eoFill: true)).frame(width: 13, height: 13)
        case .external:
            Image(systemName: "terminal").pickyFont(size: 11, weight: .semibold)
        }
    }
}
