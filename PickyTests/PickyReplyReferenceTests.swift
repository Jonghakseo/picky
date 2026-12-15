//
//  PickyReplyReferenceTests.swift
//  PickyTests
//
//  Replying to a message: what a bubble's Reply quotes, what goes out with the next send, and when the reply is dropped.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyReplyReferenceTests {
    @Test func aBubblesReplyQuotesTheWholeMessageOrTheSelectedPart() throws {
        var sent: [PickyReplyReference] = []
        let action = try #require(PickyReplyAction.make(role: .assistant, text: "1. Build\n\n2. Sign", onReply: { sent.append($0) }))
        action(nil)
        action("2. Sign")
        #expect(sent == [
            try #require(PickyReplyReference(role: .assistant, text: "1. Build\n\n2. Sign")),
            try #require(PickyReplyReference(role: .assistant, text: "2. Sign", partial: true)),
        ])
        #expect(sent.first?.partial == nil)
        #expect(sent.last?.partial == true)
        // A message without words offers no Reply.
        #expect(PickyReplyAction.make(role: .user, text: "  \n", onReply: { _ in }) == nil)
    }

    @Test func hoverRepliesBesideEitherBubbleWithoutMovingTheTranscript() throws {
        let time = PickyBubbleTimestamp.sent(at: Date(timeIntervalSince1970: 0))
        var replies: [PickyReplyReference] = []
        let agent = PickyAgentBubbleSurfaceNSView()
        agent.configure(markdown: "Answer", maxBubbleWidth: 320, codeBlockMaxLines: 0,
                        showsShortcutBadge: false, onOpenAsReport: {}, onCopyText: nil, timestamp: time,
                        onReply: PickyReplyAction.make(role: .assistant, text: "Answer", onReply: { replies.append($0) }))
        let user = PickyUserBubbleSurfaceNSView()
        user.configure(markdown: "Question", header: nil, originLabel: nil, isPiExtensionMessage: false,
                       maxBubbleWidth: 320, expansionTitle: nil, expansionSystemImageName: nil,
                       onToggleExpansion: nil, onOpenAsReport: nil, onCopyText: nil, onEditText: nil, timestamp: time,
                       onReply: PickyReplyAction.make(role: .user, text: "Question", onReply: { replies.append($0) }))
        for surface: NSView in [agent, user] {
            let size = surface.intrinsicContentSize
            surface.frame = NSRect(origin: .zero, size: size)
            surface.layoutSubtreeIfNeeded()
            let buttons = surface.subviews.compactMap { $0 as? NSButton }
            let reply = try #require(buttons.first { $0.toolTip == L10n.t("hud.message.reply") })
            #expect(reply.isHidden)
            let event = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
                modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
            surface.mouseEntered(with: event)
            surface.layoutSubtreeIfNeeded()
            #expect(!reply.isHidden)
            #expect(surface.bounds.contains(reply.frame))
            #expect(surface.intrinsicContentSize == size)
            if surface === agent {
                let report = try #require(buttons.first { !$0.isHidden && $0 !== reply })
                #expect(reply.frame.maxY < report.frame.minY)
                #expect(reply.frame.minX == report.frame.minX)
                #expect(reply.frame.minX >= agent.lastBubbleRect.maxX)
            } else {
                #expect(reply.frame.maxX <= user.lastBubbleRect.minX)
            }
            reply.performClick(nil)
            surface.mouseExited(with: event)
            surface.layoutSubtreeIfNeeded()
            #expect(reply.isHidden)
        }
        #expect(replies.map(\.excerpt) == ["Answer", "Question"])
        #expect(replies.map(\.role) == [.assistant, .user])
    }

    @Test func aLongExcerptIsCutToWhatTheDaemonAccepts() throws {
        let reply = try #require(PickyReplyReference(role: .user, text: String(repeating: "가", count: 2_500)))
        #expect(reply.excerpt.utf16.count == PickyReplyReference.maxExcerptLength)
        #expect(reply.excerpt.hasSuffix("…"))
        #expect(PickyReplyReference(role: .user, text: " \n ") == nil)
    }

    @Test func aTimedMessageCarriesTheReplyAsAQuotation() throws {
        let reply = try #require(PickyReplyReference(role: .assistant, text: "Deploy on Friday.\n\nThen tag it."))
        #expect(reply.quoting("why?") == "> Deploy on Friday.\n>\n> Then tag it.\n\nwhy?")
    }

    @Test func aPickleFollowUpWithAReplyCarriesAScreenlessContext() throws {
        let reply = try #require(PickyReplyReference(role: .assistant, text: "Deploy on Friday."))
        let context = PickyContextPacket.reply(reply)
        #expect(context.replyTo == reply)
        #expect(context.source == "text-follow-up")
        #expect(context.screenshots.isEmpty)
        #expect(context.activeApp == nil)
    }

    @Test func theHubDraftDropsTheReplyOnlyOnceTheMessageWent() async throws {
        let draft = PickyHubConversationDraftStore()
        let reply = try #require(PickyReplyReference(role: .assistant, text: "내일 3시에 회의를 잡았어요."))
        draft.reply(to: reply)
        draft.text = "4시로 바꿔"
        #expect(draft.consumeFocusRequest())

        var received: [PickyReplyReference?] = []
        #expect(await draft.submit(replying: { _, sentReply in received.append(sentReply); return false }) == false)
        #expect(draft.replyTo == reply)
        #expect(await draft.submit(replying: { _, sentReply in received.append(sentReply); return true }))
        #expect(received == [reply, reply])
        #expect(draft.replyTo == nil)
        #expect(draft.text.isEmpty)
    }
}
