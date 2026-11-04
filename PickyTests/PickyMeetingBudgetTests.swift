//
//  PickyMeetingBudgetTests.swift
//  PickyTests
//
//  The Groq audio tally (plan 3.2, 8.7): a meeting never takes the share dictation needs, and when its share is
//  used up it says when the share frees.
//

import Foundation
import Testing
@testable import Picky

struct PickyMeetingBudgetTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func makeBudget(file: URL = FileManager.default.temporaryDirectory
        .appendingPathComponent("PickyMeetingBudgetTests-\(UUID().uuidString)/usage.json")) -> (PickyGroqAudioBudget, URL) {
        (PickyGroqAudioBudget(fileURL: file, now: Date(timeIntervalSince1970: 1_800_000_000)), file)
    }

    @Test func aMeetingMayUseItsShareOfTheHourAndNoMore() {
        let (budget, _) = makeBudget()

        #expect(budget.meetingAllowance(now: t0) == .available(seconds: 4_800))
        budget.record(seconds: 3_000, kind: .meeting, at: t0)

        #expect(budget.meetingAllowance(now: t0.addingTimeInterval(60)) == .available(seconds: 1_800))
    }

    @Test func aSpentHourlyShareFreesWhenTheOldestMeetingAudioIsAnHourOld() {
        let (budget, _) = makeBudget()
        budget.record(seconds: 2_000, kind: .meeting, at: t0)
        budget.record(seconds: 2_800, kind: .meeting, at: t0.addingTimeInterval(600))

        let now = t0.addingTimeInterval(1_200)
        #expect(budget.meetingAllowance(now: now) == .exhausted(resumeAt: t0.addingTimeInterval(3_600)))
        // A request of 2,000 s fits as soon as the first 2,000 s leave the hour.
        #expect(budget.meetingResumeTime(forSeconds: 2_000, now: now) == t0.addingTimeInterval(3_600))
        // Waiting for 4,800 s needs both entries gone.
        #expect(budget.meetingResumeTime(forSeconds: 4_800, now: now) == t0.addingTimeInterval(4_200))
    }

    @Test func dictationUsesTheHoursTotalSoAMeetingGetsLessThanItsShare() {
        let (budget, _) = makeBudget()
        budget.record(seconds: 5_000, kind: .dictation, at: t0)

        // The hour holds 7,200 s in all: 2,200 s are left although the meeting's own share is untouched.
        #expect(budget.meetingAllowance(now: t0) == .available(seconds: 2_200))
        budget.record(seconds: 2_200, kind: .meeting, at: t0)
        #expect(budget.meetingAllowance(now: t0) == .exhausted(resumeAt: t0.addingTimeInterval(3_600)))
    }

    @Test func theDailyShareKeepsTwoHoursForDictationWhateverTheHourlyShareSays() {
        let (budget, _) = makeBudget()
        // Four full hours and a half hour of meetings, each in its own hour: 21,600 s in a day.
        for hour in 0..<4 { budget.record(seconds: 4_800, kind: .meeting, at: t0.addingTimeInterval(Double(hour) * 4_000)) }
        budget.record(seconds: 2_400, kind: .meeting, at: t0.addingTimeInterval(4 * 4_000))

        let now = t0.addingTimeInterval(4 * 4_000 + 3_700)
        #expect(budget.meetingAllowance(now: now) == .exhausted(resumeAt: t0.addingTimeInterval(86_400)))
    }

    @Test func aRequestLargerThanTheMeetingShareNeverFits() {
        let (budget, _) = makeBudget()

        #expect(budget.meetingResumeTime(forSeconds: 5_100, now: t0) == nil)
    }

    @Test func usageSurvivesARestartAndDictationAndMeetingShareOneFile() {
        let (first, file) = makeBudget()
        first.record(seconds: 1_000, kind: .dictation, at: t0)
        first.record(seconds: 500, kind: .meeting, at: t0)

        let second = PickyGroqAudioBudget(fileURL: file, now: t0.addingTimeInterval(60))

        #expect(second.meetingAllowance(now: t0.addingTimeInterval(60)) == .available(seconds: 4_300))
    }

    @Test func aShortRequestIsBilledForTenSeconds() {
        #expect(PickyGroqAudioBudget.billedSeconds(forAudioSeconds: 2.5) == 10)
        #expect(PickyGroqAudioBudget.billedSeconds(forAudioSeconds: 95) == 95)
    }
}
