//
//  PickyPluginsLocalizationTests.swift
//  PickyTests
//
//  The Plugins page's counts in English read "1 extension" and "2 extensions"; Korean uses one form. Runs the compiled
//  catalog through L10n with the same Int64 argument the page passes.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyPluginsLocalizationTests {
    @Test func englishCountsOnThePluginsPageUseTheirPluralForm() {
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(L10n.t("hub.plugins.updates.extensionCount", Int64(1)) == "1 extension")
            #expect(L10n.t("hub.plugins.updates.extensionCount", Int64(3)) == "3 extensions")
            #expect(L10n.t("hub.plugins.updates.skillCount", Int64(1)) == "1 skill")
            #expect(L10n.t("hub.plugins.updates.skillCount", Int64(2)) == "2 skills")
            #expect(L10n.t("hub.plugins.updates.allUpdated", Int64(1)) == "Updated 1 plugin.")
            #expect(L10n.t("hub.plugins.updates.allUpdated", Int64(4)) == "Updated 4 plugins.")
            #expect(L10n.t("hub.plugins.installed.problem.failed", Int64(1)) == "Couldn't load 1 extension.")
            #expect(L10n.t("hub.plugins.installed.problem.failed", Int64(2)) == "Couldn't load 2 extensions.")
        }
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(L10n.t("hub.plugins.updates.extensionCount", Int64(1)) == "익스텐션 1개")
            #expect(L10n.t("hub.plugins.updates.skillCount", Int64(2)) == "스킬 2개")
            #expect(L10n.t("hub.plugins.updates.allUpdated", Int64(4)) == "플러그인 4개를 업데이트했어요.")
            #expect(L10n.t("hub.plugins.installed.problem.failed", Int64(2)) == "익스텐션 2개를 불러오지 못했어요.")
        }
    }
}
