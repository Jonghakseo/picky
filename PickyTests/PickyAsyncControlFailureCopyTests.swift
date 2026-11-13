import Foundation
import Testing
@testable import Picky

/// The daemon's reasons are internal English. Archive and stop failures must show a translated
/// sentence chosen by outcome, and keep the original text only for "Copy Error Details".
@MainActor
struct PickyAsyncControlFailureCopyTests {
    private let lostOwner = PickyAsyncControlError.outcome(.blocked_cleanup, reason: "Unknown async provider owner")

    @Test func stopThenArchiveCleanupFailureOffersArchivingWithoutStopping() {
        let copy = PickyAsyncControlFailureCopy(lostOwner, action: .archive(stoppedFirst: true))
        #expect(copy.messageKey == "hud.asyncTasks.archiveError.cleanup")
        #expect(!copy.message.contains("Unknown async provider owner"))
        #expect(copy.details == "Unknown async provider owner")
    }

    @Test func archiveWithoutStopDoesNotSuggestTheSameChoiceAgain() {
        let copy = PickyAsyncControlFailureCopy(lostOwner, action: .archive(stoppedFirst: false))
        #expect(copy.messageKey == "hud.asyncTasks.failure.generic")
    }

    @Test func outcomesMapToTheirOwnSentences() {
        let cases: [(PickyAsyncControlError, PickyAsyncControlFailureCopy.Action, String)] = [
            (.outcome(.blocked_cleanup, reason: nil), .stop, "hud.asyncTasks.failure.cleanup"),
            (.outcome(.blocked_delivery, reason: nil), .stop, "hud.asyncTasks.failure.delivery"),
            (.outcome(.stale, reason: nil), .archive(stoppedFirst: true), "hud.asyncTasks.failure.stale"),
            (.outcome(.rejected, reason: nil), .stop, "hud.asyncTasks.failure.rejected"),
            (.unsupported, .archive(stoppedFirst: true), "hud.asyncTasks.archiveError.coverage"),
            (.missingRuntime, .stop, "hud.asyncTasks.failure.unsupported"),
            (.pending(requestId: "r1"), .stop, "hud.asyncTasks.failure.pending"),
            (.invalidResponse, .stop, "hud.asyncTasks.failure.generic"),
        ]
        for (error, action, key) in cases {
            #expect(PickyAsyncControlFailureCopy(error, action: action).messageKey == key)
        }
    }

    @Test func composerStopFailureLineCarriesNoInternalReason() {
        let message = PickyComposerStopPolicy.message(for: lostOwner, at: .running)
        #expect(message == L10n.t("hud.asyncTasks.failure.cleanup"))
    }

    @Test func archiveAlertKeepsTheOriginalTextForCopying() async {
        let controller = PickyHUDArchiveActionController()
        controller.presentStopError(lostOwner)
        #expect(controller.error == L10n.t("hud.asyncTasks.failure.cleanup"))
        #expect(controller.errorDetails == "Unknown async provider owner")
        controller.dismissError()
        #expect(controller.error == nil)
        #expect(controller.errorDetails == nil)
    }
}
