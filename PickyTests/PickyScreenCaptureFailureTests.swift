import Foundation
import ScreenCaptureKit
import Testing
@testable import Picky

@MainActor
struct PickyScreenCaptureFailureTests {
    @Test func screenCaptureKitDeclineIsAPermissionFailure() {
        let error = NSError(domain: SCStreamErrorDomain, code: SCStreamError.Code.userDeclined.rawValue)

        #expect(PickyScreenCaptureFailure(error: error, hasScreenRecordingPermission: true) == .permissionDenied)
    }

    /// Some macOS versions answer a missing grant with an empty display list
    /// instead of an error, so the empty list only means "no display" while
    /// Screen Recording is granted.
    @Test(arguments: [true, false])
    func emptyDisplayListDependsOnScreenRecordingGrant(hasScreenRecording: Bool) {
        let error = NSError(
            domain: CompanionScreenCaptureUtility.errorDomain,
            code: CompanionScreenCaptureUtility.noDisplayErrorCode
        )

        let failure = PickyScreenCaptureFailure(error: error, hasScreenRecordingPermission: hasScreenRecording)

        #expect(failure == (hasScreenRecording ? .noDisplay : .permissionDenied))
    }

    @Test func otherErrorsAreNotNamedScreenCaptureFailures() {
        let otherScreenCaptureKitError = NSError(domain: SCStreamErrorDomain, code: SCStreamError.Code.failedToStart.rawValue)
        let unrelated = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)

        #expect(PickyScreenCaptureFailure(error: otherScreenCaptureKitError, hasScreenRecordingPermission: false) == nil)
        #expect(PickyScreenCaptureFailure(error: unrelated, hasScreenRecordingPermission: false) == nil)
    }
}
