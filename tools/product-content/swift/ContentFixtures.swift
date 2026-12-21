// Model-only fixtures for the content "After" renders. Every value is a
// production model (`PickyAgentSession`, `PickySessionMessage`,
// `PickyExtensionUiRequest`, `PickyHUDDockSession`); nothing here draws a view,
// writes a file, or sends a command. The conversations are illustrative sample
// data for rendering, not output of a real agent run.
//
// Depends on the hub-guide stage sources compiled alongside: `tr`, `StageClock`.
import Foundation
import SwiftUI
@testable import Picky

@MainActor
enum ContentFixtures {
    enum QuotePhase { case initial, working, followup, done }
    enum FilePhase { case plan, done }

    // MARK: Cursor and main-agent copy

    static var saasPrompt: String {
        tr("거래처별 매출 합계를 보려면 어디 눌러?", "Where do I click to see total sales by client?")
    }

    static var saasReply: String {
        tr("삽입 → 피벗 테이블을 누르세요. 행에는 거래처, 값에는 매출액을 넣고 합계로 집계하면 돼요.",
           "Choose Insert → Pivot table. Add Client to Rows and Sales to Values, then summarize by SUM.")
    }

    static var pivotReply: String {
        tr("행은 거래처, 값은 매출액·합계로 맞추면 돼요. 왼쪽에서 거래처별 매출 합계를 볼 수 있어요.",
           "Use Client for Rows and Sales for Values, summarized by SUM. The table on the left shows each client total.")
    }

    static var quickPrompt: String {
        tr("거래처별 매출 합계를 보려면 어디 눌러?", "Total sales by client?")
    }

    static var delegatePrompt: String {
        // English is shorter than a literal translation: Quick Input is one 330 pt line, and a longer draft is cut off.
        tr("피클로 ~/Documents/Quotes 비교",
           "Pickle: check ~/Documents/Quotes")
    }

    static var delegateReply: String {
        tr("피클을 만들었어요. 진행 상황과 결과는 도크에서 볼 수 있어요.",
           "I created a Pickle. You can follow its progress and results in the Dock.")
    }

    // MARK: Quote comparison report

    static var reportPath: String { "/Users/you/Library/Application Support/Picky/GeneratedReports/quote-comparison.md" }

    /// Report body for the quote Pickle. Sources are `quote-A.png` and `quote-B.png`.
    static var reportMarkdown: String {
        let free = tr("포함", "Included")
        let revisionsA = tr("1회 포함, 추가 1회당 \(won(30_000))", "1 included, \(won(30_000)) per extra revision")
        let quoteA = tr(
            "견적 A (`quote-A.png`): 기본 \(won(300_000)), 서울 출장비 \(won(50_000)) 별도, 수정 1회 포함, 추가 수정 1회당 \(won(30_000)), 부가세 포함",
            "Quote A (`quote-A.png`): base \(won(300_000)), Seoul travel \(won(50_000)) extra, 1 revision included, \(won(30_000)) per extra revision, VAT included")
        let quoteB = tr(
            "견적 B (`quote-B.png`): 기본 \(won(330_000)), 서울 출장비 포함, 수정 2회 포함, 부가세 포함",
            "Quote B (`quote-B.png`): base \(won(330_000)), Seoul travel included, 2 revisions included, VAT included")

        var lines: [String] = []
        lines.append("# " + tr("견적 비교", "Quote comparison"))
        lines.append("")
        lines.append(tr("수정 2회 기준, 부가세 포함", "Based on two revisions, VAT included"))
        lines.append("")
        lines.append("| " + tr("항목", "Item") + " | " + tr("견적 A", "Quote A") + " | " + tr("견적 B", "Quote B") + " |")
        lines.append("| --- | ---: | ---: |")
        lines.append("| " + tr("기본 금액", "Base price") + " | \(won(300_000)) | \(won(330_000)) |")
        lines.append("| " + tr("서울 출장비", "Seoul travel") + " | \(won(50_000)) | \(free) |")
        lines.append("| " + tr("수정", "Revisions") + " | \(revisionsA) | " + tr("2회 포함", "2 included") + " |")
        lines.append("| " + tr("추가 수정 비용 (2회 기준)", "Extra revision cost (two revisions)") + " | \(won(30_000)) | \(won(0)) |")
        lines.append("| **" + tr("합계", "Total") + "** | **\(won(380_000))** | **\(won(330_000))** |")
        lines.append("")
        lines.append(tr("차이: 견적 B가 \(won(50_000)) 낮아요.", "Difference: Quote B is \(won(50_000)) lower."))
        lines.append("")
        lines.append("## " + tr("원문 조건", "Conditions as quoted"))
        lines.append("")
        lines.append("- " + quoteA)
        lines.append("- " + quoteB)
        return lines.joined(separator: "\n")
    }

    // MARK: Quote Pickle

    static func quoteStore(_ phase: QuotePhase) -> PickySessionStore {
        let session = quoteSession(phase)
        return store(for: session, responding: session.status == .running)
    }

    static var quoteTitle: String { tr("견적 비교", "Quote comparison") }
    private static let quoteCwd = "/Users/you/Documents/Quotes"

    private static func quoteSession(_ phase: QuotePhase) -> PickyAgentSession {
        let request = message("q-u1", .userText, ago: 200,
                              tr("~/Documents/Quotes 견적서 두 개의 추가 비용을 비교해줘", "Compare the extra costs in ~/Documents/Quotes"))
        let reading = message("q-act1", .agentActivity, ago: 170, nil, activity: PickyActivitySummary(read: 2))
        let firstAnswer = message("q-a1", .agentText, ago: 150, tr(
            "수정 1회 기준으로는 A가 \(won(350_000)), B가 \(won(330_000))이에요. A는 서울 출장비 \(won(50_000))이 따로 붙어요. 부가세는 둘 다 포함이에요.",
            "With one revision, Quote A comes to \(won(350_000)) and Quote B to \(won(330_000)). A adds Seoul travel of \(won(50_000)) on top. VAT is included in both."))
        let followUp = message("q-u2", .userText, ago: phase == .done ? 60 : 20,
                               tr("수정 2회 기준으로 비교해줘.", "Compare the total for two revisions."))

        let messages: [PickySessionMessage]
        var status: PickySessionStatus = .running
        let summary: String
        var activity = PickyActivitySummary.zero
        var artifacts: [PickyArtifact] = []

        switch phase {
        case .initial:
            messages = [message("q-u1", .userText, ago: 20,
                                tr("~/Documents/Quotes 견적서 두 개의 추가 비용을 비교해줘", "Compare the extra costs in ~/Documents/Quotes"))]
            summary = tr("견적서를 확인하는 중", "Reading the quotes")
        case .working:
            messages = [
                message("q-u1", .userText, ago: 90,
                        tr("~/Documents/Quotes 견적서 두 개의 추가 비용을 비교해줘", "Compare the extra costs in ~/Documents/Quotes")),
                message("q-act1", .agentActivity, ago: 40, nil, activity: PickyActivitySummary(read: 2)),
                message("q-a1", .agentText, ago: 30, tr(
                    "견적서 두 장을 읽었어요. 기본 금액, 서울 출장비, 수정 횟수 조건을 나란히 맞춰서 비교하고 있어요.",
                    "I read both quotes. I'm lining up the base price, Seoul travel, and revision terms to compare them.")),
            ]
            summary = tr("포함된 비용을 비교하는 중", "Comparing what each quote includes")
            activity = PickyActivitySummary(read: 2)
        case .followup:
            messages = [request, reading, firstAnswer, followUp]
            summary = tr("수정 2회 기준으로 다시 계산하는 중", "Recalculating for two revisions")
            activity = PickyActivitySummary(read: 2)
        case .done:
            // Cmd + R opens the latest assistant message, not a different artifact.
            let finalAnswer = quoteFinalAnswer
            messages = [request, reading, firstAnswer, followUp, finalAnswer]
            status = .completed
            summary = tr("수정 2회 기준: A \(won(380_000)), B \(won(330_000))", "Two revisions: A \(won(380_000)), B \(won(330_000))")
            activity = PickyActivitySummary(read: 2)
            artifacts = []
        }

        return makeSession(id: "quote", title: quoteTitle, status: status, cwd: quoteCwd, summary: summary,
                           messages: messages, artifacts: artifacts, activity: activity, createdAgo: 240)
    }

    /// The finished quote Pickle's last reply, the message Cmd + R opens as a report.
    static var quoteFinalAnswer: PickySessionMessage { message("q-a2", .agentText, ago: 20, reportMarkdown) }

    // MARK: Folder cleanup Pickle

    static func fileStore(_ phase: FilePhase) -> PickySessionStore {
        let session = fileSession(phase)
        return store(for: session, responding: false)
    }

    private static var fileTitle: String { tr("예시 폴더 정리", "Tidy sample folder") }
    private static let fileCwd = "/Users/you/Downloads/Sample"
    private static var imagesFolder: String { tr("이미지", "Images") }
    private static var documentsFolder: String { tr("문서", "Documents") }
    private static var videoFolder: String { tr("동영상", "Video") }
    static var relocationLogName: String { "_picky-organize-20261018-1030.log" }

    private static var folderPlanRequest: PickyExtensionUiRequest {
        PickyExtensionUiRequest(
            id: "files-q1", sessionId: "files", method: "select",
            title: tr("이 계획대로 옮길까요?", "Move the files as planned?"),
            description: tr("삭제는 하지 않아요.", "Nothing will be deleted."),
            options: [tr("계획대로 옮기기", "Move as planned"), tr("계획 다시 세우기", "Make a new plan")],
            createdAt: StageClock.ago(20))
    }

    private static func fileSession(_ phase: FilePhase) -> PickyAgentSession {
        let request = message("f-u1", .userText, ago: 200, tr(
            "예시 폴더를 종류별로 정리해줘. 삭제하지 말고, 옮기기 전에 계획부터 보여줘.",
            "Organize the sample folder by file type. Don't delete anything, and show me the plan before moving."))
        let listing = message("f-act1", .agentActivity, ago: 170, nil, activity: PickyActivitySummary(bash: 1))
        let plan = message("f-a1", .agentText, ago: 150, [
            tr("삭제 없이 파일 4개를 옮길 계획이에요.",
               "I’ll move these four files without deleting anything."),
            "",
            "- \(imagesFolder): `receipt.png`",
            "- \(documentsFolder): `brief.pdf`, `meeting.txt`",
            "- \(videoFolder): `clip.mov`",
            "- " + tr("다운로드 중인 `download.zip.part`는 그대로 둬요.",
                      "Keep `download.zip.part`, still downloading."),
        ].joined(separator: "\n"))

        switch phase {
        case .plan:
            let question = PickySessionMessage(
                id: "f-q1", kind: .agentQuestion, createdAt: StageClock.ago(20), originatedBy: nil, text: nil,
                question: folderPlanRequest, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil)
            var session = makeSession(
                id: "files", title: fileTitle, status: .waiting_for_input, cwd: fileCwd,
                summary: tr("옮기기 전에 확인을 기다려요", "Waiting for your OK before moving"),
                messages: [request, listing, plan, question], artifacts: [],
                activity: PickyActivitySummary(bash: 1), createdAgo: 220)
            session.pendingExtensionUiRequest = folderPlanRequest
            return session
        case .done:
            var question = PickySessionMessage(
                id: "f-q1", kind: .agentQuestion, createdAt: StageClock.ago(90), originatedBy: nil, text: nil,
                question: folderPlanRequest, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil)
            // A single choice is recorded with an empty label, as the extension UI request mapper writes it.
            question.answerRows = [PickyQuestionAnswerRow(label: "", value: tr("계획대로 옮기기", "Move as planned"))]
            let moving = message("f-act2", .agentActivity, ago: 40, nil, activity: PickyActivitySummary(bash: 2))
            let result = message("f-a2", .agentText, ago: 20, [
                tr("파일 4개를 옮겼어요. 삭제는 하지 않았어요.", "Moved four files. Nothing was deleted."),
                "",
                "- `\(imagesFolder)/receipt.png`",
                "- `\(documentsFolder)/brief.pdf`, `\(documentsFolder)/meeting.txt`",
                "- `\(videoFolder)/clip.mov`",
                "- " + tr("그대로 둠: `download.zip.part`", "Left as is: `download.zip.part`"),
                "",
                tr("이동 기록: `\(relocationLogName)`\n\n원래 위치로 돌리려면 말해 주세요. 기록부터 확인할게요.",
                   "Move log: `\(relocationLogName)`\n\nAsk to undo; I’ll check the log first."),
            ].joined(separator: "\n"))
            return makeSession(
                id: "files", title: fileTitle, status: .completed, cwd: fileCwd,
                summary: tr("파일 4개를 옮겼어요", "Moved 4 files"),
                messages: [request, listing, plan, question, moving, result], artifacts: [],
                activity: PickyActivitySummary(bash: 3), createdAgo: 220)
        }
    }

    // MARK: Dock

    /// Quote and folder Pickles plus one ordinary task waiting for a choice.
    /// The folder Pickle shows its plan-confirmation state.
    static func dockSessions(quoteDone: Bool = false, filesDone: Bool = false) -> [PickyHUDDockSession] {
        let quote = quoteSession(quoteDone ? .done : .followup)
        let files = fileSession(filesDone ? .done : .plan)
        let title = makeSession(
            id: "title", title: tr("블로그 글 제목 정하기", "Pick a blog post title"), status: .waiting_for_input,
            cwd: "/Users/you/Documents/Blog", summary: tr("제목 후보 중 하나를 골라 주세요", "Choose one of the title ideas"),
            messages: [], artifacts: [], activity: .zero, createdAgo: 900)
        return [quote, files, title].map { PickyHUDDockSession(session: PickySessionCard.fromAgentSession($0)) }
    }

    static var dockLayout: PickyDockLayout {
        PickyDockLayout(entries: [.session(id: "quote"), .session(id: "files"), .session(id: "title")])
    }

    /// Blog scene (picky.day ChatGPT comparison): a month-end report draft
    /// running at the top of the Dock, above a finished folder Pickle and a
    /// title Pickle waiting for a choice. Not used by the landing or guides.
    static func reportDockSessions() -> [PickyHUDDockSession] {
        let report = makeSession(
            id: "report", title: tr("월말 보고서 초안", "Month-end report draft"), status: .running,
            cwd: "/Users/you/Documents/Reports", summary: tr("거래처별 증감을 정리하고 있어요", "Summarizing changes by client"),
            messages: [], artifacts: [], activity: PickyActivitySummary(bash: 2), createdAgo: 120)
        let title = makeSession(
            id: "title", title: tr("블로그 글 제목 정하기", "Pick a blog post title"), status: .waiting_for_input,
            cwd: "/Users/you/Documents/Blog", summary: tr("제목 후보 중 하나를 골라 주세요", "Choose one of the title ideas"),
            messages: [], artifacts: [], activity: .zero, createdAgo: 900)
        return [report, fileSession(.done), title].map { PickyHUDDockSession(session: PickySessionCard.fromAgentSession($0)) }
    }

    static var reportDockLayout: PickyDockLayout {
        PickyDockLayout(entries: [.session(id: "report"), .session(id: "files"), .session(id: "title")])
    }

    // MARK: Builders

    private static func won(_ amount: Int) -> String {
        let digits = String(amount)
        var grouped = ""
        for (offset, character) in digits.reversed().enumerated() {
            if offset > 0, offset % 3 == 0 { grouped.append(",") }
            grouped.append(character)
        }
        let number = String(grouped.reversed())
        return StageLang.isEnglish ? "KRW \(number)" : "\(number)원"
    }

    private static func message(_ id: String, _ kind: PickySessionMessageKind, ago: TimeInterval, _ text: String?,
                                activity: PickyActivitySummary? = nil, images: Int? = nil) -> PickySessionMessage {
        var message = PickySessionMessage(
            id: id, kind: kind, createdAt: StageClock.ago(ago), originatedBy: nil, text: text,
            question: nil, cancelledAt: nil, activitySnapshot: activity, errorContext: nil, errorMessage: nil)
        message.attachedImagesCount = images
        return message
    }

    private static func makeSession(id: String, title: String, status: PickySessionStatus, cwd: String, summary: String,
                                    messages: [PickySessionMessage], artifacts: [PickyArtifact],
                                    activity: PickyActivitySummary, createdAgo: TimeInterval) -> PickyAgentSession {
        var session = PickyAgentSession(
            id: id, title: title, status: status, cwd: cwd,
            createdAt: StageClock.ago(createdAgo), updatedAt: StageClock.ago(4),
            lastSummary: summary, logs: [], tools: [], artifacts: artifacts, changedFiles: [],
            messages: messages, activitySummary: activity,
            currentAssistantRun: PickyAssistantRunMetadata(model: "claude-opus-5-6", thinkingLevel: .medium))
        session.messageJournalAvailable = true
        return session
    }

    /// Status and agent cycle agree: a running Pickle is `responding`, a finished one is
    /// `settled` with a `completed` outcome, and one waiting for an answer is `idle`.
    private static func store(for session: PickyAgentSession, responding: Bool) -> PickySessionStore {
        var card = PickySessionCard.fromAgentSession(session)
        let finished = session.status == .completed
        card.agentCycle = .init(
            cycleId: "content-\(session.id)", runtimeInstanceId: "content-\(session.id)",
            phase: responding ? .responding : (finished ? .settled : .idle),
            outcome: finished ? .completed : nil, controlGeneration: 1)
        card.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 0, pendingCompletionCount: 0,
                                      uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true)
        card.asyncTasks = []
        card.completionTickets = []
        let store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
        return store
    }
}
