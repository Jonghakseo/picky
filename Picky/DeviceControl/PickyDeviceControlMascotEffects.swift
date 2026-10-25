//
//  PickyDeviceControlMascotEffects.swift
//  Picky
//
//  The mascot's two device control gestures, played on top of whatever else the mascot is doing:
//  a short press when it lands on an element, and a head shake when the step did not work.
//  They keep their own scale and offset, so they never disturb the cursor tracking or the
//  flight. Reduce Motion plays neither.
//

import SwiftUI

/// Timing and size of the gestures (motion.fast for the press, motion.slow family for the shake).
enum PickyDeviceControlMascotMotion {
    static let pressedScale: CGFloat = 0.86
    static let pressDown: Duration = .milliseconds(120)
    /// Left and right swings of three cycles, then back to rest: about 0.36 s in all.
    static let shakeOffsets: [CGFloat] = [5, -5, 5, -5, 5, -5, 0]
    static let shakeStep: Duration = .milliseconds(52)
}

private struct PickyDeviceControlMascotEffects: ViewModifier {
    @ObservedObject var bridge: PickyDeviceControlMascotBridge
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scale: CGFloat = 1
    @State private var offsetX: CGFloat = 0
    @State private var playing: Task<Void, Never>?

    func body(content: Content) -> some View {
        content
            .scaleEffect(scale)
            .offset(x: offsetX)
            .onChange(of: bridge.effectRequest) { _, request in
                guard let request, !reduceMotion else { return }
                playing?.cancel()
                playing = Task { @MainActor in await play(request.effect) }
            }
            .onDisappear { playing?.cancel() }
    }

    private func play(_ effect: PickyDeviceControlMascotBridge.Effect) async {
        switch effect {
        case .press:
            withAnimation(.easeOut(duration: DS.Animation.fast)) { scale = PickyDeviceControlMascotMotion.pressedScale }
            try? await Task.sleep(for: PickyDeviceControlMascotMotion.pressDown)
            guard !Task.isCancelled else { scale = 1; return }
            withAnimation(.spring(response: 0.25, dampingFraction: 0.6)) { scale = 1 }
        case .shake:
            for offset in PickyDeviceControlMascotMotion.shakeOffsets {
                withAnimation(.easeInOut(duration: 0.05)) { offsetX = offset }
                try? await Task.sleep(for: PickyDeviceControlMascotMotion.shakeStep)
                guard !Task.isCancelled else { break }
            }
            offsetX = 0
        }
    }
}

extension View {
    func pickyDeviceControlMascotEffects(_ bridge: PickyDeviceControlMascotBridge) -> some View {
        modifier(PickyDeviceControlMascotEffects(bridge: bridge))
    }
}
