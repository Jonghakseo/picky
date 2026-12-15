//
//  PickyUserBubblePixelWidthTests.swift
//  PickyTests
//
//  Pixel-level regression tests for the user bubble's hug-fit behavior.
//  The conversation card's user bubble must shrink its background to the
//  rendered text width even when the surrounding column proposes a much
//  wider frame. The previous attempts at fixing this (commits 66cb4a0d,
//  23c2f321) only addressed the wrapper's reported size; they did not
//  break the SwiftUI `.fixedSize(horizontal: false, vertical: true)` axis
//  override that forces the wrapper to take the full proposed width.
//
//  These tests host the real `PickyUserBubbleView` inside an
//  `NSHostingView` at a known card width, run an AppKit layout pass, and
//  walk the view tree to read the `SelfSizingMarkdownTextView` instance's
//  actual `frame.width`. A regression where the bubble stretches to the
//  full configured column reappears as a `frame.width` close to the cap; a
//  healthy hug-fit reports a width near the rendered glyph run.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyUserBubblePixelWidthTests {
    /// Mirrors the shared width policy and removes the bubble's 20pt
    /// horizontal padding to obtain its readable interior cap.
    private func bubbleInteriorCap(forCardWidth cardWidth: CGFloat) -> CGFloat {
        bubbleOuterCap(forCardWidth: cardWidth) - 20
    }

    private func bubbleOuterCap(forCardWidth cardWidth: CGFloat) -> CGFloat {
        PickyConversationBubbleLayout.maxBubbleWidth(forDetailWidth: cardWidth)
    }

    /// Mounts a `PickyUserBubbleView` with the same `pickyHUDDetailWidth`
    /// environment override the conversation card sets, then walks the
    /// hosted AppKit tree to find the embedded inline NSTextView wrapper.
    /// Using the real bubble (not just the markdown view) is what makes
    /// the assertion meaningful: the stretching only happens through the
    /// bubble's outer VStack + padding + background + `.frame(maxWidth:)`
    /// envelope, not the markdown view in isolation.
    private func layoutUserBubble(text: String, cardWidth: CGFloat, optimistic: Bool = false) throws -> PickyUserBubbleSurfaceNSView {
        // Mount the full `PickyConversationCardView` so any wrapping that
        // surrounds the user bubble in production (turn cards, list scroll
        // view, card padding, environment overrides) is part of the layout
        // pass. Stretch reproduces here that would not reproduce against
        // the bare bubble.
        let userMessage = PickySessionMessage(
            id: "u-1",
            kind: .userText,
            createdAt: Date(timeIntervalSince1970: 1_777_777_777),
            originatedBy: .user,
            text: text,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            assistantRun: nil,
            errorContext: nil,
            errorMessage: nil,
            notifyType: nil,
            attachedImagesCount: nil
        )
        let session = PickySessionListViewModel.SessionCard.fromAgentSession(
            PickyAgentSession(
                id: "session-bubble",
                title: "Bubble test",
                status: .running,
                cwd: "/tmp/picky",
                createdAt: Date(timeIntervalSince1970: 1_777_777_777),
                updatedAt: Date(timeIntervalSince1970: 1_777_777_777),
                lastSummary: "",
                logs: [],
                tools: [],
                artifacts: [],
                changedFiles: [],
                messages: optimistic ? [] : [userMessage],
                queuedSteers: [],
                queuedFollowUps: [],
                steeringMode: .oneAtATime,
                followUpMode: .oneAtATime,
                activitySummary: .zero,
                contextUsage: nil,
                pendingExtensionUiRequest: nil,
                notifyMainOnCompletion: nil
            )
        )
        let viewModel = PickyProjectionReplayFixtures.makeViewModel()
        if optimistic {
            _ = viewModel.showOptimisticComposerMessage(text: text, sessionID: session.id)
        }
        let card = PickyConversationCardView(
            viewModel: viewModel,
            session: session,
            width: cardWidth
        )

        let host = NSHostingView(rootView: AnyView(card))
        defer {
            host.rootView = AnyView(EmptyView())
            host.frame = .zero
            host.layoutSubtreeIfNeeded()
        }
        host.frame = NSRect(x: 0, y: 0, width: cardWidth, height: 800)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        host.layoutSubtreeIfNeeded()

        let surfaces = collectUserBubbleSurfaces(host)
        #expect(surfaces.count >= 1, "expected at least one AppKit user bubble surface in the conversation card")
        return try #require(surfaces.first)
    }

    @Test func optimisticMessageKeepsDeliveredBubbleDimensions() throws {
        let text = String(repeating: "전송이 확정되어도 이 메시지의 줄바꿈은 그대로 유지되어야 합니다. ", count: 8)
        for width in [CGFloat(400), CGFloat(600)] {
            let pending = try layoutUserBubble(text: text, cardWidth: width, optimistic: true).lastBubbleRect
            let delivered = try layoutUserBubble(text: text, cardWidth: width).lastBubbleRect
            #expect(pending.width > 0 && pending.height > 0)
            #expect(abs(pending.width - delivered.width) < 1, "Acknowledgement must not narrow the bubble")
            #expect(abs(pending.height - delivered.height) < 1, "Acknowledgement must not rewrap the message")
        }
    }

    @Test func acknowledgingOneLineDoesNotMoveTheBubbleOrGrowItsRow() throws {
        let pending = try layoutUserBubble(text: "네", cardWidth: 400, optimistic: true)
        let delivered = try layoutUserBubble(text: "네", cardWidth: 400)
        #expect(pending.lastBubbleRect.minY == delivered.lastBubbleRect.minY)
        #expect(pending.intrinsicContentSize.height == delivered.intrinsicContentSize.height)
    }

    @Test func shortUserMessageHugsToTextWidthInsteadOfStretchingToFullColumn() throws {
        let cardWidth: CGFloat = 600
        let cap = bubbleInteriorCap(forCardWidth: cardWidth)
        let surface = try layoutUserBubble(text: "수정해줘.", cardWidth: cardWidth)

        // "수정해줘." renders at body size; its glyph run is comfortably
        // under 120pt at the body font. A regression that stretches the
        // visual bubble to the full configured column ends up near the outer
        // cap, which is well outside this allowance.
        let actual = surface.lastBubbleRect.width
        #expect(
            actual < 200,
            "short user message should hug its text width, but the wrapper laid out at \(actual)pt (cap=\(cap)pt)"
        )
    }

    @Test func longUserMessageWrapsAtBubbleInteriorCap() throws {
        let cardWidth: CGFloat = 600
        let cap = bubbleInteriorCap(forCardWidth: cardWidth)
        let longText = String(
            repeating: "이것은 충분히 긴 한 줄짜리 사용자 메시지입니다. ",
            count: 8
        )
        let surface = try layoutUserBubble(text: longText, cardWidth: cardWidth)

        // Long content should fill (and wrap at) the bubble cap — never wider.
        let actual = surface.lastBubbleRect.width
        let outerCap = bubbleOuterCap(forCardWidth: cardWidth)
        #expect(actual <= outerCap + 1, "long message must not exceed the bubble cap (cap=\(outerCap), got \(actual))")
        #expect(actual > cap * 0.7, "long message should consume most of the bubble cap (interior cap=\(cap), got \(actual))")
    }

    private func layoutAgentBubble(text: String, cardWidth: CGFloat) throws -> PickyAgentBubbleSurfaceNSView {
        let agentMessage = PickySessionMessage(
            id: "a-1",
            kind: .agentText,
            createdAt: Date(timeIntervalSince1970: 1_777_777_778),
            originatedBy: nil,
            text: text,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            assistantRun: nil,
            errorContext: nil,
            errorMessage: nil,
            notifyType: nil,
            attachedImagesCount: nil
        )
        let session = PickySessionListViewModel.SessionCard.fromAgentSession(
            PickyAgentSession(
                id: "session-agent-bubble",
                title: "Agent bubble test",
                status: .running,
                cwd: "/tmp/picky",
                createdAt: Date(timeIntervalSince1970: 1_777_777_777),
                updatedAt: Date(timeIntervalSince1970: 1_777_777_778),
                lastSummary: "",
                logs: [],
                tools: [],
                artifacts: [],
                changedFiles: [],
                messages: [agentMessage],
                queuedSteers: [],
                queuedFollowUps: [],
                steeringMode: .oneAtATime,
                followUpMode: .oneAtATime,
                activitySummary: .zero,
                contextUsage: nil,
                pendingExtensionUiRequest: nil,
                notifyMainOnCompletion: nil
            )
        )
        let viewModel = PickyProjectionReplayFixtures.makeViewModel()
        let card = PickyConversationCardView(
            viewModel: viewModel,
            session: session,
            width: cardWidth
        )

        let host = NSHostingView(rootView: AnyView(card))
        defer {
            host.rootView = AnyView(EmptyView())
            host.frame = .zero
            host.layoutSubtreeIfNeeded()
        }
        host.frame = NSRect(x: 0, y: 0, width: cardWidth, height: 800)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        host.layoutSubtreeIfNeeded()

        let surfaces = collectAgentBubbleSurfaces(host)
        #expect(surfaces.count >= 1, "expected at least one AppKit agent bubble surface in the conversation card")
        return try #require(surfaces.first)
    }

    @Test func shortAgentMessageHugsToTextWidthInsteadOfStretchingToFullColumn() throws {
        let cardWidth: CGFloat = 600
        let surface = try layoutAgentBubble(text: "Done.", cardWidth: cardWidth)
        let actual = surface.lastBubbleRect.width
        #expect(
            actual < 160,
            "short agent message should hug its text width, but the visual bubble laid out at \(actual)pt"
        )
    }

    @Test func longAgentMessageWrapsAtBubbleInteriorCap() throws {
        let cardWidth: CGFloat = 600
        let longText = String(repeating: "This is a sufficiently long assistant response line. ", count: 10)
        let surface = try layoutAgentBubble(text: longText, cardWidth: cardWidth)
        let outerCap = bubbleOuterCap(forCardWidth: cardWidth)
        let actual = surface.lastBubbleRect.width
        #expect(actual <= outerCap + 1, "long agent message must not exceed the bubble cap (cap=\(outerCap), got \(actual))")
        #expect(actual > outerCap * 0.7, "long agent message should consume most of the bubble cap (cap=\(outerCap), got \(actual))")
    }

    @Test func agentCodeBlockUsesDedicatedAppKitCodeBlockInsteadOfInlineFlattening() throws {
        let surface = try layoutAgentBubble(text: "```\nlet value = 42\n```", cardWidth: 600)
        let typeNames = collectSubviewTypeNames(surface)
        #expect(
            typeNames.contains("PickyCodeMarkdownBlockView"),
            "code blocks should render through the AppKit code block view, not flatten into a paragraph-only text view (types=\(typeNames))"
        )
    }

    @Test func agentCodeBlockUsesHorizontalScrollerForLongLines() throws {
        let surface = try layoutAgentBubble(text: "```\n" + String(repeating: "let identifier = veryLongValue ", count: 20) + "\n```", cardWidth: 600)
        let codeBlockScrollViews = collectScrollViews(surface).filter { $0.documentView is NSTextView }

        #expect(codeBlockScrollViews.contains { $0.hasHorizontalScroller })
    }

    @Test func agentTableUsesDedicatedAppKitTableBlockInsteadOfInlineFlattening() throws {
        let markdown = "| Name | Value |\n| --- | --- |\n| Width | Hug |"
        let surface = try layoutAgentBubble(text: markdown, cardWidth: 600)
        let typeNames = collectSubviewTypeNames(surface)
        #expect(
            typeNames.contains("PickyTableMarkdownBlockView"),
            "tables should render through the AppKit table block view, not flatten into a paragraph-only text view (types=\(typeNames))"
        )
    }

    @Test func agentTableRendersCellsSeparatelyInsteadOfDotJoinedPlainText() {
        let markdown = "| # | 일시 | 사용자/출처 | 대상 |\n| --- | --- | --- | --- |\n| 1 | 2026-05 | `npribeiro` | ChatGPT + Codex |"
        let surface = configuredAgentSurface(markdown: markdown, codeBlockMaxLines: PickyAgentResponsePreview.codeBlockMaxLines)
        let strings = collectTextFieldStrings(surface)

        #expect(strings.contains("#"))
        #expect(strings.contains("일시"))
        #expect(strings.contains("사용자/출처"))
        #expect(strings.contains("1"))
        #expect(strings.contains("2026-05"))
        #expect(strings.contains("npribeiro"))
        #expect(!strings.contains { $0.contains(" · ") })
    }

    /// Renders a real 200-line assistant reply inside the conversation card.
    /// LLM replies never fold, so the bubble must render at full height with no
    /// show-more / collapse toggle. Only user bubbles fold long text.
    @Test func longAgentResponseRendersInFullWithoutToggleInTheCard() throws {
        let cardWidth: CGFloat = 600
        let longText = (1...200).map { "line \($0)" }.joined(separator: "\n")
        let agentMessage = PickySessionMessage(
            id: "a-collapse",
            kind: .agentText,
            createdAt: Date(timeIntervalSince1970: 1_777_777_778),
            originatedBy: nil,
            text: longText,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            assistantRun: nil,
            errorContext: nil,
            errorMessage: nil,
            notifyType: nil,
            attachedImagesCount: nil
        )
        let session = PickySessionListViewModel.SessionCard.fromAgentSession(
            PickyAgentSession(
                id: "session-agent-collapse",
                title: "Agent collapse test",
                status: .running,
                cwd: "/tmp/picky",
                createdAt: Date(timeIntervalSince1970: 1_777_777_777),
                updatedAt: Date(timeIntervalSince1970: 1_777_777_778),
                lastSummary: "",
                logs: [],
                tools: [],
                artifacts: [],
                changedFiles: [],
                messages: [agentMessage],
                queuedSteers: [],
                queuedFollowUps: [],
                steeringMode: .oneAtATime,
                followUpMode: .oneAtATime,
                activitySummary: .zero,
                contextUsage: nil,
                pendingExtensionUiRequest: nil,
                notifyMainOnCompletion: nil
            )
        )
        let host = NSHostingView(rootView: AnyView(PickyConversationCardView(
            viewModel: PickyProjectionReplayFixtures.makeViewModel(),
            session: session,
            width: cardWidth
        )))
        defer {
            host.rootView = AnyView(EmptyView())
            host.frame = .zero
            host.layoutSubtreeIfNeeded()
        }
        host.frame = NSRect(x: 0, y: 0, width: cardWidth, height: 4000)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        host.layoutSubtreeIfNeeded()

        let surface = try #require(collectAgentBubbleSurfaces(host).first)
        let fullHeight = configuredAgentSurface(markdown: longText, codeBlockMaxLines: 0)
            .measuredSize(forRootWidth: 600).height
        #expect(
            surface.lastBubbleRect.height >= fullHeight - 1,
            "200-line reply should render at full height (rendered=\(surface.lastBubbleRect.height), full=\(fullHeight))"
        )
        #expect(!collectButtons(surface).contains { !$0.isHidden && !$0.title.isEmpty })
    }

    @Test func agentSurfaceCanDisableCodeBlockTruncationForLatestResponse() {
        let code = "```\n" + (1...6).map { "line \($0)" }.joined(separator: "\n") + "\n```"
        let defaultSurface = configuredAgentSurface(markdown: code, codeBlockMaxLines: PickyAgentResponsePreview.codeBlockMaxLines)
        let fullSurface = configuredAgentSurface(markdown: code, codeBlockMaxLines: 0)

        #expect(collectTextFieldStrings(defaultSurface).contains { $0.contains("more lines") })
        #expect(!collectTextFieldStrings(fullSurface).contains { $0.contains("more lines") })
    }

    /// The width reserved beside a bubble has to hold the whole send time in
    /// both locale formats, otherwise hovering shows a clipped "오전 10:…".
    @Test func hoverTimeLabelIsNeverClippedByTheReservedWidth() {
        let accessory = PickyBubbleTimestampAccessory()
        let host = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 40))
        accessory.install(in: host)

        for text in ["오후 12:59", "오전 10:15", "12:59 PM"] {
            accessory.configure(PickyBubbleTimestamp(content: .time(text), isPinned: true))
            accessory.layout(
                beside: NSRect(x: 0, y: 0, width: 200, height: 24),
                side: .agent,
                isPointerInside: true
            )

            #expect(!accessory.field.isHidden)
            #expect(
                accessory.field.frame.width >= ceil(accessory.field.fittingSize.width),
                "\(text) is clipped: \(accessory.field.frame.width) < \(accessory.field.fittingSize.width)"
            )
        }
    }
}

private func collectUserBubbleSurfaces(_ root: NSView) -> [PickyUserBubbleSurfaceNSView] {
    var out: [PickyUserBubbleSurfaceNSView] = []
    if let match = root as? PickyUserBubbleSurfaceNSView {
        out.append(match)
    }
    for sub in root.subviews {
        out.append(contentsOf: collectUserBubbleSurfaces(sub))
    }
    return out
}

private func collectAgentBubbleSurfaces(_ root: NSView) -> [PickyAgentBubbleSurfaceNSView] {
    var out: [PickyAgentBubbleSurfaceNSView] = []
    if let match = root as? PickyAgentBubbleSurfaceNSView {
        out.append(match)
    }
    for sub in root.subviews {
        out.append(contentsOf: collectAgentBubbleSurfaces(sub))
    }
    return out
}

private func collectButtons(_ root: NSView) -> [NSButton] {
    var out: [NSButton] = []
    if let match = root as? NSButton {
        out.append(match)
    }
    for sub in root.subviews {
        out.append(contentsOf: collectButtons(sub))
    }
    return out
}

private func collectScrollViews(_ root: NSView) -> [NSScrollView] {
    var out: [NSScrollView] = []
    if let match = root as? NSScrollView {
        out.append(match)
    }
    for sub in root.subviews {
        out.append(contentsOf: collectScrollViews(sub))
    }
    return out
}

@MainActor
private func configuredAgentSurface(markdown: String, codeBlockMaxLines: Int) -> PickyAgentBubbleSurfaceNSView {
    let surface = PickyAgentBubbleSurfaceNSView()
    surface.configure(
        markdown: markdown,
        maxBubbleWidth: 600,
        codeBlockMaxLines: codeBlockMaxLines,
        showsShortcutBadge: false,
        onOpenAsReport: {},
        onCopyText: nil
    )
    let size = surface.measuredSize(forRootWidth: 600)
    surface.frame = NSRect(origin: .zero, size: size)
    surface.layoutSubtreeIfNeeded()
    return surface
}

private func collectTextFieldStrings(_ root: NSView) -> [String] {
    var out: [String] = []
    if let field = root as? NSTextField {
        out.append(field.stringValue)
    }
    for subview in root.subviews {
        out.append(contentsOf: collectTextFieldStrings(subview))
    }
    return out
}

private func collectSubviewTypeNames(_ root: NSView) -> Set<String> {
    var names: Set<String> = [String(describing: type(of: root))]
    for subview in root.subviews {
        names.formUnion(collectSubviewTypeNames(subview))
    }
    return names
}
