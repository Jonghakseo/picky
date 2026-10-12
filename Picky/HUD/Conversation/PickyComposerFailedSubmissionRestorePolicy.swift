//
//  PickyComposerFailedSubmissionRestorePolicy.swift
//  Picky
//

import Foundation

/// What the composer holds after a send it cleared optimistically turns out to have
/// failed. The failed message comes back ahead of anything typed while it was in
/// flight, so nothing the user wrote is lost and the original order is kept.
enum PickyComposerFailedSubmissionRestorePolicy {
    static func draft(restoring failedDraft: String, into currentDraft: String) -> String {
        if currentDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return failedDraft }
        if failedDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return currentDraft }
        return failedDraft + "\n\n" + currentDraft
    }

    static func attachmentPaths(restoring failedPaths: [String], into currentPaths: [String]) -> [String] {
        let current = Set(currentPaths)
        return failedPaths.filter { !current.contains($0) } + currentPaths
    }
}
