// Copied from the README promo renderer (`build/promo`, not tracked) so Hub
// guides can be re-rendered from the repository. Every Picky surface is a
// production component; only data and the desktop around it are staged.
import AppKit
import SwiftUI
@testable import Picky

// MARK: - Math

func clamp01(_ x: Double) -> Double { min(1, max(0, x)) }
func prog(_ t: Double, _ start: Double, _ duration: Double) -> Double { clamp01((t - start) / duration) }
func easeInOut(_ x: Double) -> Double { x < 0.5 ? 4 * x * x * x : 1 - pow(-2 * x + 2, 3) / 2 }
func easeOut(_ x: Double) -> Double { 1 - pow(1 - x, 3) }
func backOut(_ x: Double) -> Double { let c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * pow(x - 1, 3) + c1 * pow(x - 1, 2) }
func lerp(_ a: Double, _ b: Double, _ x: Double) -> Double { a + (b - a) * x }
func lerp(_ a: CGPoint, _ b: CGPoint, _ x: Double) -> CGPoint { CGPoint(x: lerp(a.x, b.x, x), y: lerp(a.y, b.y, x)) }
/// Opacity that fades in at `start` and out at `end`.
func window(_ t: Double, _ start: Double, _ end: Double, fade: Double = 0.3) -> Double {
    min(prog(t, start, fade), 1 - prog(t, end - fade, fade))
}

// MARK: - Palette (promo chrome only; Picky surfaces come from production layers)

enum StagePalette {
    static let brand = Color(red: 0.40, green: 0.60, blue: 1.0)          // #6699FF logo blue
    static let navy = Color(red: 0.035, green: 0.05, blue: 0.11)
    static let navy2 = Color(red: 0.08, green: 0.10, blue: 0.24)
    static let ink = Color(red: 0.93, green: 0.95, blue: 1.0)
}

// MARK: - Layer image

struct LayerImage: View {
    let name: String
    var body: some View {
        let image = StageLayers.load(name)
        Image(nsImage: image).resizable().interpolation(.high)
            .frame(width: image.size.width, height: image.size.height)
    }
}

extension View {
    /// Places a view's top-leading corner at `point` inside a top-leading ZStack.
    func at(_ point: CGPoint) -> some View { offset(x: point.x, y: point.y) }
}

// MARK: - Desktop

/// Everything shown on the simulated 1600×900 screen at one instant.
@MainActor
struct DesktopState {
    static let size = CGSize(width: 1600, height: 900)
    static let browserOrigin = CGPoint(x: 56, y: 70)
    static let browserToolbar: CGFloat = 52
    static var landingOrigin: CGPoint { CGPoint(x: browserOrigin.x, y: browserOrigin.y + browserToolbar) }
    static let hudTop: CGFloat = 46
    static let dockPad: CGFloat = 24
    static let dockVisibleWidth: CGFloat = 216
    static var dockOrigin: CGPoint { CGPoint(x: size.width - 14 - dockVisibleWidth - dockPad, y: hudTop - dockPad) }
    static var cardOrigin: CGPoint {
        CGPoint(x: size.width - 14 - dockVisibleWidth - PickyHUDDockLayout.panelGap - StageLayerSet.cardWidth, y: hudTop)
    }

    var cursor = CGPoint(x: 1200, y: 720)
    var showPointer = true
    var mascot: StageCursorState? = .idle
    var mascotTime: Double = 0
    var mascotOpacity: Double = 1
    var captureBorder: Double = 0
    var voice: String? = nil
    var voiceOpacity: Double = 1
    var chips: String? = nil
    var chipsOpacity: Double = 1
    /// Where the activity chips sit around the mascot, in order of preference.
    var chipsSide: [PickyCursorBubblePlacement.Side] = [.topRight, .topLeft, .bottomRight, .bottomLeft]
    var reply: String? = nil
    var replyOpacity: Double = 1
    var annotations: String? = nil
    var annotationsPrevious: String? = nil
    var annotationsMix: Double = 1
    var annotationsOpacity: Double = 1
    var dock: String = "dock-pre-collapsed"
    var dockPrevious: String? = nil
    var dockMix: Double = 1
    var card: String? = nil
    var cardPrevious: String? = nil
    var cardMix: Double = 1
    var cardIn: Double = 1
    var quickInput: Double = 0
    /// Extra production layers placed on the desktop, in desktop points.
    /// `windows` sit under the browser, `belowHUD`/`aboveHUD` around the Dock
    /// and card, `top` over everything including the pointer.
    var windows: [StageOverlay] = []
    var showBrowser = true
    var belowHUD: [StageOverlay] = []
    var aboveHUD: [StageOverlay] = []
    var top: [StageOverlay] = []
    var quickInputLayer = "quick-input-0"
    /// The menu bar layer; guides whose front app is not Safari render their own `StageMenuBar`.
    var menubar = "menubar"
    var dim: Double = 0
    var clickRipple: (CGPoint, Double)? = nil

    var buddyPosition: CGPoint { CGPoint(x: cursor.x + 30, y: cursor.y + 20) }

    func bubbleOrigin(layer: String, side: [PickyCursorBubblePlacement.Side] = PickyCursorBubblePlacement.defaultSideOrder,
                      pad: CGFloat = 24, anchor: CGPoint? = nil) -> CGPoint {
        let image = StageLayers.load(layer)
        let bubble = CGSize(width: image.size.width - pad * 2, height: image.size.height - pad * 2)
        let placement = PickyCursorBubblePlacement.compute(cursorPosition: anchor ?? buddyPosition, bubbleSize: bubble,
                                                          screenSize: Self.size, horizontalGap: 12, verticalGap: 20,
                                                          sideOrder: side)
        return CGPoint(x: placement.topLeading.x - pad, y: placement.topLeading.y - pad)
    }
}

struct StageDesktopView: View {
    let state: DesktopState

    var body: some View {
        ZStack(alignment: .topLeading) {
            LayerImage(name: "wallpaper")
            ForEach(Array(state.windows.enumerated()), id: \.offset) { _, overlay in StageOverlayView(overlay: overlay) }
            if state.showBrowser { browser }
            if let annotations = state.annotations {
                ZStack(alignment: .topLeading) {
                    if let previous = state.annotationsPrevious { LayerImage(name: previous).opacity(1 - state.annotationsMix) }
                    LayerImage(name: annotations).opacity(state.annotationsMix)
                }
                .opacity(state.annotationsOpacity)
                .at(DesktopState.landingOrigin)
            }
            ForEach(Array(state.belowHUD.enumerated()), id: \.offset) { _, overlay in StageOverlayView(overlay: overlay) }
            hud
            ForEach(Array(state.aboveHUD.enumerated()), id: \.offset) { _, overlay in StageOverlayView(overlay: overlay) }
            Color.black.opacity(state.dim).frame(width: DesktopState.size.width, height: DesktopState.size.height)
            LayerImage(name: state.menubar)
            if state.captureBorder > 0 { LayerImage(name: "capture-border").opacity(state.captureBorder) }
            cursorChrome
            ForEach(Array(state.top.enumerated()), id: \.offset) { _, overlay in StageOverlayView(overlay: overlay) }
        }
        .frame(width: DesktopState.size.width, height: DesktopState.size.height, alignment: .topLeading)
        .clipped()
    }

    private var browser: some View {
        LayerImage(name: "browser")
            .at(CGPoint(x: DesktopState.browserOrigin.x - 40, y: DesktopState.browserOrigin.y - 40))
    }

    private var hud: some View {
        ZStack(alignment: .topLeading) {
            if let card = state.card {
                ZStack(alignment: .topLeading) {
                    if let previous = state.cardPrevious { LayerImage(name: previous).opacity(1 - state.cardMix) }
                    LayerImage(name: card).opacity(state.cardMix)
                }
                .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous))
                .shadow(color: .black.opacity(0.35), radius: 24, x: 0, y: 12)
                .opacity(easeOut(state.cardIn))
                .offset(x: (1 - easeOut(state.cardIn)) * 28)
                .at(DesktopState.cardOrigin)
            }
            ZStack(alignment: .topLeading) {
                if let previous = state.dockPrevious { LayerImage(name: previous).opacity(1 - state.dockMix) }
                LayerImage(name: state.dock).opacity(state.dockPrevious == nil ? 1 : state.dockMix)
            }
            .at(DesktopState.dockOrigin)
        }
    }

    @ViewBuilder private var cursorChrome: some View {
        let s = state
        if let chips = s.chips {
            LayerImage(name: chips).opacity(s.chipsOpacity)
                .at(s.bubbleOrigin(layer: chips, side: s.chipsSide, pad: 16))
        }
        if let voice = s.voice {
            LayerImage(name: voice).opacity(s.voiceOpacity).at(s.bubbleOrigin(layer: voice))
        }
        if let reply = s.reply {
            LayerImage(name: reply).opacity(s.replyOpacity).at(s.bubbleOrigin(layer: reply))
        }
        if s.quickInput > 0 {
            // QuickInput opens beside the pointer; it does not follow later movement.
            let p = easeOut(s.quickInput)
            LayerImage(name: s.quickInputLayer).opacity(p).scaleEffect(lerp(0.96, 1, p), anchor: .topLeading)
                .at(CGPoint(x: s.cursor.x + 18, y: s.cursor.y + 22))
        }
        if let ripple = s.clickRipple {
            Circle().stroke(Color.white.opacity(0.9 * (1 - ripple.1)), lineWidth: 2)
                .frame(width: 10 + 34 * ripple.1, height: 10 + 34 * ripple.1)
                .position(ripple.0)
        }
        if let mascot = s.mascot {
            mascotView(mascot).opacity(s.mascotOpacity)
        }
        if s.showPointer { StagePointer().at(s.cursor) }
    }

    private func mascotView(_ kind: StageCursorState) -> some View {
        let t = state.mascotTime
        let scale: Double = switch kind {
        case .idle: 1
        case .listening: 1 + (sin(t * 7) + 1) * 0.018 * 2.2
        case .processing: 1.02
        case .responding: 1 + (sin(t * 4.6) + 1) * 0.012 * 2
        }
        let rotation = kind == .processing ? sin(t * 8) * 3 : 0
        let name = switch kind {
        case .idle: "cursor-idle"
        case .listening: "cursor-listening"
        case .processing: "cursor-processing"
        case .responding: "cursor-responding"
        }
        let image = StageLayers.load(name)
        return LayerImage(name: name)
            .scaleEffect(scale)
            .rotationEffect(.degrees(rotation))
            .at(CGPoint(x: state.buddyPosition.x - image.size.width / 2, y: state.buddyPosition.y - image.size.height / 2))
    }
}

/// Standard macOS arrow pointer (fixture; Picky draws its mascot next to the system pointer).
struct StagePointer: View {
    var body: some View {
        let arrow = Path { p in
            p.move(to: CGPoint(x: 0, y: 0))
            p.addLine(to: CGPoint(x: 0, y: 17))
            p.addLine(to: CGPoint(x: 4.2, y: 13.2))
            p.addLine(to: CGPoint(x: 7, y: 19.6))
            p.addLine(to: CGPoint(x: 9.8, y: 18.4))
            p.addLine(to: CGPoint(x: 7.1, y: 12.2))
            p.addLine(to: CGPoint(x: 12.6, y: 12.2))
            p.closeSubpath()
        }
        ZStack(alignment: .topLeading) {
            arrow.fill(Color.black).shadow(color: .black.opacity(0.35), radius: 2, x: 0, y: 1.5)
            arrow.stroke(Color.white, style: StrokeStyle(lineWidth: 1.4, lineJoin: .round))
        }
        .frame(width: 16, height: 22, alignment: .topLeading)
        .scaleEffect(1.15, anchor: .topLeading)
    }
}

struct TrafficLights: View {
    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(Color(red: 1, green: 0.37, blue: 0.34))
            Circle().fill(Color(red: 1, green: 0.74, blue: 0.18))
            Circle().fill(Color(red: 0.16, green: 0.79, blue: 0.25))
        }
        .frame(width: 52, height: 12)
    }
}

// MARK: - Static desktop pieces (rendered once)

struct StageWallpaper: View {
    var body: some View {
        // Aqua-deep-2: keep Action Blue at the dark end of the staged wallpaper.
        ZStack {
            LinearGradient(colors: [Color(red: 86 / 255, green: 153 / 255, blue: 243 / 255),
                                    Color(red: 62 / 255, green: 126 / 255, blue: 238 / 255),
                                    Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255)],
                           startPoint: .topLeading, endPoint: .bottomTrailing)
            Ellipse().fill(Color(red: 86 / 255, green: 153 / 255, blue: 243 / 255).opacity(0.45))
                .frame(width: 900, height: 520).blur(radius: 130).offset(x: -420, y: -260)
            Ellipse().fill(Color(red: 29 / 255, green: 78 / 255, blue: 216 / 255).opacity(0.4))
                .frame(width: 820, height: 480).blur(radius: 130).offset(x: 480, y: 320)
            Ellipse().fill(Color(red: 62 / 255, green: 126 / 255, blue: 238 / 255).opacity(0.4))
                .frame(width: 700, height: 420).blur(radius: 110).offset(x: 300, y: -260)
        }
        .frame(width: DesktopState.size.width, height: DesktopState.size.height)
        .clipped()
    }
}

struct StageMenuBar: View {
    var clock: String = tr("10월 9일 (목) 오후 2:14", "Thu Oct 9  2:14 PM")
    /// The front app and its menus; Safari unless a guide puts another app in front.
    var app = "Safari"
    var menus = [tr("파일", "File"), tr("편집", "Edit"), tr("보기", "View"), tr("방문 기록", "History"), tr("책갈피", "Bookmarks"), tr("윈도우", "Window"), tr("도움말", "Help")]

    var body: some View {
        HStack(spacing: 18) {
            Text(Image(systemName: "apple.logo")).font(.system(size: 14, weight: .medium))
            Text(app).font(.system(size: 13, weight: .bold))
            ForEach(menus, id: \.self) {
                Text($0).font(.system(size: 13))
            }
            Spacer()
            LayerImage(name: "statusbar-icon")
            Text(Image(systemName: "wifi")).font(.system(size: 13, weight: .medium))
            Text(Image(systemName: "battery.75percent")).font(.system(size: 14))
            Text(Image(systemName: "magnifyingglass")).font(.system(size: 13, weight: .medium))
            Text(clock).font(.system(size: 13, weight: .medium))
        }
        .foregroundStyle(Color.white)
        .padding(.horizontal, 18)
        .frame(width: DesktopState.size.width, height: 26)
        .background(Color.black.opacity(0.22))
    }
}

struct StageBrowser: View {
    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color(red: 0.95, green: 0.95, blue: 0.96)
                HStack(spacing: 16) {
                    TrafficLights()
                    Text(Image(systemName: "sidebar.left")).font(.system(size: 15)).foregroundStyle(Color.black.opacity(0.5))
                    Text(Image(systemName: "chevron.left")).font(.system(size: 15, weight: .medium)).foregroundStyle(Color.black.opacity(0.5))
                    Text(Image(systemName: "chevron.right")).font(.system(size: 15, weight: .medium)).foregroundStyle(Color.black.opacity(0.25))
                    Spacer()
                }
                .padding(.horizontal, 18)
                HStack(spacing: 6) {
                    Text(Image(systemName: "lock.fill")).font(.system(size: 11))
                    Text(tr("acme.com/pricing", "acme.co.kr/pricing")).font(.system(size: 13))
                }
                .foregroundStyle(Color.black.opacity(0.7))
                .frame(width: 420, height: 30)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.black.opacity(0.06)))
            }
            .frame(height: DesktopState.browserToolbar)
            .overlay(alignment: .bottom) { Rectangle().fill(Color.black.opacity(0.1)).frame(height: 1) }
            LayerImage(name: "landing")
        }
        .frame(width: StageLandingPage.size.width)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.black.opacity(0.18), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.35), radius: 28, x: 0, y: 14)
        .padding(40)
        .environment(\.colorScheme, .light)
    }
}

// MARK: - Viewport (camera over the desktop)

@MainActor
struct Camera {
    var zoom: Double = 1
    var focus = CGPoint(x: DesktopState.size.width / 2, y: DesktopState.size.height / 2)
    static func mix(_ a: Camera, _ b: Camera, _ x: Double) -> Camera {
        Camera(zoom: lerp(a.zoom, b.zoom, x), focus: lerp(a.focus, b.focus, x))
    }
}

/// Shows the desktop at `camera` inside a `size` box, keeping the screen edge out of view.
struct DesktopViewport: View {
    let state: DesktopState
    let camera: Camera
    let size: CGSize

    var body: some View {
        let base = max(size.width / DesktopState.size.width, size.height / DesktopState.size.height)
        let s = base * camera.zoom
        let minX = size.width - DesktopState.size.width * s
        let minY = size.height - DesktopState.size.height * s
        let ox = min(0, max(minX, size.width / 2 - camera.focus.x * s))
        let oy = min(0, max(minY, size.height / 2 - camera.focus.y * s))
        return StageDesktopView(state: state)
            .scaleEffect(s, anchor: .topLeading)
            .offset(x: ox, y: oy)
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .clipped()
    }
}

/// A rendered layer placed at `origin` (its top-leading corner) on the desktop.
struct StageOverlay {
    var name: String
    var origin: CGPoint
    var opacity: Double = 1
    var scale: Double = 1
}

struct StageOverlayView: View {
    let overlay: StageOverlay
    var body: some View {
        LayerImage(name: overlay.name)
            .scaleEffect(overlay.scale, anchor: .topLeading)
            .opacity(overlay.opacity)
            .at(overlay.origin)
    }
}
