//
//  PickyDeviceControlWindowIndicatorPolicy.swift
//  Picky
//
//  Pure rules for the mark on the window an agent is operating (docs/device-control-design.md 8.11): a border around
//  the window and a tag on its top edge naming who operates it. Measured on real windows in the 2026-10-31 PoC:
//  the border goes outside the window but moves inside on an edge that meets the display's edge or the menu bar
//  (maximized and tiled windows), the tag stands on the top edge or hangs inside when there is no room above, a window
//  that is mostly covered shows nothing, and a moving window hides its mark until it settles.
//

import CoreGraphics
import Foundation

/// Who operates the window, as its tag names them.
struct PickyDeviceControlOperator: Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        /// The always-on main agent, under the name the user saved.
        case mainAgent
        case pickle
        /// A caller Picky cannot name: an agent in a terminal, a script, or a subagent of an unknown session.
        case external
    }

    var kind: Kind
    var name: String
    /// An agent the named session started (a Pickle's subagent), not the session itself.
    var isSubagent = false

    /// `pickleTitle` answers a Pickle's title for a session id the app knows (empty while untitled), or nil for an
    /// unknown id. An external caller is named after the session it runs under only when that session is known, so an
    /// unverified hint can never put a made-up name on the window; anything else keeps the neutral external name.
    static func from(
        _ caller: PickyDeviceControlCaller,
        mainAgentName: String,
        pickleTitle: (String) -> String? = { _ in nil }
    ) -> PickyDeviceControlOperator {
        guard let session = caller.sessionId?.trimmingCharacters(in: .whitespacesAndNewlines), !session.isEmpty else {
            return external(parent: caller.parentSessionId, mainAgentName: mainAgentName, pickleTitle: pickleTitle)
        }
        if session == PickyCliCallerContext.mainAgentSessionID {
            return PickyDeviceControlOperator(kind: .mainAgent, name: mainAgentName)
        }
        let label = caller.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return PickyDeviceControlOperator(kind: .pickle, name: label.isEmpty ? L10n.t("deviceControl.windowIndicator.pickle") : label)
    }

    private static func external(parent: String?, mainAgentName: String, pickleTitle: (String) -> String?) -> PickyDeviceControlOperator {
        let parent = parent?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if parent == PickyCliCallerContext.mainAgentSessionID {
            return PickyDeviceControlOperator(kind: .mainAgent, name: mainAgentName, isSubagent: true)
        }
        if !parent.isEmpty, let title = pickleTitle(parent)?.trimmingCharacters(in: .whitespacesAndNewlines) {
            return PickyDeviceControlOperator(kind: .pickle, name: title.isEmpty ? L10n.t("deviceControl.windowIndicator.pickle") : title, isSubagent: true)
        }
        return PickyDeviceControlOperator(kind: .external, name: L10n.t("deviceControl.windowIndicator.externalCaller"))
    }
}

enum PickyDeviceControlWindowIndicatorLayout {
    /// Height of the tag on the top edge.
    static let tagHeight: CGFloat = 24
    /// Room around the window for the border and its glow.
    static let margin: CGFloat = 12
    /// The border's centre line sits this far outside the window (inside, on an edge that has no room outside).
    static let outset: CGFloat = 2
    static let inset: CGFloat = 2.5
    /// macOS 26+ standard window corners (measured on Picky's own titled and toolbar windows); apps that draw their
    /// own frame may differ by a few points.
    static let windowCornerRadius: CGFloat = 16
    /// Below this share of the window left uncovered, the mark is a stray sliver: nothing is drawn.
    static let minimumVisibleFraction = 0.15
    /// The tag needs this much of an uncovered top edge.
    static let minimumTagSegment: CGFloat = 80
    static let maximumTagWidth: CGFloat = 300

    /// A display in AppKit coordinates (bottom-left origin). `usable` excludes the menu bar and the Dock.
    struct Display: Equatable {
        var frame: CGRect
        var usable: CGRect
    }

    enum TagEdge: Equatable {
        /// A tab standing on the window's top edge.
        case above
        /// Hanging inside from the top edge: the window touches the menu bar or the top of the display.
        case inside
    }

    /// Panel-local coordinates (top-left origin, as SwiftUI lays out).
    struct Tag: Equatable {
        var centerX: CGFloat
        var edgeY: CGFloat
        var edge: TagEdge
        var maxWidth: CGFloat
    }

    struct Result: Equatable {
        /// The indicator panel, global AppKit coordinates.
        var panelFrame: CGRect
        /// The border's centre line, panel-local.
        var borderRect: CGRect
        var borderRadius: CGFloat
        var tag: Tag?
        var isFullScreen: Bool
        /// Most of the window is covered: draw nothing until more of it shows.
        var isHidden: Bool
    }

    /// `window` and `covering` are CG global rects (top-left origin of the primary display, as the window server
    /// reports them); `covering` are the normal windows above the target.
    static func layout(window: CGRect, covering: [CGRect], displays: [Display], primaryHeight: CGFloat) -> Result {
        let appKit = CGRect(x: window.minX, y: primaryHeight - window.maxY, width: window.width, height: window.height)
        let display = Self.display(for: appKit, in: displays)
        let isFullScreen = display.map { Self.isClose($0.frame, appKit) } ?? false
        let tagEdge: TagEdge = !isFullScreen && (display.map { appKit.maxY + tagHeight + 4 <= $0.usable.maxY } ?? true) ? .above : .inside

        var panel = isFullScreen ? appKit : appKit.insetBy(dx: -margin, dy: -margin)
        if tagEdge == .above { panel.size.height += tagHeight + 2 }

        // Outside the window, except where outside is off the display or under the menu bar.
        let usable = isFullScreen ? display?.frame : display?.usable
        let outside = appKit.insetBy(dx: -outset, dy: -outset)
        let inner = appKit.insetBy(dx: inset, dy: inset)
        var border = outside
        if let usable {
            if outside.minX < usable.minX { border.size.width = border.maxX - inner.minX; border.origin.x = inner.minX }
            if outside.maxX > usable.maxX { border.size.width = inner.maxX - border.minX }
            if outside.minY < usable.minY { border.size.height = border.maxY - inner.minY; border.origin.y = inner.minY }
            if outside.maxY > usable.maxY { border.size.height = inner.maxY - border.minY }
        }
        let clamped = border != outside

        let fraction = visibleFraction(of: window, covering: covering)
        let isHidden = fraction < minimumVisibleFraction
        let tag = isHidden ? nil : tagPlacement(window: window, covering: covering, edge: tagEdge, panel: panel, primaryHeight: primaryHeight)
        return Result(
            panelFrame: panel,
            borderRect: CGRect(x: border.minX - panel.minX, y: panel.maxY - border.maxY, width: border.width, height: border.height),
            borderRadius: clamped ? windowCornerRadius - inset : windowCornerRadius + outset,
            tag: tag,
            isFullScreen: isFullScreen,
            isHidden: isHidden
        )
    }

    /// Share of the window that no covering window hides, sampled on a 16 x 16 grid.
    static func visibleFraction(of window: CGRect, covering: [CGRect]) -> Double {
        let covers = covering.filter { $0.intersects(window) }
        guard !covers.isEmpty, window.width > 0, window.height > 0 else { return 1 }
        let steps = 16
        var visible = 0
        for column in 0..<steps {
            for row in 0..<steps {
                let point = CGPoint(
                    x: window.minX + (CGFloat(column) + 0.5) / CGFloat(steps) * window.width,
                    y: window.minY + (CGFloat(row) + 0.5) / CGFloat(steps) * window.height
                )
                if !covers.contains(where: { $0.contains(point) }) { visible += 1 }
            }
        }
        return Double(visible) / Double(steps * steps)
    }

    /// The tag goes to the middle of the longest stretch of the top edge that no covering window crosses.
    private static func tagPlacement(window: CGRect, covering: [CGRect], edge: TagEdge, panel: CGRect, primaryHeight: CGFloat) -> Tag? {
        let band: ClosedRange<CGFloat> = edge == .above
            ? (window.minY - tagHeight - 4)...(window.minY + 2)
            : (window.minY - 2)...(window.minY + tagHeight + 4)
        // A window narrower than two corners has no straight stretch to stand on (and the range would be invalid).
        guard window.width >= 2 * windowCornerRadius else { return nil }
        var segments: [ClosedRange<CGFloat>] = [(window.minX + windowCornerRadius)...(window.maxX - windowCornerRadius)]
        for cover in covering where cover.minY <= band.upperBound && cover.maxY >= band.lowerBound {
            segments = segments.flatMap { segment -> [ClosedRange<CGFloat>] in
                var pieces: [ClosedRange<CGFloat>] = []
                if cover.minX > segment.lowerBound { pieces.append(segment.lowerBound...min(cover.minX, segment.upperBound)) }
                if cover.maxX < segment.upperBound { pieces.append(max(cover.maxX, segment.lowerBound)...segment.upperBound) }
                return pieces
            }
        }
        guard let best = segments
            .filter({ $0.upperBound - $0.lowerBound >= minimumTagSegment })
            .max(by: { ($0.upperBound - $0.lowerBound) < ($1.upperBound - $1.lowerBound) })
        else { return nil }
        let windowTop = primaryHeight - window.minY // AppKit y of the window's top edge
        return Tag(
            centerX: (best.lowerBound + best.upperBound) / 2 - panel.minX,
            edgeY: panel.maxY - windowTop - 1,
            edge: edge,
            maxWidth: min(best.upperBound - best.lowerBound, maximumTagWidth)
        )
    }

    private static func display(for window: CGRect, in displays: [Display]) -> Display? {
        let topCenter = CGPoint(x: window.midX, y: window.maxY - 1)
        if let containing = displays.first(where: { $0.frame.contains(topCenter) }) { return containing }
        return displays.max { $0.frame.intersection(window).area < $1.frame.intersection(window).area }
            .flatMap { $0.frame.intersects(window) ? $0 : nil }
    }

    private static func isClose(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) < 2 && abs(a.minY - b.minY) < 2 && abs(a.width - b.width) < 2 && abs(a.height - b.height) < 2
    }
}

private extension CGRect {
    var area: CGFloat { isNull ? 0 : width * height }
}

/// A moving window hides its mark and shows it again once it has stayed put for a moment: following a drag lags
/// 20 to 40 ms behind at 30 Hz, and AX move notifications arrive about a dozen times a second (PoC L7).
struct PickyDeviceControlWindowIndicatorMotion: Equatable {
    static let settle: TimeInterval = 0.15

    enum Action: Equatable {
        case none
        /// Lay the mark out for these bounds and show it.
        case show(CGRect)
        /// The window started moving.
        case hide
    }

    private var last: CGRect?
    private var lastChange: TimeInterval = 0
    private(set) var isMoving = false

    mutating func observe(_ bounds: CGRect, at now: TimeInterval) -> Action {
        guard let last else {
            self.last = bounds
            lastChange = now
            return .show(bounds)
        }
        if bounds != last {
            self.last = bounds
            lastChange = now
            if isMoving { return .none }
            isMoving = true
            return .hide
        }
        if isMoving, now - lastChange >= Self.settle {
            isMoving = false
            return .show(bounds)
        }
        return .none
    }

    /// The window left the screen (minimized, closed, another Space): the next sighting shows it at once.
    mutating func reset() {
        last = nil
        isMoving = false
    }
}

/// Which window shows the tab `picky chrome` acted on. A browser window's title is its front tab's title, possibly
/// followed by " - <browser or profile>". Page-side signals do not work: the engine emulates focus, so a background
/// tab reports itself visible and keeps rendering (PoC L8).
enum PickyDeviceControlTabWindowMatch {
    struct Window: Equatable {
        var windowID: Int
        /// The window's title; nil when Picky may not read it.
        var title: String?
    }

    enum Result: Equatable {
        /// The tab is the front tab of this window.
        case frontTab(windowID: Int)
        /// Readable titles, and none shows the tab in front: it is a background tab.
        case backgroundTab
        /// Two or more windows show a tab with this title: Picky cannot tell which one the command acted on.
        case ambiguous
        /// Picky could not read any window title, or the page has none.
        case unknown
    }

    /// Two windows showing tabs with the same title leave the match open: marking the wrong one is worse than none.
    /// `isCut`: `pageTitle` is only the beginning of the tab's title (`picky chrome` gets a long title cut), so the
    /// window is the one whose title begins with it. Two tabs that begin alike cannot be told apart then.
    static func match(pageTitle: String, isCut: Bool = false, windows: [Window]) -> Result {
        let page = pageTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !page.isEmpty, windows.contains(where: { $0.title != nil }) else { return .unknown }
        let hits = windows.filter { window in
            guard let title = window.title?.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
            return [title, withoutAlertIndicator(title)].contains { shows(page, isCut: isCut, windowTitle: $0) }
        }
        switch hits.count {
        case 0: return .backgroundTab
        case 1: return .frontTab(windowID: hits[0].windowID)
        default: return .ambiguous
        }
    }

    /// The window server gives a long window title with its middle elided (`신청 현황 및 서비스 선택 > 임신 사전…> 민원서비스
    /// > 공공보건포털 e보건소`, seen 2026-12 on an 80-character Korean title), so a front tab with a long title matched no
    /// window and lost its mark. Such a title fits when its beginning and end are the page's. A cut page title has no
    /// end to compare, so its beginning must agree with the window's over at least `elidedHeadMinimum` characters.
    private static func shows(_ page: String, isCut: Bool, windowTitle title: String) -> Bool {
        if isCut ? title.hasPrefix(page) : (title == page || title.hasPrefix(page + " - ")) { return true }
        guard let ellipsis = title.range(of: "…") else { return false }
        let head = String(title[..<ellipsis.lowerBound]).trimmingCharacters(in: .whitespaces)
        let tail = String(title[ellipsis.upperBound...]).trimmingCharacters(in: .whitespaces)
        guard head.count >= elidedHeadMinimum else { return false }
        if isCut { return page.hasPrefix(head) || head.hasPrefix(page) }
        return page.hasPrefix(head) && page.hasSuffix(tail)
    }

    private static let elidedHeadMinimum = 12

    /// Chrome adds an emoji to the window server's title of a window whose front tab plays sound (` 🔊`, seen 2026-12);
    /// the tab's own title has none.
    private static func withoutAlertIndicator(_ title: String) -> String {
        guard let last = title.last, title.dropLast().last == " ",
              last.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation }) else { return title }
        return String(title.dropLast(2))
    }
}
