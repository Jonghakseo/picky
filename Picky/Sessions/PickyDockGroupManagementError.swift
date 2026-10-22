//
//  PickyDockGroupManagementError.swift
//  Picky
//
//  Why a change to the dock's groups could not be made.
//

import Foundation

enum PickyDockGroupManagementError: LocalizedError, Equatable {
    case groupNotFound(String)
    case sessionNotFound(String)
    /// The Host cannot be asked right now: no connection, it holds no layout yet, or it did not answer in time.
    case layoutUnavailable
    /// The Host refused the change.
    case layoutRejected(String)

    var errorDescription: String? {
        switch self {
        case .groupNotFound(let groupID):
            "Pickle group not found: \(groupID)"
        case .sessionNotFound(let sessionID):
            "Pickle session not found: \(sessionID)"
        case .layoutUnavailable:
            "The Pickle dock cannot be changed right now. Try again in a moment."
        case .layoutRejected(let message):
            message
        }
    }
}
