//
//  PickySentFeedbackStore.swift
//  Picky
//
//  History of feedback Slack confirmed, so the user can reread what they sent.
//  Separate from the outbox: a record here is never a job, and nothing in this
//  directory can be delivered. Attachment files and the diagnostics bundle are
//  not kept, only the attachment names.
//
//  Layout under Application Support:
//    Feedback/Sent/<job-id>.json
//

import Foundation

nonisolated struct PickySentFeedbackRecord: Codable, Equatable, Sendable, Identifiable {
    /// The outbox job id, so one submission can only be recorded once.
    var id: UUID
    var sentAt: Date
    var category: PickyFeedbackCategory
    var message: String
    var appVersion: String
    var attachmentNames: [String]
    /// Nil for a job queued by a Picky that did not store the source yet.
    var source: PickyFeedbackSource?

    init(item: PickyFeedbackOutboxItem, sentAt: Date) {
        id = item.id
        self.sentAt = sentAt
        category = item.category
        message = item.message
        appVersion = item.appVersion
        attachmentNames = item.attachments.map(\.filename)
        source = item.source
    }
}

struct PickySentFeedbackStore: Sendable {
    /// The newest records that are kept. A count instead of an age: people send
    /// feedback rarely, so an age limit would empty the list of exactly the
    /// users who look back after months, while 200 text records stay small.
    static let maxRecords = 200

    let root: URL
    let limit: Int

    init(root: URL = PickySentFeedbackStore.defaultRoot(), limit: Int = PickySentFeedbackStore.maxRecords) {
        self.root = root
        self.limit = limit
    }

    static func defaultRoot(appSupportRoot: URL = PickyAppSupport.defaultRoot()) -> URL {
        appSupportRoot
            .appendingPathComponent("Feedback", isDirectory: true)
            .appendingPathComponent("Sent", isDirectory: true)
    }

    /// Every readable record, newest first.
    func loadAll() -> [PickySentFeedbackRecord] {
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: root,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else { return [] }
        return files
            .filter { $0.pathExtension == "json" }
            .compactMap(Self.read)
            .sorted { $0.sentAt > $1.sentAt }
    }

    /// Writes a record unless its id is already stored; the first one wins.
    /// Returns what the disk holds.
    @discardableResult
    func add(_ record: PickySentFeedbackRecord) throws -> PickySentFeedbackRecord {
        let file = file(for: record.id)
        if let existing = Self.read(file) { return existing }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try Self.encoder.encode(record).write(to: file, options: .atomic)
        return record
    }

    func remove(id: UUID) throws {
        let file = file(for: id)
        guard FileManager.default.fileExists(atPath: file.path) else { return }
        try FileManager.default.removeItem(at: file)
    }

    private func file(for id: UUID) -> URL {
        root.appendingPathComponent("\(id.uuidString).json")
    }

    private static func read(_ file: URL) -> PickySentFeedbackRecord? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? decoder.decode(PickySentFeedbackRecord.self, from: data)
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
}
