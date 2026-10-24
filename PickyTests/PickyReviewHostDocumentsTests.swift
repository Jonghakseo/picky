//
//  PickyReviewHostDocumentsTests.swift
//  PickyTests
//
//  The review window shows models, the Host sends documents. Every answer recorded in contracts/repository/scenarios
//  (196 of them, recorded from the Swift git code the app had until step 3a-3c) goes document -> models -> document with
//  `PickyRepositoryOracleDocuments` and must come back as recorded. A line number, a mode, a rename, or a flag that the conversion drops or
//  renumbers shows up as a difference here, with no git involved.
//

import Foundation
import Testing
@testable import Picky

struct PickyReviewHostDocumentsTests {
    private struct Answer {
        let scenario: String
        let step: Int
        let document: [String: Any]
    }

    /// The recorded answers the window can read: every kind but the HUD chip's `summary`, and not the ones pinned by digest.
    private func recordedAnswers() throws -> [Answer] {
        var answers: [Answer] = []
        for url in try fixtureURLs(in: "contracts/repository/scenarios") {
            let scenario = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
            let steps = try #require(scenario["steps"] as? [[String: Any]])
            for (index, step) in steps.enumerated() {
                // A step that asks with `limits` is the phone's question: the app never sends one, and its models have no field
                // for the cut-off a limited answer carries (`filesTruncated`).
                guard let query = step["query"] as? [String: Any], query["limits"] == nil, step["digest"] as? Bool != true,
                      let expect = step["expect"] as? [String: Any], query["kind"] as? String != "summary" else { continue }
                answers.append(Answer(scenario: url.deletingPathExtension().lastPathComponent, step: index, document: expect))
            }
        }
        return answers
    }

    private func canonical(_ value: Any) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
        return String(decoding: data, as: UTF8.self)
    }

    /// Reads one recorded document into the models and writes it back the way the recorded answers were written.
    private func roundTrip(_ document: [String: Any]) throws -> [String: Any] {
        let kind = try #require(document["kind"] as? String)
        let data = try JSONSerialization.data(withJSONObject: document)
        func answer<Body: Decodable & Sendable>(_ type: Body.Type) throws -> PickyRepositoryAnswer<Body> {
            try PickyReviewHostDocuments.decode(type, from: data)
        }
        func failure(_ code: String) -> [String: Any] {
            // `folderMissing` is no error to a caller (`probe` answers nil), so it keeps its own name.
            code == "folderMissing" ? PickyRepositoryOracleDocuments.failure(kind, code)
                : PickyRepositoryOracleDocuments.failure(kind, PickyRepositoryOracleDocuments.code(PickyReviewHostDocuments.loadError(code: code)))
        }
        switch kind {
        case "probe":
            switch try answer(PickyRepositoryProbeDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.probeDocument(PickyReviewHostDocuments.repository(value))
            case .failure(let code): return failure(code)
            }
        case "diff":
            switch try answer(PickyRepositoryDiffDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.diffDocument(try PickyReviewHostDocuments.diff(value, scope: .uncommitted))
            case .failure(let code): return failure(code)
            }
        case "commits":
            switch try answer(PickyRepositoryCommitsDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.commitsDocument(PickyReviewHostDocuments.commits(value))
            case .failure(let code): return failure(code)
            }
        case "commitHashes":
            switch try answer(PickyRepositoryCommitHashesDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.commitHashesDocument(value.hashes)
            case .failure(let code): return failure(code)
            }
        case "branches":
            switch try answer(PickyRepositoryBranchesDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.branchesDocument(PickyReviewHostDocuments.branches(value))
            case .failure(let code): return failure(code)
            }
        case "workingTreeSummary":
            switch try answer(PickyRepositoryWorkingTreeSummaryDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.workingTreeSummaryDocument(PickyReviewHostDocuments.workingTreeSummary(value))
            case .failure(let code): return failure(code)
            }
        case "files":
            switch try answer(PickyRepositoryFilesDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.filesDocument(PickyReviewHostDocuments.listing(value))
            case .failure(let code): return failure(code)
            }
        case "file":
            switch try answer(PickyRepositoryFileDocument.self) {
            case .document(let value): return PickyRepositoryOracleDocuments.fileDocument(try PickyReviewHostDocuments.content(value))
            case .failure(let code): return failure(code)
            }
        default:
            Issue.record("unknown kind \(kind)")
            return [:]
        }
    }

    @Test func everyRecordedAnswerSurvivesTheConversionToModelsAndBack() throws {
        let answers = try recordedAnswers()
        var kinds = Set<String>()
        var different: [String] = []
        for answer in answers {
            kinds.insert(answer.document["kind"] as? String ?? "")
            let back = try roundTrip(answer.document)
            if try canonical(back) != canonical(answer.document) { different.append("\(answer.scenario) step \(answer.step)") }
        }
        #expect(different.isEmpty, "answers that changed on the way through the models: \(different)")
        // The scenarios cover every question the window asks, and enough of them that a skipped file shows.
        #expect(kinds == ["probe", "diff", "commits", "commitHashes", "branches", "workingTreeSummary", "files", "file"])
        #expect(answers.count > 150)
    }

    @Test func linesAreNumberedFromTheHunkStartsByTheirMarker() throws {
        let hunk = PickyReviewHostDocuments.hunk(PickyRepositoryHunkDocument(
            header: "@@ -10,3 +20,3 @@", oldStart: 10, newStart: 20, lines: [" keep", "-gone", "+new", "+newer", " tail"]
        ))
        #expect(hunk.lines.map(\.oldNumber) == [10, 11, 0, 0, 12])
        #expect(hunk.lines.map(\.newNumber) == [20, 0, 21, 22, 23])
        #expect(hunk.lines.map(\.text) == ["keep", "gone", "new", "newer", "tail"])
    }

    @Test func aCombiningMarkAfterTheMarkerStaysWithItsText() {
        // "+" followed by U+0301 is one Character; the marker is the byte, not the Character.
        let hunk = PickyReviewHostDocuments.hunk(PickyRepositoryHunkDocument(header: "@@ -0,0 +1 @@", oldStart: 0, newStart: 1, lines: ["+\u{301}e"]))
        #expect(hunk.lines.first?.text == "\u{301}e")
        #expect(hunk.lines.first?.kind == .addition)
    }

    @Test func aStatusTheWindowDoesNotKnowIsAnAnswerItCannotRead() {
        let file = PickyRepositoryFileDiffDocument(
            path: "a", previousPath: nil, status: "teleported", isBinary: false, isTruncated: false, isUnreadable: false,
            oldMode: nil, newMode: nil, hunks: []
        )
        #expect(throws: PickyReviewLoadError.self) { try PickyReviewHostDocuments.fileDiff(file) }
    }

    @Test func theHostsFailureCodesBecomeTheWindowsErrors() {
        #expect(PickyReviewHostDocuments.loadError(code: "notGitRepository") == .notGitRepository)
        #expect(PickyReviewHostDocuments.loadError(code: "noBranchBase") == .noBranchBase)
        #expect(PickyReviewHostDocuments.loadError(code: "resultTooLarge") == .resultTooLarge)
        if case .gitFailed = PickyReviewHostDocuments.loadError(code: "gitFailed") {} else { Issue.record("gitFailed should stay gitFailed") }
    }
}
