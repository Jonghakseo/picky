//
//  PickyInboxProtocol.swift
//  Picky
//
//  Wire models for the inbox (수신함) the Host keeps (docs/inbox-plan.md). Like the dock layout and Pickle folder
//  messages, the Host answers the inbox commands itself and never forwards them to a daemon. A client opts in by
//  naming `inbox` in `registerAppCapabilities`; the Host then sends `inboxSnapshot` (the whole list, without bodies)
//  when it registers and after every change, and `inboxItemArrived` when an item reaches the mailbox. Every command
//  is answered with `inboxCommandResult { commandId, item?, items? }` and an `ack`, or with an `error`.
//
//  The TypeScript side is agentd/src/host/inbox-protocol.ts and agentd/src/domain/inbox.ts. Fixtures:
//  contracts/inbox-protocol/*.json.
//

import Foundation

nonisolated enum PickyInboxSourceKind: Decodable, Equatable, Sendable {
    case main, task, pickle, cron, cli
    /// The Host's meeting service: a meeting's summary or briefing. `PickyInboxSource.meetingId` names the meeting.
    case meeting
    /// The user put it in from a paired phone or browser (remote access); `PickyInboxSource.label` is that device's name.
    case remote
    /// A kind this app does not know (a newer Host). It must not fail the whole snapshot: the item is still shown, as a plain post.
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        switch value {
        case "main": self = .main
        case "task": self = .task
        case "pickle": self = .pickle
        case "cron": self = .cron
        case "cli": self = .cli
        case "meeting": self = .meeting
        case "remote": self = .remote
        default: self = .unknown
        }
    }
}

/// `scheduled` has not arrived yet, `new` arrived and was not opened, `pending` was opened and is not handled, `done` is handled.
nonisolated enum PickyInboxItemState: String, Decodable, Equatable, Sendable {
    case scheduled, new, pending, done
}

nonisolated struct PickyInboxSource: Decodable, Equatable, Sendable {
    let kind: PickyInboxSourceKind
    /// A name people read: the Pickle's or Task's title, the cron job, or the label an external caller gave.
    let label: String?
    let sessionId: String?
    let taskId: String?
    let cronJobId: String?
    /// The meeting a `meeting` item opens.
    let meetingId: String?

    init(kind: PickyInboxSourceKind, label: String? = nil, sessionId: String? = nil, taskId: String? = nil, cronJobId: String? = nil, meetingId: String? = nil) {
        self.kind = kind
        self.label = label
        self.sessionId = sessionId
        self.taskId = taskId
        self.cronJobId = cronJobId
        self.meetingId = meetingId
    }
}

nonisolated struct PickyInboxAttachment: Decodable, Equatable, Identifiable, Sendable {
    let name: String
    /// The Host's copy, under `<app support>/Host/inbox-attachments/<item id>/`.
    let path: String
    let size: Int

    var id: String { path }
}

/// One item as the list shows it: no body.
nonisolated struct PickyInboxItemSummary: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let source: PickyInboxSource
    let state: PickyInboxItemState
    let createdAt: Date
    let updatedAt: Date
    /// When a scheduled item arrives, or was meant to arrive. Absent for an item posted to arrive at once.
    let deliverAt: Date?
    let deliveredAt: Date?
    let openedAt: Date?
    let doneAt: Date?
    let attachmentCount: Int
    /// How many times a post with the same key replaced this item before it arrived.
    let updates: Int
    /// Items a source posted with the same key share it; the detail lists them as one topic. Opaque; nil without a key.
    let topic: String?

    init(
        id: String,
        title: String,
        source: PickyInboxSource,
        state: PickyInboxItemState,
        createdAt: Date,
        updatedAt: Date? = nil,
        deliverAt: Date? = nil,
        deliveredAt: Date? = nil,
        openedAt: Date? = nil,
        doneAt: Date? = nil,
        attachmentCount: Int = 0,
        updates: Int = 0,
        topic: String? = nil
    ) {
        self.id = id
        self.title = title
        self.source = source
        self.state = state
        self.createdAt = createdAt
        self.updatedAt = updatedAt ?? createdAt
        self.deliverAt = deliverAt
        self.deliveredAt = deliveredAt
        self.openedAt = openedAt
        self.doneAt = doneAt
        self.attachmentCount = attachmentCount
        self.updates = updates
        self.topic = topic
    }
}

/// An item with its body and attachments, which only `getInboxItem` and the commands that change an item return.
nonisolated struct PickyInboxItem: Decodable, Equatable, Identifiable, Sendable {
    let summary: PickyInboxItemSummary
    let body: String
    let attachments: [PickyInboxAttachment]

    var id: String { summary.id }

    private enum CodingKeys: String, CodingKey { case body, attachments }

    init(summary: PickyInboxItemSummary, body: String, attachments: [PickyInboxAttachment] = []) {
        self.summary = summary
        self.body = body
        self.attachments = attachments
    }

    init(from decoder: Decoder) throws {
        summary = try PickyInboxItemSummary(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        body = try container.decode(String.self, forKey: .body)
        attachments = try container.decode([PickyInboxAttachment].self, forKey: .attachments)
    }
}

nonisolated struct PickyInboxUsage: Decodable, Equatable, Sendable {
    let items: Int
    let maxItems: Int
    let attachmentBytes: Int
    let maxAttachmentBytes: Int

    /// The mailbox is close enough to its limits that the page suggests deleting handled items (docs/inbox-plan.md 4.2).
    var isNearLimit: Bool {
        guard maxItems > 0, maxAttachmentBytes > 0 else { return false }
        return Double(items) >= Double(maxItems) * 0.8 || Double(attachmentBytes) >= Double(maxAttachmentBytes) * 0.8
    }
}

/// The whole mailbox without bodies. Scheduled items come first by arrival, then newest first.
nonisolated struct PickyInboxSnapshot: Decodable, Equatable, Sendable {
    let revision: Int
    let items: [PickyInboxItemSummary]
    let usage: PickyInboxUsage
}

/// The answer to one command, sent to the client that asked and followed by its `ack`.
nonisolated struct PickyInboxCommandResult: Decodable, Equatable, Sendable {
    let commandId: String
    let item: PickyInboxItem?
    let items: [PickyInboxItemSummary]?
    let replaced: Bool?
}

nonisolated enum PickyInboxEvent: Equatable, Sendable {
    case snapshot(PickyInboxSnapshot)
    /// An item reached the mailbox (posted to arrive at once, or its scheduled time came).
    case arrived(PickyInboxItemSummary)
    case commandResult(PickyInboxCommandResult)
}

/// Decodes the inbox events of the wire (`PickyEvent` calls this for each of their type names).
nonisolated enum PickyInboxEventDecoding {
    private struct Arrived: Decodable { let item: PickyInboxItemSummary }

    /// The inbox event named `type`, or nil when `type` is not one of the three.
    static func decodeIfInbox(type: String, from decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "inboxSnapshot": return .inbox(.snapshot(try PickyInboxSnapshot(from: decoder)))
        case "inboxItemArrived": return .inbox(.arrived(try Arrived(from: decoder).item))
        case "inboxCommandResult": return .inbox(.commandResult(try PickyInboxCommandResult(from: decoder)))
        default: return nil
        }
    }
}

/// What a message written from the inbox tells the agent: which item the user is answering. The body is not sent;
/// the agent reads it with its `inbox` tool, so the guard around an external item's text stays in one place.
nonisolated struct PickyInboxItemReference: Codable, Equatable, Sendable {
    /// The Host's limit (`agentd/src/protocol.ts`).
    static let maxTitleLength = 200

    let id: String
    let title: String

    init(id: String, title: String) {
        self.id = id
        self.title = String(title.prefix(Self.maxTitleLength))
    }
}

/// The ids of the inbox commands the app sends. Their failures concern only the inbox, so nothing else in the app
/// reacts to the `error` that answers one (a refused `getInboxItem` must not end a main turn).
nonisolated enum PickyInboxCommandID {
    private static let prefix = "inbox-cmd-"
    static func make() -> String { "\(prefix)\(UUID().uuidString)" }
    static func owns(_ commandID: String?) -> Bool { commandID?.hasPrefix(prefix) == true }
}

extension PickyCommandEnvelope {
    static func getInboxItem(_ itemId: String, id: String = PickyInboxCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .getInboxItem, itemId: itemId)
    }

    static func markInboxItemOpened(_ itemId: String, id: String = PickyInboxCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .markInboxItemOpened, itemId: itemId)
    }

    static func setInboxItemDone(_ itemId: String, done: Bool, id: String = PickyInboxCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .setInboxItemDone, itemId: itemId)
        command.done = done
        return command
    }

    /// A new arrival time for the item; a delivered item given a time goes back to the schedule.
    static func rescheduleInboxItem(_ itemId: String, deliverAt: Date, id: String = PickyInboxCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .rescheduleInboxItem, itemId: itemId)
        command.deliverAt = ISO8601DateFormatter().string(from: deliverAt)
        return command
    }

    /// Brings a scheduled item into the mailbox at once.
    static func receiveInboxItemNow(_ itemId: String, id: String = PickyInboxCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .rescheduleInboxItem, itemId: itemId)
        command.now = true
        return command
    }

    static func removeInboxItem(_ itemId: String, id: String = PickyInboxCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .removeInboxItem, itemId: itemId)
    }
}
