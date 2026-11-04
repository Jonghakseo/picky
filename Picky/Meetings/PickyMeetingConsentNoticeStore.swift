//
//  PickyMeetingConsentNoticeStore.swift
//  Picky
//
//  Remembers which meetings' recording notice the user already closed, so the card does not show it again for the same meeting
//  after the app restarts (docs/meeting-mode-plan.md 4.5: the notice is shown once). It is a small JSON file in the app support
//  folder, not a user default, and it keeps the newest few hundred meeting ids.
//

import Foundation

@MainActor
final class PickyMeetingConsentNoticeStore {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    private struct Stored: Codable {
        var meetingIDs: [String]
    }

    /// More than a person records in years; the oldest ids fall off so the file stays small.
    static let maximumRemembered = 500

    private let fileURL: URL
    private let log: (String) -> Void
    /// Oldest first, so trimming drops the oldest.
    private var meetingIDs: [String]

    init(fileURL: URL, log: @escaping (String) -> Void = { _ in }) {
        self.fileURL = fileURL
        self.log = log
        if let data = try? Data(contentsOf: fileURL), let stored = try? JSONDecoder().decode(Stored.self, from: data) {
            meetingIDs = stored.meetingIDs
        } else {
            meetingIDs = []
        }
    }

    static func defaultFileURL() -> URL {
        PickyAppSupport.defaultRoot().appendingPathComponent("Meetings", isDirectory: true)
            .appendingPathComponent("consent-notice-dismissed.json", isDirectory: false)
    }

    func isDismissed(_ meetingID: String) -> Bool {
        meetingIDs.contains(meetingID)
    }

    func dismiss(_ meetingID: String) {
        guard !isDismissed(meetingID) else { return }
        meetingIDs.append(meetingID)
        if meetingIDs.count > Self.maximumRemembered { meetingIDs.removeFirst(meetingIDs.count - Self.maximumRemembered) }
        save()
    }

    private func save() {
        do {
            try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(Stored(meetingIDs: meetingIDs)).write(to: fileURL, options: .atomic)
        } catch {
            // The notice may show once more after a restart; nothing else depends on this file.
            log("meeting consent notice not saved: \(error)")
        }
    }
}
