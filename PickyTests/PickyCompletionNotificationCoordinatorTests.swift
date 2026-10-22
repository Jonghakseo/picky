//
//  PickyCompletionNotificationCoordinatorTests.swift
//  PickyTests
//

import Testing
@testable import Picky

/// The app's share of a finished Pickle's completion: the macOS banner. Where a completion goes, and that it
/// goes there once, is the Host's decision (agentd/src/host/completion-router.test.ts).
@Suite("PickyCompletionNotificationCoordinator")
@MainActor
struct PickyCompletionNotificationCoordinatorTests {
    @Test func showsTheBannerForANoticeAndOnlyOncePerCompletion() {
        let notifications = PickyNoopNotificationCenter()
        let coordinator = PickyCompletionNotificationCoordinator(notificationCenter: notifications)

        coordinator.show(completionNotice())
        coordinator.show(completionNotice())
        coordinator.show(completionNotice(completionID: "session-1:5"))

        #expect(notifications.delivered.map(\.identifier) == ["session-1:4", "session-1:5"])
    }

    @Test func openCardSuppressesTheBannerAndAHostRepeatAfterClosingItDoesNotEmitADelayedOne() {
        let notifications = PickyNoopNotificationCenter()
        let visibility = PickyHUDActualPanelVisibilityStore()
        visibility.setVisible(true, for: 1)
        visibility.setOpenedSession("session-1", for: 1)
        let coordinator = PickyCompletionNotificationCoordinator(
            notificationCenter: notifications,
            isConversationCardVisible: { visibility.isConversationCardVisible(sessionID: $0) }
        )

        coordinator.show(completionNotice())
        #expect(notifications.delivered.isEmpty)

        visibility.setOpenedSession(nil, for: 1)
        coordinator.show(completionNotice())
        #expect(notifications.delivered.isEmpty)

        coordinator.show(completionNotice(completionID: "session-1:5"))
        #expect(notifications.delivered.map(\.identifier) == ["session-1:5"])
    }

    @Test func anotherOpenCardOrHiddenHUDDoesNotSuppressTheBanner() {
        for (openedSessionID, isVisible) in [("other", true), ("session-1", false)] {
            let visibility = PickyHUDActualPanelVisibilityStore()
            visibility.setVisible(isVisible, for: 1)
            visibility.setOpenedSession(openedSessionID, for: 1)
            let notifications = PickyNoopNotificationCenter()
            let coordinator = PickyCompletionNotificationCoordinator(
                notificationCenter: notifications,
                isConversationCardVisible: { visibility.isConversationCardVisible(sessionID: $0) }
            )

            coordinator.show(completionNotice())

            #expect(notifications.delivered.map(\.identifier) == ["session-1:4"])
        }
    }

    @Test func putsPlainTextInTheBanner() {
        let cases: [(String?, String)] = [
            ("## 완료 **수정** `file.swift`", "완료 수정 file.swift"),
            ("- **완료**\n- `test` 통과", "완료\ntest 통과"),
            ("```swift\nlet count = 1\n```", "let count = 1"),
            ("[문서](https://example.com)와 ~~이전~~ 결과", "문서와 이전 결과"),
            ("foo_bar에서 2 * 3 계산 (#123)", "foo_bar에서 2 * 3 계산 (#123)"),
            ("  \n ", "Build report"),
            (nil, "Build report"),
            ("---", "Build report"),
        ]
        for (summary, expected) in cases {
            let notifications = PickyNoopNotificationCenter()
            let coordinator = PickyCompletionNotificationCoordinator(notificationCenter: notifications)

            coordinator.show(completionNotice(summary: summary))

            #expect(notifications.delivered.map(\.body) == [expected])
        }
    }

    private func completionNotice(
        summary: String? = "Finished cleanly",
        completionID: String = "session-1:4"
    ) -> PickyCompletionNotice {
        PickyCompletionNotice(
            completionId: completionID,
            sessionId: "session-1",
            title: "Build report",
            status: .completed,
            summary: summary
        )
    }
}
