//
//  PickyHubQuickStartWorkflow.swift
//  Picky
//
//  The fixed quick-start workflows. Each one ships a bundled markdown guide
//  (`quick-start-<id>.md`) that becomes the first instruction of a new Pickle,
//  or of the main conversation for workflows that need the user's screen;
//  Pi drives the interview from there, one question at a time.
//

import Foundation
import SwiftUI

struct PickyHubQuickStartWorkflow: Identifiable, Equatable {
    enum Destination: Equatable {
        /// A new Pickle in a chosen folder. Pickles get no screen capture.
        case pickle
        /// The always-on main agent, the only route that receives screen
        /// context from push-to-talk or quick input and can draw overlays.
        case mainConversation
    }

    let id: String
    let titleKey: LocalizedStringKey
    let descriptionKey: LocalizedStringKey
    let systemImage: String
    let guideResourceName: String
    var destination: Destination = .pickle

    var title: String { L10n.t("hub.quickStart.workflow.\(id).title") }

    static let landingPage = PickyHubQuickStartWorkflow(
        id: "landing",
        titleKey: "hub.quickStart.workflow.landing.title",
        descriptionKey: "hub.quickStart.workflow.landing.description",
        systemImage: "rectangle.on.rectangle.angled",
        guideResourceName: "quick-start-landing"
    )

    static let nativeApp = PickyHubQuickStartWorkflow(
        id: "native",
        titleKey: "hub.quickStart.workflow.native.title",
        descriptionKey: "hub.quickStart.workflow.native.description",
        systemImage: "macbook.and.iphone",
        guideResourceName: "quick-start-native"
    )

    static let appGuide = PickyHubQuickStartWorkflow(
        id: "guide",
        titleKey: "hub.quickStart.workflow.guide.title",
        descriptionKey: "hub.quickStart.workflow.guide.description",
        systemImage: "book.closed",
        guideResourceName: "quick-start-guide",
        destination: .mainConversation
    )

    static let fileOrganizing = PickyHubQuickStartWorkflow(
        id: "files",
        titleKey: "hub.quickStart.workflow.files.title",
        descriptionKey: "hub.quickStart.workflow.files.description",
        systemImage: "folder.badge.gearshape",
        guideResourceName: "quick-start-files"
    )

    static let all: [PickyHubQuickStartWorkflow] = [.landingPage, .nativeApp, .appGuide, .fileOrganizing]

    static func workflow(id: String) -> PickyHubQuickStartWorkflow? {
        all.first { $0.id == id }
    }

    /// Every bundled guide opens with this heading; it is how a kickoff message is told apart.
    private static let kickoffHeadingPrefix = "# Quick start:"

    /// The workflow whose guide `text` is, when `text` is the first instruction a quick start
    /// sent. The conversation shows such a message as one line naming the workflow: the
    /// guide is written for the agent ("Ask one question at a time with the
    /// `ask_user_question` tool"), not for the person who pressed Start.
    static func kickoffWorkflow(in text: String, bundle: Bundle = .main) -> PickyHubQuickStartWorkflow? {
        guard text.hasPrefix(kickoffHeadingPrefix) else { return nil }
        let heading = text.prefix { !$0.isNewline }
        return all.first { $0.loadGuide(bundle: bundle).prefix { !$0.isNewline } == heading }
    }

    /// Bundled guide markdown. Falls back to a one-line instruction so a
    /// missing resource degrades to a plain Pickle rather than a failure.
    func loadGuide(bundle: Bundle = .main) -> String {
        if let url = bundle.url(forResource: guideResourceName, withExtension: "md"),
           let text = try? String(contentsOf: url, encoding: .utf8),
           !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return text
        }
        return "# \(title)\n\n\(L10n.t("hub.quickStart.guide.fallback"))"
    }
}

enum PickyHubQuickStartDeliveryState: String, Codable, Equatable {
    /// The child was created locally, but its projection has not surfaced yet.
    case awaitingProjection
    /// Legacy pre-send marker; recovery treats this as uncertain delivery.
    case readyToSend
    /// agentd correlated an error; the handler may have partially persisted it.
    case rejected
    /// The send may have reached agentd, but no correlated ack arrived.
    case deliveryUnknown
    /// agentd positively acknowledged the first instruction.
    case accepted
}

/// Durable ownership of the one Pickle created for a quick-start attempt. It
/// prevents retrying a delayed or uncertain delivery by making another session.
struct PickyHubQuickStartRecord: Codable, Equatable {
    let workflowID: String
    let sessionID: String
    let cwd: String
    let startedAt: Date
    var deliveryState: PickyHubQuickStartDeliveryState

    init(
        workflowID: String,
        sessionID: String,
        cwd: String,
        startedAt: Date,
        deliveryState: PickyHubQuickStartDeliveryState
    ) {
        self.workflowID = workflowID
        self.sessionID = sessionID
        self.cwd = cwd
        self.startedAt = startedAt
        self.deliveryState = deliveryState
    }

    private enum CodingKeys: String, CodingKey {
        case workflowID, sessionID, cwd, startedAt, deliveryState
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        workflowID = try values.decode(String.self, forKey: .workflowID)
        sessionID = try values.decode(String.self, forKey: .sessionID)
        cwd = try values.decodeIfPresent(String.self, forKey: .cwd) ?? ""
        startedAt = try values.decode(Date.self, forKey: .startedAt)
        // Records written before durable delivery tracking represented a
        // completed quick-start, so preserve their resume behavior.
        deliveryState = try values.decodeIfPresent(
            PickyHubQuickStartDeliveryState.self,
            forKey: .deliveryState
        ) ?? .accepted
    }
}
