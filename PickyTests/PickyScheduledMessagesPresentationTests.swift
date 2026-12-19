//
//  PickyScheduledMessagesPresentationTests.swift
//  PickyTests
//
//  Grouping/ordering contract for the scheduled-messages surface and the
//  composer's "send when" menu.
//

import Foundation
import Testing
@testable import Picky

struct PickyScheduledMessagesPresentationTests {
    private let now = Date(timeIntervalSince1970: 1_790_000_000)

    private func followUp(_ text: String, id: String, offset: TimeInterval = 0) -> PickyQueueItem {
        PickyQueueItem(text: text, enqueuedAt: now.addingTimeInterval(offset), id: id)
    }

    private func scheduled(_ text: String, id: String, inSeconds: TimeInterval) -> PickyScheduledMessage {
        PickyScheduledMessage(id: id, text: text, dueAt: now.addingTimeInterval(inSeconds), createdAt: now)
    }

    @Test func followUpsLeadAndTimedMessagesFollowInDueOrder() {
        let presentation = PickyScheduledMessagesPresentation(
            followUps: [followUp("share the PR", id: "f1"), followUp("write release notes", id: "f2", offset: 1)],
            scheduledMessages: [
                scheduled("summarize today", id: "s-late", inSeconds: 8 * 3600),
                scheduled("check deploy logs", id: "s-soon", inSeconds: 5 * 60),
            ],
            now: now
        )

        #expect(presentation.totalCount == 4)
        #expect(presentation.groups.count == 3)
        #expect(presentation.groups[0].id == "follow-up")
        #expect(presentation.groups[0].rows.map(\.id) == ["f1", "f2"])
        #expect(presentation.groups[0].rows.map(\.kind) == [.followUp, .followUp])
        #expect(presentation.groups[0].detail == nil)
        #expect(presentation.groups[1].rows.map(\.id) == ["s-soon"])
        #expect(presentation.groups[1].detail != nil)
        #expect(presentation.groups[2].rows.map(\.id) == ["s-late"])
        #expect(presentation.nextGroupTitle == L10n.t("hud.scheduled.group.afterCurrentReply"))
    }

    /// Held messages never go out by themselves, so they lead the list and the collapsed line names them, not a next send.
    @Test func heldMessagesLeadTheListInQueueOrderAndTheCollapsedLineCountsThemFirst() {
        let held = [
            PickyHeldInput(id: "h-1", kind: .steering, text: "first", enqueuedAt: now, heldAt: now, attachedImagesCount: 2),
            PickyHeldInput(id: "h-2", kind: .followUp, text: "second", enqueuedAt: now, heldAt: now),
        ]
        let presentation = PickyScheduledMessagesPresentation(
            heldInputs: held,
            followUps: [followUp("share the PR", id: "f1")],
            scheduledMessages: [],
            now: now
        )

        #expect(presentation.groups.map(\.id) == ["held", "follow-up"])
        #expect(presentation.groups[0].rows.map(\.id) == ["h-1", "h-2"])
        #expect(presentation.groups[0].rows.map(\.meta) == [L10n.t("hud.scheduled.row.images", Int64(2)), nil])
        #expect(presentation.summaryText == L10n.t("hud.scheduled.summary.held", Int64(2)))
        #expect(presentation.nextText == L10n.t("hud.scheduled.summary.alsoScheduled", Int64(1)))
        #expect(presentation.nextGroupTitle == L10n.t("hud.scheduled.group.afterCurrentReply"))
        #expect(presentation.symbolName == "pause.circle")
    }

    /// ⌥↩ during a turn: the send appears where it will wait, never in the thread first.
    @Test func followUpSentDuringATurnWaitsInThePanelUntilQueued() {
        typealias Placement = PickyComposerOptimisticMessage.Placement
        #expect(Placement.forSend(kind: .followUp, status: .running, hasAnyMessage: true) == .scheduledFollowUp)
        #expect(Placement.forSend(kind: .followUp, status: .waiting_for_input, hasAnyMessage: true) == .scheduledFollowUp)
        // These run at once, so the send belongs in the thread.
        #expect(Placement.forSend(kind: .followUp, status: .waiting_for_input, hasAnyMessage: false) == .thread)
        #expect(Placement.forSend(kind: .followUp, status: .completed, hasAnyMessage: true) == .thread)
        #expect(Placement.forSend(kind: .steer, status: .running, hasAnyMessage: true) == .thread)

        let pending = PickyComposerOptimisticMessage(
            id: UUID(), text: "then run the tests", createdAt: now, placement: .scheduledFollowUp
        )
        let presentation = PickyScheduledMessagesPresentation(
            followUps: [followUp("share the PR", id: "f1")],
            pendingFollowUps: [pending],
            scheduledMessages: [],
            now: now
        )

        #expect(presentation.groups.count == 1)
        #expect(presentation.groups[0].rows.map(\.text) == ["share the PR", "then run the tests"])
        // agentd has not given it an id yet, so no per-item command can address it.
        #expect(presentation.groups[0].rows.map(\.isActionable) == [true, false])
    }

    @Test func timedMessagesDueInTheSameMinuteShareOneGroup() {
        let presentation = PickyScheduledMessagesPresentation(
            followUps: [],
            scheduledMessages: [
                scheduled("check deploy logs", id: "a", inSeconds: 5 * 60),
                scheduled("check the error dashboard", id: "b", inSeconds: 5 * 60 + 20),
                scheduled("summarize today", id: "c", inSeconds: 8 * 3600),
            ],
            now: now
        )

        #expect(presentation.groups.count == 2)
        #expect(presentation.groups[0].rows.map(\.id) == ["a", "b"])
        #expect(presentation.groups[1].rows.map(\.id) == ["c"])
    }

    @Test func groupTitlesUseOneCoarseUnit() {
        #expect(PickyScheduledMessagesPresentation.relativeTitle(from: now, to: now.addingTimeInterval(30))
            == L10n.t("hud.scheduled.relative.soon"))
        #expect(PickyScheduledMessagesPresentation.relativeTitle(from: now, to: now.addingTimeInterval(5 * 60))
            == L10n.t("hud.scheduled.relative.minutes", Int64(5)))
        #expect(PickyScheduledMessagesPresentation.relativeTitle(from: now, to: now.addingTimeInterval(8 * 3600))
            == L10n.t("hud.scheduled.relative.hours", Int64(8)))
        #expect(PickyScheduledMessagesPresentation.relativeTitle(from: now, to: now.addingTimeInterval(2 * 86_400))
            == L10n.t("hud.scheduled.relative.days", Int64(2)))
    }

    /// A same-day send needs only the clock; a later day needs the date too,
    /// otherwise "오전 10:16" is ambiguous.
    @Test func absoluteDetailAddsTheDateOnlyWhenTheSendDayDiffers() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        let sameDay = PickyScheduledMessagesPresentation.absoluteDetail(
            for: now.addingTimeInterval(300), now: now, calendar: calendar, locale: Locale(identifier: "ko_KR")
        )
        let otherDay = PickyScheduledMessagesPresentation.absoluteDetail(
            for: now.addingTimeInterval(2 * 86_400), now: now, calendar: calendar, locale: Locale(identifier: "ko_KR")
        )

        #expect(!sameDay.isEmpty)
        #expect(otherDay.count > sameDay.count)
        #expect(otherDay.hasSuffix(PickyScheduledMessagesPresentation.absoluteDetail(
            for: now.addingTimeInterval(2 * 86_400),
            now: now.addingTimeInterval(2 * 86_400),
            calendar: calendar,
            locale: Locale(identifier: "ko_KR")
        )))
    }

    /// The time and the date are written in the calendar's zone, the zone that decides whether the send
    /// is on the same day, not in the zone of the Mac running the test.
    @Test func absoluteDetailWritesTheTimeInTheCalendarsTimeZone() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let locale = Locale(identifier: "en_US")
        // now is Mon 2026-09-21 14:13 UTC.
        #expect(PickyScheduledMessagesPresentation.absoluteDetail(
            for: now.addingTimeInterval(300), now: now, calendar: calendar, locale: locale
        ) == "2:18\u{202F}PM")
        #expect(PickyScheduledMessagesPresentation.absoluteDetail(
            for: now.addingTimeInterval(2 * 86_400), now: now, calendar: calendar, locale: locale
        ) == "Wed, Sep 23 2:13\u{202F}PM")
    }

    @Test func followUpRowsShowTheUserInstructionWithoutThePromptEnvelope() {
        let envelope = """
        # Picky follow-up

        ## User follow-up
        - Source: text-follow-up

        share the PR

        ## Captured context
        - hidden
        """
        let presentation = PickyScheduledMessagesPresentation(
            followUps: [PickyQueueItem(text: envelope, enqueuedAt: now, id: "f1", displayText: "share the PR")],
            scheduledMessages: [],
            now: now
        )

        #expect(presentation.groups[0].rows.map(\.text) == ["share the PR"])
    }

    /// Two identical follow-ups plus one identical message the Pickle already
    /// took: the daemon still lists both queue ids, so both rows must stay. The
    /// panel is now the only place these messages appear.
    @Test func identicalCommittedTextDoesNotHideStillQueuedFollowUps() {
        let visibleQueue = PickyVisibleQueue(
            queuedSteers: [],
            queuedFollowUps: [followUp("retry the deploy", id: "f1"), followUp("retry the deploy", id: "f2", offset: 1)],
            committedUserMessages: [PickySubmittedUserMessage(text: "retry the deploy", createdAt: now)]
        )

        let presentation = PickyScheduledMessagesPresentation(
            followUps: visibleQueue.followUps,
            scheduledMessages: [],
            now: now
        )

        #expect(presentation.groups.first?.rows.map(\.id) == ["f1", "f2"])
    }

    /// Pre-id daemons send queue entries Picky cannot address, so those rows are
    /// listed without a toolbar instead of pointing commands at a made-up id.
    @Test func followUpWithoutAnIDIsListedButNotActionable() {
        let presentation = PickyScheduledMessagesPresentation(
            followUps: [
                PickyQueueItem(text: "legacy entry", enqueuedAt: now),
                followUp("addressable entry", id: "f2"),
            ],
            scheduledMessages: [],
            now: now
        )

        #expect(presentation.groups[0].rows.map(\.isActionable) == [false, true])
        #expect(presentation.groups[0].rows.map(\.text) == ["legacy entry", "addressable entry"])
    }

    @Test func emptyQueuesHideTheSurface() {
        let presentation = PickyScheduledMessagesPresentation(followUps: [], scheduledMessages: [], now: now)

        #expect(!presentation.isVisible)
        #expect(presentation.totalCount == 0)
        #expect(presentation.nextGroupTitle == nil)
    }

    // MARK: - Send timing menu

    private static var seoul: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        return calendar
    }

    @Test func sendTimingMenuDisablesTimedRowsUntilTheDelayedActionPluginIsInstalled() {
        let withoutPlugin = PickySendTimingPolicy.options(
            now: now, canSendAfterCurrentReply: true, isPluginInstalled: false, calendar: Self.seoul
        )
        let withPlugin = PickySendTimingPolicy.options(
            now: now, canSendAfterCurrentReply: true, isPluginInstalled: true, calendar: Self.seoul
        )
        let tomorrowTen = PickySendTimingPolicy.tomorrowPresetDate(now: now, calendar: Self.seoul)!

        #expect(withoutPlugin.map(\.timing) == [
            .afterCurrentReply,
            .delay(seconds: 15 * 60),
            .delay(seconds: 3600),
            .at(tomorrowTen),
            .custom,
        ])
        #expect(withoutPlugin.map(\.isEnabled) == [true, false, false, false, false])
        #expect(withPlugin.map(\.isEnabled) == [true, true, true, true, true])
        // No "send now" row: the split button's left half already does that.
        #expect(withPlugin.count == 5)
    }

    @Test func sendTimingMenuDisablesTheFollowUpRowWhenTheSessionCannotQueueOne() {
        let options = PickySendTimingPolicy.options(
            now: now, canSendAfterCurrentReply: false, isPluginInstalled: true, calendar: Self.seoul
        )

        #expect(options[0].timing == .afterCurrentReply)
        #expect(!options[0].isEnabled)
        #expect(options[0].shortcut == "⌥↵")
        #expect(options.dropFirst().map(\.isEnabled) == [true, true, true, true])
        // Every preset shows when it lands; the custom row has nothing to show yet.
        #expect(options.dropFirst().compactMap(\.detail).count == 3)
    }

    /// "Tomorrow" means the next calendar day at 10:00, even right after midnight.
    @Test func tomorrowPresetIsTenOnTheNextCalendarDay() throws {
        let calendar = Self.seoul
        let lateNight = try #require(calendar.date(from: DateComponents(year: 2026, month: 10, day: 3, hour: 23, minute: 50)))
        let afterMidnight = try #require(calendar.date(from: DateComponents(year: 2026, month: 10, day: 4, hour: 0, minute: 30)))

        #expect(PickySendTimingPolicy.tomorrowPresetDate(now: lateNight, calendar: calendar)
            == calendar.date(from: DateComponents(year: 2026, month: 10, day: 4, hour: 10)))
        #expect(PickySendTimingPolicy.tomorrowPresetDate(now: afterMidnight, calendar: calendar)
            == calendar.date(from: DateComponents(year: 2026, month: 10, day: 5, hour: 10)))
    }

    @Test func timedOptionsCarryTheDelayTheDaemonCommandNeeds() {
        #expect(PickySendTiming.afterCurrentReply.delayMilliseconds(now: now) == nil)
        #expect(PickySendTiming.custom.delayMilliseconds(now: now) == nil)
        #expect(PickySendTiming.delay(seconds: 5 * 60).delayMilliseconds(now: now) == 300_000)
        // Absolute times are measured when picked, so a menu left open does not
        // push "tomorrow 10:00" later.
        let target = now.addingTimeInterval(3600)
        #expect(PickySendTiming.at(target).delayMilliseconds(now: now) == 3_600_000)
        #expect(PickySendTiming.at(target).delayMilliseconds(now: now.addingTimeInterval(600)) == 3_000_000)
        // A time that just passed still sends instead of producing a zero delay
        // the daemon rejects.
        #expect(PickySendTiming.at(now).delayMilliseconds(now: now.addingTimeInterval(5)) == 1000)
    }

    /// A timed message is stored as plain text, so an armed screen capture
    /// cannot travel with it.
    @Test func sendTimingMenuDisablesTimedRowsWhileTheDraftCarriesScreenContext() {
        let options = PickySendTimingPolicy.options(
            now: now,
            canSendAfterCurrentReply: true,
            isPluginInstalled: true,
            carriesScreenContext: true
        )

        #expect(options.map(\.isEnabled) == [true, false, false, false, false])
        #expect(options.dropFirst().allSatisfy { $0.disabledReason != nil })
        // The missing-plugin case keeps its own install affordance instead.
        #expect(PickySendTimingPolicy.options(
            now: now, canSendAfterCurrentReply: true, isPluginInstalled: false
        ).allSatisfy { $0.disabledReason == nil })
    }

    /// Picking a send time mid-edit would create a second message instead of
    /// saving the one being edited, so the chevron is inert until the edit ends.
    @Test func sendTimingMenuIsUnavailableWhileEditingAScheduledMessage() {
        #expect(PickySendTimingPolicy.isMenuEnabled(isSendEnabled: true, isEditingScheduledMessage: false))
        #expect(!PickySendTimingPolicy.isMenuEnabled(isSendEnabled: true, isEditingScheduledMessage: true))
        #expect(!PickySendTimingPolicy.isMenuEnabled(isSendEnabled: false, isEditingScheduledMessage: false))
    }
}
