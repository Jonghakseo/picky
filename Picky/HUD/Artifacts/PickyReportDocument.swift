//
//  PickyReportDocument.swift
//  Picky
//
//  Shared model and policies for showing one message as a readable report,
//  either in the side panel beside the HUD card or as a tab in its Pickle's
//  report window.
//

import AppKit
import Combine
import SwiftUI

/// One report-sized message. `id` identifies the tab/panel content and stays
/// stable for the same message, so reopening it selects the existing tab.
struct PickyReportDocument: Equatable, Identifiable {
    let id: String
    /// Pickle that owns the message. Report windows group tabs by this ID.
    let sessionID: String
    /// Short label such as "10:15 응답", shown in the panel header and tab.
    let title: String
    /// First heading or line of the markdown, shown after the title in a tab.
    let summary: String?
    let fileURL: URL
    let markdown: String

    var tabTitle: String {
        guard let summary, !summary.isEmpty else { return title }
        return "\(title) · \(summary)"
    }
}

/// Which Pickle a report window belongs to, mirrored from the dock so the
/// window color and name match the dock row the user knows.
struct PickyReportPickleIdentity: Equatable {
    let title: String
    let groupName: String?
    let color: PickyDockGroupColor

    static func resolve(sessionTitle: String, sessionID: String, layout: PickyDockLayout) -> Self {
        let group = layout.groups.first { $0.memberSessionIDs.contains(sessionID) }
        return Self(
            title: sessionTitle,
            groupName: group?.displayName,
            color: group?.color ?? .defaultColor
        )
    }
}

enum PickyReportDocumentNaming {
    private static let maxSummaryLength = 40

    /// 24-hour "10:15" so the label width stays stable in tabs and headers.
    static func timeLabel(_ date: Date, locale: Locale = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.setLocalizedDateFormatFromTemplate("Hm")
        return formatter.string(from: date)
    }

    /// First markdown heading, or the first non-empty line when the message has
    /// no heading. Markdown markers are dropped so the tab reads as plain text.
    static func summary(markdown: String) -> String? {
        let lines = markdown.split(whereSeparator: \.isNewline).map {
            $0.trimmingCharacters(in: .whitespaces)
        }
        let nonEmpty = lines.filter { !$0.isEmpty && !$0.hasPrefix("```") && !$0.hasPrefix("|") }
        let heading = nonEmpty.first { $0.hasPrefix("#") }
        guard let line = heading ?? nonEmpty.first else { return nil }
        let plain = strippedMarkdown(line)
        guard !plain.isEmpty else { return nil }
        if plain.count <= maxSummaryLength { return plain }
        return String(plain.prefix(maxSummaryLength - 1)) + "…"
    }

    /// Up to three section headings joined with " · ", shown after the title in
    /// the side panel header so the user sees the reply's shape at a glance.
    static func sectionSummary(_ entries: [PickyReportOutlineEntry]) -> String? {
        let topLevel = entries.map(\.level).min() ?? 1
        let titles = entries.filter { $0.level == topLevel }.prefix(3).map(\.title)
        return titles.isEmpty ? nil : titles.joined(separator: " · ")
    }

    private static func strippedMarkdown(_ line: String) -> String {
        var text = line
        while text.hasPrefix("#") { text.removeFirst() }
        for prefix in ["- ", "* ", "> "] where text.hasPrefix(prefix) {
            text.removeFirst(prefix.count)
        }
        // Unwrap emphasis and code spans only; underscores inside identifiers
        // such as SESSION_COOKIE stay.
        let wrappers = [#"\*\*(.+?)\*\*"#, #"(?<!\w)__(.+?)__(?!\w)"#, #"\*(.+?)\*"#, #"(?<!\w)_(.+?)_(?!\w)"#, #"~~(.+?)~~"#, #"`([^`]*)`"#]
        for pattern in wrappers {
            text = text.replacingOccurrences(of: pattern, with: "$1", options: .regularExpression)
        }
        text = text.replacingOccurrences(of: #"\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
        return text.trimmingCharacters(in: .whitespaces)
    }
}

// MARK: - Side panel

/// Hosts the report side panel beside the HUD card. Implemented by the HUD
/// overlay manager, which knows where each display's card is.
@MainActor
protocol PickyReportSidePanelHosting: AnyObject {
    var presentedReportDocumentID: String? { get }
    /// Shows `document` beside the visible card of its Pickle. Anything but
    /// `.presented` makes the caller fall back to the report window.
    /// `origin` says whether it stacks on the panel's document (Back returns) or starts a new path.
    func presentReport(_ document: PickyReportDocument, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome
    /// Shows tool calls of an activity block in the same panel.
    func presentToolCalls(_ model: PickyToolCallPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome
    /// Shows the current request's thinking and tool calls in the same panel.
    func presentWorkProcess(_ model: PickyWorkProcessPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome
    /// Closes the panel and its whole path.
    func dismissReport()
}

extension PickyReportSidePanelHosting {
    /// Opened from outside the panel: a new path.
    func presentReport(_ document: PickyReportDocument) -> PickyReportSidePanelOutcome {
        presentReport(document, origin: .outside)
    }

    func presentToolCalls(_ model: PickyToolCallPanelModel) -> PickyReportSidePanelOutcome {
        presentToolCalls(model, origin: .outside)
    }

    func presentWorkProcess(_ model: PickyWorkProcessPanelModel) -> PickyReportSidePanelOutcome {
        presentWorkProcess(model, origin: .outside)
    }
}

/// What happened when a report asked for the side panel.
enum PickyReportSidePanelOutcome: Equatable {
    case presented
    /// The Pickle's card is on screen, but the free side of it is narrower than
    /// the panel's minimum width. The window says so, since the user expected the panel.
    case noRoom
    /// No visible card shows the Pickle (closed, hidden, minimized dock).
    case noCard
}

/// A short note the report window shows when it opened instead of the side panel.
enum PickyReportWindowNotice: Equatable {
    case noRoomBesideCard
}

/// Observable mirror of what the side panel shows. Bubble surfaces observe it
/// to keep the open message's button pinned and active; the HUD reads it to
/// let Esc close the panel first.
@MainActor
final class PickyReportSidePanelState: ObservableObject {
    static let shared = PickyReportSidePanelState()

    @Published private(set) var presentedSessionID: String?
    @Published private(set) var presentedDocumentID: String?
    /// Set by the panel host. Kept as a closure so views never own the host.
    var dismissHandler: (() -> Void)?

    func setPresented(_ document: PickyReportDocument?) {
        setPresented(sessionID: document?.sessionID, documentID: document?.id)
    }

    func setPresented(sessionID: String?, documentID: String?) {
        if presentedSessionID != sessionID { presentedSessionID = sessionID }
        if presentedDocumentID != documentID { presentedDocumentID = documentID }
    }

    func isPresenting(sessionID: String, messageID: String) -> Bool {
        presentedDocumentID == PickyReportDocumentID.message(sessionID: sessionID, messageID: messageID)
    }

    /// Closes the panel when it belongs to `sessionID`. Returns whether it did.
    @discardableResult
    func dismiss(ifPresentingSessionID sessionID: String) -> Bool {
        guard presentedSessionID == sessionID, let dismissHandler else { return false }
        dismissHandler()
        return true
    }
}

enum PickyReportDocumentID {
    static func message(sessionID: String, messageID: String) -> String {
        "\(sessionID):message:\(messageID)"
    }

    static func subagentRun(sessionID: String, invocationID: String, runId: Int) -> String {
        "\(sessionID):subagent-run:\(invocationID):\(runId)"
    }

    static func toolCall(sessionID: String, toolCallID: String) -> String {
        "\(sessionID):tool-call:\(toolCallID)"
    }

    static func workProcess(sessionID: String) -> String {
        "\(sessionID):work-process"
    }
}

/// Which side of the card the report panel opens on.
enum PickyReportSidePanelSide: Equatable {
    case left
    case right
}

/// Icon for the "open as report" button and the open-in-panel marker. It shows
/// where the report will open: the panel's side, or a window when the panel
/// cannot be placed beside this card.
enum PickyReportOpenSymbol {
    static func name(for side: PickyReportSidePanelSide?) -> String {
        switch side {
        case .left: "sidebar.left"
        case .right: "sidebar.right"
        case nil: "macwindow"
        }
    }

    static func helpKey(for side: PickyReportSidePanelSide?) -> String {
        side == nil ? "hud.message.openReport.help" : "hud.message.openReportPanel.help"
    }
}

private struct PickyReportPanelSideEnvironmentKey: EnvironmentKey {
    static let defaultValue: PickyReportSidePanelSide? = nil
}

extension EnvironmentValues {
    /// Side the report panel opens on for the card being rendered. Nil outside
    /// the HUD card or when the panel has no room, where reports open as windows.
    var pickyReportPanelSide: PickyReportSidePanelSide? {
        get { self[PickyReportPanelSideEnvironmentKey.self] }
        set { self[PickyReportPanelSideEnvironmentKey.self] = newValue }
    }
}

/// Places the side panel next to the HUD card, on the side away from the dock.
/// Frames are AppKit screen rects (bottom-left origin).
enum PickyReportSidePanelLayout {
    static let preferredWidth: CGFloat = 600
    static let minimumWidth: CGFloat = 420
    static let gap: CGFloat = PickyHUDDockLayout.panelGap
    static let screenMargin: CGFloat = 8

    /// The side the panel opens on: away from a side dock, or the roomier side
    /// with a top or bottom dock. Nil when neither usable side has room.
    static func side(cardFrame: CGRect, visibleFrame: CGRect, dockSide: PickyHUDDockSide) -> PickyReportSidePanelSide? {
        placement(cardFrame: cardFrame, visibleFrame: visibleFrame, dockSide: dockSide)?.side
    }

    static func frame(cardFrame: CGRect, visibleFrame: CGRect, dockSide: PickyHUDDockSide) -> CGRect? {
        guard let (side, room) = placement(cardFrame: cardFrame, visibleFrame: visibleFrame, dockSide: dockSide) else { return nil }
        let width = min(preferredWidth, room)
        let x = side == .left ? cardFrame.minX - gap - width : cardFrame.maxX + gap
        let minY = max(cardFrame.minY, visibleFrame.minY + screenMargin)
        let maxY = min(cardFrame.maxY, visibleFrame.maxY)
        guard maxY - minY > 0 else { return nil }
        return CGRect(x: x, y: minY, width: width, height: maxY - minY).integral
    }

    private static func placement(
        cardFrame: CGRect,
        visibleFrame: CGRect,
        dockSide: PickyHUDDockSide
    ) -> (side: PickyReportSidePanelSide, room: CGFloat)? {
        guard cardFrame.width > 0, cardFrame.height > 0, visibleFrame.width > 0 else { return nil }
        let leftRoom = cardFrame.minX - gap - (visibleFrame.minX + screenMargin)
        let rightRoom = (visibleFrame.maxX - screenMargin) - (cardFrame.maxX + gap)
        let candidates: [(side: PickyReportSidePanelSide, room: CGFloat)]
        switch dockSide {
        // The dock sits on the card's other side, so only the free side works.
        case .right: candidates = [(.left, leftRoom)]
        case .left: candidates = [(.right, rightRoom)]
        case .top, .bottom:
            candidates = leftRoom >= rightRoom ? [(.left, leftRoom), (.right, rightRoom)] : [(.right, rightRoom), (.left, leftRoom)]
        }
        return candidates.first { $0.room >= minimumWidth }
    }
}

/// Places the bubble's "open as report" button on top of the send time,
/// beside the bubble's end, so it sits where a long reply finishes instead of
/// at a top corner that scrolls away. Coordinates are the surface's flipped space.
enum PickyBubbleReportButtonLayout {
    static let size: CGFloat = 22
    static let gap: CGFloat = 3

    static func frame(timeLabelFrame: CGRect) -> CGRect {
        CGRect(x: timeLabelFrame.minX, y: timeLabelFrame.minY - gap - size, width: size, height: size)
    }

    /// Space added above a bubble shorter than the button and time stack, so
    /// the button stays inside the surface where it can be clicked.
    static func topInset(bubbleHeight: CGFloat, timeLabelHeight: CGFloat, timeLabelBottomInset: CGFloat) -> CGFloat {
        max(0, ceil(size + gap + timeLabelHeight + timeLabelBottomInset - bubbleHeight))
    }
}
