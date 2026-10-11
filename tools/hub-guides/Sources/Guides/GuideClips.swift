// Short timelines over the staged desktop. Each clip renders one guide step:
// a GIF plays `0..<duration`; a still uses the frame at `stillTime`.
import AppKit
import SwiftUI
@testable import Picky

struct GuideClip {
    let duration: Double
    var stillTime: Double? = nil
    let frame: @MainActor (Double) -> GuideFrame
}

/// Everything in one guide frame: the desktop, where the camera looks, and
/// keycaps drawn over the frame.
struct GuideFrame {
    var desktop: DesktopState
    var camera: Camera
    var keys: GuideKeycaps.Spec? = nil
}

@MainActor
enum GuideClips {
    static let pTranslate = CGPoint(x: 560, y: 470)
    static let pDelegate = CGPoint(x: 1010, y: 330)
    static let pDockRow = CGPoint(x: 1515, y: 78)
    static let pAfterClick = CGPoint(x: 1040, y: 700)

    /// The prefix layer for `text` at progress `x` (0...1).
    static func prefixLayer(_ base: String, _ text: String, words: Bool, _ x: Double) -> String {
        let total = GuideCopy.count(text, words: words)
        return "\(base)-\(max(1, min(total, Int(ceil(x * Double(total))))))"
    }

    static func pushToTalkKeys(_ t: Double, show: Double, press: Double, release: Double, hide: Double) -> GuideKeycaps.Spec? {
        guard t >= show && t < hide else { return nil }
        return .init(keys: [("⌃", "control"), ("⌥", "option")], pressed: t >= press && t < release,
                     status: t >= press && t < release ? tr("듣는 중", "Listening") : nil,
                     opacity: window(t, show, hide, fade: 0.25))
    }

    // MARK: Ask by voice

    static let voiceSpeak = GuideClip(duration: 6.4) { t in
        var s = DesktopState()
        s.cursor = pTranslate
        s.mascotTime = t
        s.mascot = t < 0.7 ? .idle : (t < 3.4 ? .listening : .processing)
        s.captureBorder = window(t, 0.7, 4.0, fade: 0.25)
        if t >= 0.9 {
            s.voice = prefixLayer("voice-translate", GuideCopy.voiceTranslate, words: false, prog(t, 0.9, 1.6))
            s.voiceOpacity = 1 - prog(t, 5.6, 0.3)
        }
        if t >= 3.7 { s.chips = "chips-thinking"; s.chipsOpacity = prog(t, 3.7, 0.2) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 600, y: 400)),
                          keys: pushToTalkKeys(t, show: 0.2, press: 0.7, release: 3.4, hide: 4.0))
    }

    static let voiceAnswer = GuideClip(duration: 6.0) { t in
        var s = DesktopState()
        s.cursor = pTranslate
        s.mascotTime = t
        s.mascot = .responding
        s.reply = prefixLayer("reply-translate", GuideCopy.replyTranslate, words: true, prog(t, 0.2, 1.4))
        let step = 0.38
        let count = min(StageLandingPage.blocks.count, Int(max(0, t - 0.3) / step) + 1)
        s.annotations = "annot-\(count)"
        s.annotationsPrevious = count > 1 ? "annot-\(count - 1)" : nil
        s.annotationsMix = easeOut(prog(t, 0.3 + Double(count - 1) * step, 0.22))
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.14, focus: CGPoint(x: 600, y: 380)))
    }

    // MARK: Ask by typing

    static let quickInput = GuideClip(duration: 7.6) { t in
        var s = DesktopState()
        s.cursor = CGPoint(x: 560, y: 430)
        s.mascotTime = t
        s.mascot = t < 4.2 ? .idle : (t < 5.2 ? .processing : .responding)
        if t >= 0.95 && t < 4.5 {
            s.quickInput = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.2, 0.25))
            let typed = prog(t, 1.4, 1.8)
            s.quickInputLayer = typed <= 0 ? "quick-input-0"
                : prefixLayer("quick-input", GuideCopy.quickInputDraft, words: false, typed)
            s.captureBorder = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.6, 0.3))
        }
        if t >= 4.3 && t < 5.4 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 4.3, 5.4, fade: 0.2) }
        if t >= 5.2 {
            s.reply = prefixLayer("reply-quick", GuideCopy.replyQuick, words: true, prog(t, 5.2, 1.2))
        }
        var keys: GuideKeycaps.Spec?
        if t >= 0.1 && t < 1.4 {
            let tapped = (t >= 0.45 && t < 0.6) || (t >= 0.75 && t < 0.9)
            keys = .init(keys: [("⌃", "control")], pressed: tapped, status: tr("두 번", "twice"),
                         opacity: window(t, 0.1, 1.4, fade: 0.2))
        } else if t >= 3.6 && t < 4.6 {
            keys = .init(keys: [("↩", "return")], pressed: t >= 3.95 && t < 4.15, status: nil,
                         opacity: window(t, 3.6, 4.6, fade: 0.2))
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 620, y: 430)), keys: keys)
    }

    // MARK: Hand work to a Pickle

    static let pickleAsk = GuideClip(duration: 7.4) { t in
        var s = DesktopState()
        s.cursor = pDelegate
        s.mascotTime = t
        s.mascot = t < 0.6 ? .idle : (t < 3.0 ? .listening : (t < 3.8 ? .processing : .responding))
        s.captureBorder = window(t, 0.6, 3.5, fade: 0.25)
        if t >= 0.8 && t < 3.9 {
            s.voice = prefixLayer("voice-delegate", GuideCopy.voiceDelegate, words: false, prog(t, 0.8, 1.6))
            s.voiceOpacity = 1 - prog(t, 3.7, 0.2)
        }
        if t >= 3.1 && t < 3.9 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 3.1, 3.9, fade: 0.15) }
        if t >= 3.8 {
            s.reply = prefixLayer("reply-delegate", GuideCopy.replyDelegate, words: true, prog(t, 3.8, 0.7))
        }
        s.dock = t < 4.6 ? "dock-pre-collapsed" : "dock-new-collapsed"
        if t >= 4.6 { s.dockPrevious = "dock-pre-collapsed"; s.dockMix = easeOut(prog(t, 4.6, 0.35)) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 1120, y: 330)),
                          keys: pushToTalkKeys(t, show: 0.1, press: 0.6, release: 3.0, hide: 3.5))
    }

    static let pickleOpen = GuideClip(duration: 7.0) { t in
        var s = DesktopState()
        s.mascot = nil
        let reach = easeInOut(prog(t, 0.2, 0.9))
        let leave = easeInOut(prog(t, 1.7, 0.7))
        let arc = sin(reach * .pi) * 40
        s.cursor = leave > 0 ? lerp(pDockRow, pAfterClick, leave)
            : CGPoint(x: lerp(pDelegate.x, pDockRow.x, reach), y: lerp(pDelegate.y, pDockRow.y, reach) - arc)
        // The dock widens under the pointer, then the clicked Pickle opens.
        if t < 1.0 {
            s.dock = "dock-new-collapsed"
        } else if t < 1.3 {
            s.dock = "dock-new"; s.dockPrevious = "dock-new-collapsed"; s.dockMix = easeOut(prog(t, 1.0, 0.2))
        } else {
            s.dock = "dock-open"; s.dockPrevious = "dock-new"; s.dockMix = easeOut(prog(t, 1.3, 0.2))
        }
        if t >= 1.2 && t < 1.65 { s.clickRipple = (pDockRow, prog(t, 1.2, 0.45)) }
        if t >= 1.3 {
            let count = min(StageFixtures.loginMessages.count, Int((t - 1.4) / 0.7) + 1)
            s.card = "card-\(max(1, count))"
            s.cardPrevious = count > 1 ? "card-\(count - 1)" : nil
            s.cardMix = easeOut(prog(t, 1.4 + Double(max(0, count - 1)) * 0.7, 0.15))
            s.cardIn = prog(t, 1.3, 0.45)
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1240, y: 390)))
    }

    static let pickleDone = GuideClip(duration: 0, stillTime: 0) { _ in
        var s = DesktopState()
        s.mascot = nil
        s.cursor = pAfterClick
        s.dock = "dock-done"
        s.card = "card-done"
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1240, y: 390)))
    }
}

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
            DesktopViewport(state: frame.desktop, camera: frame.camera, size: Self.size)
            if let keys = frame.keys {
                GuideKeycaps(spec: keys).padding(.top, 40)
            }
        }
        .frame(width: Self.size.width, height: Self.size.height)
        .clipped()
        .environment(\.colorScheme, .dark)
    }
}
