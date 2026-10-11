//
//  PickyReviewLocalizationTests.swift
//  PickyTests
//
//  English counts in the review window read "1 file" and "2 files"; Korean
//  uses one form. Runs the compiled catalog through L10n, as the app does.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyReviewLocalizationTests {
    @Test func englishCountsUseTheirPluralFormAndKoreanUsesOneForm() {
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(L10n.t("hud.review.sidebar.fileCount", Int64(1)) == "1 file")
            #expect(L10n.t("hud.review.sidebar.fileCount", Int64(12)) == "12 files")
            #expect(L10n.t("hud.review.send.confirm.comments", Int64(1)) == "Send 1 Comment")
            #expect(L10n.t("hud.review.send.summary.commentsAndOverall", Int64(2)) == "2 comments + overall comment")
            #expect(L10n.t("hud.review.line.added", Int64(7), "let a = 1") == "Line 7 added: let a = 1")
        }
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(L10n.t("hud.review.sidebar.fileCount", Int64(1)) == "파일 1개")
            #expect(L10n.t("hud.review.sidebar.fileCount", Int64(12)) == "파일 12개")
            #expect(L10n.t("hud.review.line.added", Int64(7), "let a = 1") == "7번째 줄 추가: let a = 1")
        }
    }
}
