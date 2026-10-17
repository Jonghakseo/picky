// Shared pieces for guide clips: the frame model, keycap overlay, frame view,
// and the clip list each guide declares.
import AppKit
import SwiftUI
@testable import Picky

/// One guide step's motion. A GIF plays `0..<duration` at 15 fps; a clip
/// with `stillTime` becomes a PNG of that instant.
struct GuideClip {
    let duration: Double
    var stillTime: Double? = nil
    let frame: @MainActor (Double) -> GuideFrame

    static func still(_ frame: @escaping @MainActor () -> GuideFrame) -> GuideClip {
        GuideClip(duration: 0, stillTime: 0) { _ in frame() }
    }
}

/// Everything in one 960x600 guide frame.
@MainActor
struct GuideFrame {
    var desktop = DesktopState()
    var camera = Camera()
    var keys: GuideKeycaps.Spec? = nil
    /// Drawn instead of the desktop (for example a Hub window or a phone).
    var replacement: AnyView? = nil
    /// Layers in frame points, drawn over the desktop and under keycaps.
    var overlays: [StageOverlay] = []
}

/// The media half of a guide. Title, summary, level, date, and captions live
/// in `docs/guides/{ko,en}/<id>.md`; `catalog.py` compiles them into
/// `hub-guides.json`, which the renderer reads and checks against these steps.
struct GuideDefinition {
    struct Step {
        /// `nil` marks an approved still that tools/product-content owns.
        let clip: GuideClip?

        init(clip: GuideClip) { self.clip = clip }
        private init(native: Void) { clip = nil }

        /// A static scene rendered by `tools/product-content` (see its
        /// `guide-scenes.json`) and installed as `native-guide-<id>-<step>-<lang>.png`.
        /// This renderer validates the name and never writes or deletes the file.
        static var native: Step { Step(native: ()) }
    }

    let id: String
    let steps: [Step]

    func mediaName(step index: Int, english: Bool) -> String {
        let language = english ? "en" : "ko"
        guard let clip = steps[index].clip else { return "native-guide-\(id)-\(index + 1)-\(language).png" }
        return "guide-\(id)-\(index + 1)-\(language).\(clip.stillTime == nil ? "gif" : "png")"
    }
}

// MARK: - Timeline helpers

/// The prefix layer for `text` at progress `x` (0...1).
func prefixLayer(_ base: String, _ text: String, words: Bool, _ x: Double) -> String {
    let total = GuideCopy.count(text, words: words)
    return "\(base)-\(max(1, min(total, Int(ceil(x * Double(total))))))"
}

func pushToTalkKeys(_ t: Double, show: Double, press: Double, release: Double, hide: Double) -> GuideKeycaps.Spec? {
    guard t >= show && t < hide else { return nil }
    return .init(keys: [("⌃", "control"), ("⌥", "option")], pressed: t >= press && t < release,
                 status: t >= press && t < release ? tr("듣는 중", "Listening") : nil,
                 opacity: window(t, show, hide, fade: 0.25))
}


/// Keycaps for any shortcut, shown `show..<hide`, pressed `press..<release`.
func shortcutKeys(_ keys: [(String, String)], _ t: Double, show: Double, press: Double, release: Double, hide: Double,
                  status: String? = nil) -> GuideKeycaps.Spec? {
    guard t >= show && t < hide else { return nil }
    return .init(keys: keys, pressed: t >= press && t < release, status: status, opacity: window(t, show, hide, fade: 0.2))
}

/// Pointer path between two points with a slight hand-moved arc.
func pointerPath(_ t: Double, from: CGPoint, to: CGPoint, start: Double, duration: Double) -> CGPoint {
    let x = easeInOut(prog(t, start, duration))
    return CGPoint(x: lerp(from.x, to.x, x), y: lerp(from.y, to.y, x) - sin(x * .pi) * 30)
}

// MARK: - Frame chrome

/// Shortcut keys drawn over the frame (guide chrome, not a Picky surface).
struct GuideKeycaps: View {
    struct Spec {
        let keys: [(String, String)]
        let pressed: Bool
        let status: String?
        let opacity: Double
    }

    let spec: Spec

    var body: some View {
        HStack(spacing: 10) {
            ForEach(Array(spec.keys.enumerated()), id: \.offset) { index, key in
                if index > 0 {
                    Text("+").font(.system(size: 18, weight: .semibold)).foregroundStyle(StagePalette.ink.opacity(0.7))
                }
                cap(key.0, key.1)
            }
            if let status = spec.status {
                HStack(spacing: 6) {
                    if spec.keys.count > 1 && spec.pressed {
                        Circle().fill(Color(red: 1, green: 0.36, blue: 0.33)).frame(width: 8, height: 8)
                    }
                    Text(status).font(.system(size: 15, weight: .semibold)).foregroundStyle(StagePalette.ink)
                }
                .padding(.leading, 6)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(StagePalette.navy.opacity(0.85))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.white.opacity(0.1), lineWidth: 1)))
        .shadow(color: .black.opacity(0.35), radius: 14, x: 0, y: 6)
        .fixedSize()
        .opacity(spec.opacity)
    }

    private func cap(_ symbol: String, _ label: String) -> some View {
        VStack(alignment: .trailing, spacing: 3) {
            Text(symbol).font(.system(size: 14, weight: .medium))
            Text(label).font(.system(size: 12, weight: .medium))
        }
        .foregroundStyle(spec.pressed ? Color.white : StagePalette.ink.opacity(0.85))
        .frame(width: 64, height: 38, alignment: .bottomLeading)
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous)
            .fill(spec.pressed ? StagePalette.brand.opacity(0.85) : Color.white.opacity(0.1)))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous)
            .stroke(Color.white.opacity(spec.pressed ? 0.5 : 0.22), lineWidth: 1))
        .scaleEffect(spec.pressed ? 0.95 : 1)
    }
}

/// One rendered frame: the camera's view of the desktop plus keycaps.
struct GuideFrameView: View {
    static let size = CGSize(width: 960, height: 600)
    let frame: GuideFrame

    var body: some View {
        ZStack(alignment: .top) {
            if let replacement = frame.replacement {
                replacement.frame(width: Self.size.width, height: Self.size.height)
            } else {
                DesktopViewport(state: frame.desktop, camera: frame.camera, size: Self.size)
            }
            ZStack(alignment: .topLeading) {
                ForEach(Array(frame.overlays.enumerated()), id: \.offset) { _, overlay in StageOverlayView(overlay: overlay) }
            }
            .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
            if let keys = frame.keys {
                GuideKeycaps(spec: keys).padding(.top, 40)
            }
        }
        .frame(width: Self.size.width, height: Self.size.height)
        .clipped()
        .environment(\.colorScheme, .dark)
    }
}
