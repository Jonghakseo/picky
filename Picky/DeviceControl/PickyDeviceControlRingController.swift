//
//  PickyDeviceControlRingController.swift
//  Picky
//
//  The guide-mode target ring drawn around the element a device control step acts on, with the
//  success ripple. One borderless, click-through, capture-excluded window per ring.
//

import AppKit
import Combine
import SwiftUI

@MainActor
protocol PickyDeviceControlRingShowing: AnyObject {
    /// A small ring of light spreads out from the element: the step worked.
    func ripple()
    /// The ring fades out.
    func fadeOut()
    func close()
}

@MainActor
final class PickyDeviceControlRingModel: ObservableObject {
    @Published var rippleCount = 0
    @Published var isFading = false
}

struct PickyDeviceControlRingView: View {
    /// Room around the ring for the ripple to spread into.
    static let rippleMargin: CGFloat = 20
    private static let rippleReach: CGFloat = 16

    @ObservedObject var model: PickyDeviceControlRingModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var rippleProgress: CGFloat = 1

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: PickyGuideTargetGeometry.ringCornerRadius, style: .continuous)
        ZStack {
            shape
                .strokeBorder(DS.Colors.overlayCursorBlue.opacity(0.6 * (1 - rippleProgress)), lineWidth: PickyGuideTargetGeometry.ringLineWidth)
                .padding(Self.rippleMargin - Self.rippleReach * rippleProgress)
            PickyGuideTargetRing()
                .padding(Self.rippleMargin)
                .opacity(model.isFading ? 0 : 1)
                .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.slow), value: model.isFading)
        }
        .allowsHitTesting(false)
        .onChange(of: model.rippleCount) { _, _ in
            guard !reduceMotion else { return }
            rippleProgress = 0
            withAnimation(.easeOut(duration: DS.Animation.slow)) { rippleProgress = 1 }
        }
    }
}

private final class PickyDeviceControlRingWindow: PickySecureSurfacePanel, PickyScreenRecordingOverlayWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init(frame: CGRect, model: PickyDeviceControlRingModel) {
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        level = .pickyCursorOverlay
        ignoresMouseEvents = true
        hasShadow = false
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        sharingType = PickyOverlayScreenRecordingPolicy.currentSharingType
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        let hosting = NSHostingView(rootView: PickyDeviceControlRingView(model: model))
        hosting.frame = CGRect(origin: .zero, size: frame.size)
        contentView = hosting
    }
}

@MainActor
final class PickyDeviceControlRingController: PickyDeviceControlRingShowing {
    private let model = PickyDeviceControlRingModel()
    private let window: NSWindow

    /// `elementFrame` is the element in global AppKit coordinates.
    init(around elementFrame: CGRect) {
        let ring = PickyGuideTargetGeometry.ringRect(for: elementFrame)
            .insetBy(dx: -PickyDeviceControlRingView.rippleMargin, dy: -PickyDeviceControlRingView.rippleMargin)
        window = PickyDeviceControlRingWindow(frame: ring, model: model)
        window.orderFrontRegardless()
    }

    func ripple() { model.rippleCount += 1 }

    func fadeOut() { model.isFading = true }

    func close() { window.orderOut(nil) }
}
