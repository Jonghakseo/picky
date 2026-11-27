// The named states of film D, in story order: what the PR, the Pickle, and the windows look like at each one. A state is data; the
// renderer turns it into one 1920×1080 desktop. Minutes count from 4:00 PM, so the menu bar clock moves on as the states do.
import AppKit
@testable import Picky

struct FilmMenu {
    /// The style checked in the menu (the PR's chosen style) and the row under the pointer.
    let checked: String
    let highlighted: String?
}

struct FilmState {
    let name: String
    let minutes: Double
    let editorStage: Int
    let pr: FilmData.PR
    var autoManage = false
    var styleID = "ask"
    /// The PR's new activity as the Host sends it at this moment, built against the moment's clock.
    var activity: ((FilmMoment) -> PickyGithubActivity)? = nil
    /// The user opened the popover while this activity was there (the chip's dot stays off for it).
    var seen = false
    var talk: FilmData.Talk = .prOpened
    var running = false
    var tool: (command: String, title: String)? = nil
    var summaryLine: String = FilmCopy.summaryOpened
    var card = true
    var popover = false
    var menu: FilmMenu? = nil
    /// The Pickle finished a turn while its card was closed.
    var unread = false
}

@MainActor
enum FilmStates {
    static let reviewer = FilmCopy.reviewer

    static let ciFailure: (FilmMoment) -> PickyGithubActivity = { m in
        FilmData.activity(.ci, actor: nil, counts: .init(reviews: 0, comments: 0, ciFailures: 1), failingJob: FilmCopy.failingJob,
                          at: m.date(9.0), handling: .none)
    }
    static let ciFailureActing: (FilmMoment) -> PickyGithubActivity = { m in
        FilmData.activity(.ci, actor: nil, counts: .init(reviews: 0, comments: 0, ciFailures: 1), failingJob: FilmCopy.failingJob,
                          at: m.date(9.0), handling: .acting)
    }
    /// While auto-management runs, a head whose every job passed is news too (`raiseCiPass`).
    static let ciPass: (FilmMoment) -> PickyGithubActivity = { m in
        FilmData.activity(.ciPassed, actor: nil, counts: .init(reviews: 0, comments: 0, ciFailures: 0, ciPasses: 1), at: m.date(19.0), handling: .none)
    }
    /// The review came 40 seconds after the pass, inside the same two-minute window: one hand-off carries both.
    static let review: (FilmMoment) -> PickyGithubActivity = { m in
        FilmData.activity(.review, actor: reviewer, counts: .init(reviews: 1, comments: 0, ciFailures: 0, ciPasses: 1), at: m.date(19.67), handling: .none)
    }
    static let reviewActing: (FilmMoment) -> PickyGithubActivity = { m in
        FilmData.activity(.review, actor: reviewer, counts: .init(reviews: 1, comments: 0, ciFailures: 0, ciPasses: 1), at: m.date(19.67), handling: .acting)
    }
    /// CI passed on the last head at 4:31 and moki-park approved at 4:32: both wait for the hand-off at 4:33.
    static let approval: (FilmMoment) -> PickyGithubActivity = { m in
        FilmData.activity(.approval, actor: reviewer, counts: .init(reviews: 0, comments: 0, ciFailures: 0, approvals: 1, ciPasses: 1),
                          approvers: [reviewer], at: m.date(32.0), handling: .none)
    }

    static var all: [FilmState] {
        var list: [FilmState] = [
            FilmState(name: "card", minutes: 5.2, editorStage: 0, pr: .opened),
            FilmState(name: "popover", minutes: 5.4, editorStage: 0, pr: .opened, popover: true),
            FilmState(name: "style-menu", minutes: 5.6, editorStage: 0, pr: .opened, popover: true,
                      menu: FilmMenu(checked: "ask", highlighted: "ask")),
            FilmState(name: "style-act", minutes: 5.8, editorStage: 0, pr: .opened, styleID: "act", popover: true),
            FilmState(name: "managed", minutes: 6.0, editorStage: 0, pr: .opened, autoManage: true, styleID: "act", popover: true),
            FilmState(name: "managed-card", minutes: 6.3, editorStage: 1, pr: .opened, autoManage: true, styleID: "act"),
            FilmState(name: "ci-failed", minutes: 9.2, editorStage: 1, pr: .ciFailed, autoManage: true, styleID: "act", activity: ciFailure),
            FilmState(name: "ci-handed", minutes: 11.1, editorStage: 1, pr: .ciFailed, autoManage: true, styleID: "act", activity: ciFailureActing,
                      talk: .ciHanded, running: true, summaryLine: FilmCopy.summaryOpened),
            FilmState(name: "ci-working", minutes: 12.4, editorStage: 2, pr: .ciFailed, autoManage: true, styleID: "act", activity: ciFailureActing,
                      talk: .ciWorking, running: true, tool: FilmCopy.toolCI, summaryLine: FilmCopy.summaryOpened),
            // A minute after the Pickle went quiet the Host ends the "responding" mark, and nothing new is waiting (`afterPickleSettled`).
            FilmState(name: "ci-fixed", minutes: 15.5, editorStage: 2, pr: .rerun, autoManage: true, styleID: "act",
                      talk: .ciFixed, summaryLine: FilmCopy.summaryCI),
            FilmState(name: "ci-passed", minutes: 19.1, editorStage: 2, pr: .ciPassed, autoManage: true, styleID: "act", activity: ciPass,
                      talk: .ciFixed, summaryLine: FilmCopy.summaryCI),
            FilmState(name: "review", minutes: 19.8, editorStage: 3, pr: .changesRequested, autoManage: true, styleID: "act", activity: review,
                      talk: .ciFixed, summaryLine: FilmCopy.summaryCI),
            FilmState(name: "review-popover", minutes: 20.2, editorStage: 3, pr: .changesRequested, autoManage: true, styleID: "act", activity: review,
                      seen: true, talk: .ciFixed, summaryLine: FilmCopy.summaryCI, popover: true),
            FilmState(name: "review-handed", minutes: 21.1, editorStage: 3, pr: .changesRequested, autoManage: true, styleID: "act", activity: reviewActing,
                      seen: true, talk: .reviewHanded, running: true, summaryLine: FilmCopy.summaryCI),
            FilmState(name: "review-done", minutes: 27.2, editorStage: 4, pr: .reReview, autoManage: true, styleID: "act",
                      talk: .reviewDone, summaryLine: FilmCopy.summaryReview),
            FilmState(name: "approved", minutes: 32.4, editorStage: 4, pr: .approved, autoManage: true, styleID: "act", activity: approval,
                      talk: .reviewDone, summaryLine: FilmCopy.summaryReview),
            FilmState(name: "approved-popover", minutes: 32.6, editorStage: 4, pr: .approved, autoManage: true, styleID: "act", activity: approval,
                      seen: true, talk: .reviewDone, summaryLine: FilmCopy.summaryReview, popover: true),
        ]
        for (suffix, row) in [("ask", "ask"), ("act", "act"), ("merge", "actAndMerge")] {
            list.append(FilmState(name: "styles-\(suffix)", minutes: 32.8, editorStage: 4, pr: .approved, autoManage: true, styleID: "act",
                                  activity: approval, seen: true, talk: .reviewDone, summaryLine: FilmCopy.summaryReview, popover: true,
                                  menu: FilmMenu(checked: "act", highlighted: row)))
        }
        // 4:35 to 4:50: the approval was handed over at 4:33 and the Pickle finished that turn with its card closed.
        for stage in 0...5 {
            list.append(FilmState(name: "editor-\(stage)", minutes: 35 + Double(stage) * 3, editorStage: stage, pr: .approved,
                                  autoManage: true, styleID: "act", talk: .reviewDone, summaryLine: FilmCopy.summaryReview,
                                  card: false, unread: true))
        }
        return list
    }
}
