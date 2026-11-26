//
//  PickyToolCallCardText.swift
//  Picky
//
//  Copy for `PickyToolCallCard`: the words for its title, facts, notes, and
//  the section a body sits under.
//

import Foundation

enum PickyToolCallCardText {
    static func title(_ title: PickyToolCallCard.Title) -> String {
        switch title {
        case let .text(value): value
        case .todoUpdated: L10n.t("hud.toolCall.title.todoUpdated")
        case .question: L10n.t("hud.toolCall.title.question")
        case let .script(calls):
            if let first = calls.first {
                calls.count == 1
                    ? L10n.t("hud.toolCall.title.scriptCall", first)
                    : L10n.t("hud.toolCall.title.scriptCalls", first, Int64(calls.count - 1))
            } else {
                L10n.t("hud.toolCall.title.script")
            }
        }
    }

    enum Tone: Equatable { case secondary, destructive, info, added, removed }

    /// One fact can read as two marks (`+3` and `−1`), each with its own color.
    static func fact(_ fact: PickyToolCallCard.Fact) -> [(text: String, tone: Tone)] {
        switch fact {
        case let .exitCode(code): [(L10n.t("hud.toolCall.fact.exitCode", Int64(code)), .destructive)]
        case .aborted: [(L10n.t("hud.toolCall.fact.aborted"), .destructive)]
        case let .timedOut(seconds):
            [(seconds.map { L10n.t("hud.toolCall.fact.timedOutAfter", Int64($0)) } ?? L10n.t("hud.toolCall.fact.timedOut"), .destructive)]
        case .failed: [(L10n.t("hud.conversation.status.failed"), .destructive)]
        case let .lines(count): [(L10n.t("hud.toolCall.fact.lines", Int64(count)), .secondary)]
        case let .readRange(start, end, total):
            if let total {
                [(L10n.t("hud.toolCall.fact.readRangeOfTotal", Int64(start), Int64(end), Int64(total)), .secondary)]
            } else {
                [(L10n.t("hud.toolCall.fact.readRange", Int64(start), Int64(end)), .secondary)]
            }
        case let .image(kind):
            [(kind.isEmpty ? L10n.t("hud.toolCall.fact.imageUnknown") : L10n.t("hud.toolCall.fact.image", kind), .secondary)]
        case let .background(run):
            [(run.map { L10n.t("hud.toolCall.fact.backgroundRun", Int64($0)) } ?? L10n.t("hud.toolCall.fact.background"), .info)]
        case let .matches(count): [(L10n.t("hud.toolCall.fact.matches", Int64(count)), .secondary)]
        case let .items(count): [(L10n.t("hud.toolCall.fact.items", Int64(count)), .secondary)]
        case let .progress(done, total): [(L10n.t("hud.toolCall.fact.progress", Int64(done), Int64(total)), .secondary)]
        case let .diff(added, removed): [("+\(added)", .added), ("−\(removed)", .removed)]
        case let .answers(count): [(L10n.t("hud.toolCall.fact.answers", Int64(count)), .secondary)]
        case let .results(count): [(L10n.t("hud.toolCall.fact.results", Int64(count)), .secondary)]
        }
    }

    static func placeholder(_ placeholder: PickyToolCallCard.Placeholder) -> String {
        switch placeholder {
        case .noOutput: L10n.t("hud.toolCall.placeholder.noOutput")
        case .noMatches: L10n.t("hud.toolCall.placeholder.noMatches")
        case .runsInBackground: L10n.t("hud.toolCall.placeholder.runsInBackground")
        case .dismissed: L10n.t("hud.toolCall.placeholder.dismissed")
        case .emptyFolder: L10n.t("hud.toolCall.placeholder.emptyFolder")
        }
    }

    static func note(_ note: PickyToolCallCard.Note) -> String {
        switch note {
        case let .outputTrimmed(skipped, _): L10n.t("hud.toolCall.note.outputTrimmed", Int64(skipped))
        case let .firstMatchesOnly(count): L10n.t("hud.toolCall.note.firstMatchesOnly", Int64(count))
        case let .firstItemsOnly(count): L10n.t("hud.toolCall.note.firstItemsOnly", Int64(count))
        case let .lineTooLong(line): L10n.t("hud.toolCall.note.lineTooLong", Int64(line))
        }
    }

    static func subject(_ card: PickyToolCallCard) -> String? {
        guard let subject = card.subject else { return nil }
        return card.icon == .agent ? L10n.t("hud.toolCall.subject.agent", subject) : subject
    }

    static func commandSection(_ card: PickyToolCallCard) -> String {
        L10n.t(card.commandIsShell ? "hud.toolCall.section.command" : "hud.toolCall.section.code")
    }

    static func bodySection(_ card: PickyToolCallCard) -> String? {
        switch card.body {
        case .none: nil
        case .code: L10n.t(card.icon == .read ? "hud.toolCall.section.content" : card.icon == .write ? "hud.toolCall.section.written" : "hud.toolCall.section.output")
        case .prose: L10n.t(card.icon == .agent ? "hud.toolCall.section.task" : "hud.toolCall.section.result")
        case .diff: L10n.t("hud.toolCall.section.changes")
        case .image: L10n.t("hud.toolCall.section.image")
        case .checklist: L10n.t("hud.toolCall.section.tasks")
        case .answers: L10n.t("hud.toolCall.section.answers")
        case .list: L10n.t(card.icon == .web ? "hud.toolCall.section.sources" : "hud.toolCall.section.result")
        case .matches: L10n.t("hud.toolCall.section.matches")
        }
    }

    static func symbol(_ icon: PickyToolCallCard.Icon) -> String {
        switch icon {
        case .terminal: "terminal"
        case .read: "doc.text"
        case .image: "photo"
        case .edit: "pencil"
        case .write: "square.and.pencil"
        case .search: "magnifyingglass"
        case .folder: "folder"
        case .checklist: "checklist"
        case .code: "curlybraces"
        case .agent: "person.2"
        case .question: "questionmark.bubble"
        case .web: "globe"
        case .memory: "brain"
        case .tool: "wrench.and.screwdriver"
        }
    }
}
