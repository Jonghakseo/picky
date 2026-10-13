//
//  PickyScreenCaptureFailure.swift
//  Picky
//
//  Names the screen-capture failures a user can fix, so a voice or text
//  request that could not be sent says why instead of a generic error.
//

import Foundation
import ScreenCaptureKit

enum PickyScreenCaptureFailure: Equatable {
    /// macOS refused the capture: Screen Recording is off for Picky, or its
    /// periodic re-approval was not given.
    case permissionDenied
    /// No display was available to capture.
    case noDisplay

    /// Nil for any other error; callers keep their existing message for those.
    /// `hasScreenRecordingPermission` is the permission monitor's latest probe.
    /// Some macOS versions report a missing grant as an empty display list
    /// instead of an error, so an empty list without the grant is a permission
    /// failure too.
    init?(error: Error, hasScreenRecordingPermission: Bool) {
        let nsError = error as NSError
        if nsError.domain == SCStreamErrorDomain,
           nsError.code == SCStreamError.Code.userDeclined.rawValue {
            self = .permissionDenied
            return
        }
        guard nsError.domain == CompanionScreenCaptureUtility.errorDomain,
              nsError.code == CompanionScreenCaptureUtility.noDisplayErrorCode else { return nil }
        self = hasScreenRecordingPermission ? .noDisplay : .permissionDenied
    }

    var userMessage: String {
        switch self {
        case .permissionDenied:
            L10n.t("error.screenCapture.permissionDenied")
        case .noDisplay:
            L10n.t("error.screenCapture.noDisplay")
        }
    }
}
