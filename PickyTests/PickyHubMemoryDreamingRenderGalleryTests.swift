//
//  PickyHubMemoryDreamingRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen pictures of the memory cleanup card and its dialogs. Writes PNGs only when
//  `PICKY_MEMORY_CLEANUP_GALLERY_OUTPUT` names an output directory, e.g. by
//  `TEST_RUNNER_PICKY_MEMORY_CLEANUP_GALLERY_OUTPUT=/private/tmp/memory-cleanup xcodebuild test -only-testing:...`.
//

import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHubMemoryDreamingRenderGalleryTests {
    @Test func writesMemoryCleanupGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_MEMORY_CLEANUP_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        for (language, code) in [(PickyLanguage.korean, "ko"), (.english, "en")] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(language) {
                for dark in [false, true] {
                    let suffix = "\(code)-\(dark ? "dark" : "light").png"
                    for (name, changes) in Self.cards {
                        let model = try model(changes)
                        let card = PickyHubMemoryDreamingCard(model: model, onReview: { _ in }, onShowApplied: { _ in }, lockedMemoryCount: 2, onShowRules: {}, onShowHistory: {})
                        try render(card, width: 700, dark: dark, to: output.appendingPathComponent("card-\(name)-\(suffix)"))
                    }
                    // The popover's content; its native frame and arrow do not render offscreen.
                    try render(PickyHubMemoryDreamingInfo(), width: 360, dark: dark, to: output.appendingPathComponent("info-\(suffix)"))
                    let history = try model(["runs": Self.runs, "droppedSinceLastRun": ["compactions": 1, "archives": 2]])
                    try render(PickyHubMemoryDreamingHistoryDialog(model: history, onClose: {}), width: 560, dark: dark, to: output.appendingPathComponent("history-\(suffix)"))
                    for (name, changes) in Self.reviews {
                        let opened = try #require(try model(["proposal": Self.proposal]).state?.proposal)
                        let dialog = PickyHubMemoryDreamingReviewDialog(model: try model(changes), proposal: opened, displayName: { $0 == nil ? "공통" : "picky" }, onClose: {})
                        try render(dialog, width: 640, dark: dark, to: output.appendingPathComponent("review-\(name)-\(suffix)"))
                    }
                }
            }
        }
    }

    // MARK: Scenes

    private static let quietRun: [String: Any] = [
        "finishedAt": "2026-12-24T03:36:00.000Z", "outcome": "noChanges", "sessionsReviewed": 6, "memoriesReviewed": 214,
        "autoAppliedCount": 0, "proposedCount": 0, "lockedOutCount": 0, "errorMessage": NSNull(), "trigger": "quiet", "dropped": ["compactions": 0, "archives": 0],
    ]
    private static let failedRun: [String: Any] = quietRun.merging([
        "outcome": "failed", "errorMessage": "429 Too many requests", "finishedAt": "2026-12-25T03:40:00.000Z", "trigger": "deadline",
        "dropped": ["compactions": 1, "archives": 13],
    ]) { $1 }
    private static let proposedRun: [String: Any] = quietRun.merging([
        "outcome": "proposed", "proposedCount": 3, "autoAppliedCount": 1, "finishedAt": "2026-12-23T18:05:00.000Z", "trigger": "queueFull", "sessionsReviewed": 14,
        "dropped": ["compactions": 0, "archives": 2],
    ]) { $1 }
    private static let manualRun: [String: Any] = quietRun.merging(["outcome": "cancelled", "finishedAt": "2026-12-22T09:12:00.000Z", "trigger": "manual"]) { $1 }
    private static let runs = [failedRun, quietRun, proposedRun, manualRun]

    private static func schedule(_ waitingFor: String, notBefore: String? = nil, runBy: String? = "2026-12-25T03:46:00.000Z") -> [String: Any] {
        ["waitingFor": waitingFor, "notBefore": notBefore ?? NSNull(), "runBy": runBy ?? NSNull()]
    }

    private static let proposal: [String: Any] = proposal(id: "opened", changes: ["merge", "delete", "add"])
    private static let merged: [String: Any] = proposal(id: "merged", changes: ["merge", "delete", "add", "late"])

    private static func proposal(id: String, changes ids: [String]) -> [String: Any] {
        func memory(_ title: String, _ content: String) -> [String: Any] {
            ["memoryId": title, "scope": "user", "projectId": NSNull(), "topic": "workflow", "title": title, "content": content, "tier": "note"]
        }
        func change(_ id: String, _ kind: String, _ title: String, removes: [[String: Any]], adds: [[String: Any]]) -> [String: Any] {
            ["id": id, "kind": kind, "principle": "stale", "title": title, "reason": "지난 대화에서 바뀐 내용이에요.", "evidence": "", "removes": removes, "adds": adds, "stale": false]
        }
        let all: [String: [String: Any]] = [
            "merge": change("merge", "update", "배포 요일 규칙 고치기", removes: [memory("배포 요일", "배포는 화요일에 해요.")], adds: [memory("배포 요일", "배포는 화요일과 목요일에 해요.")]),
            "delete": change("delete", "delete", "끝난 실험 기록 삭제", removes: [memory("임시 플래그", "임시 플래그를 켰어요.")], adds: []),
            "add": change("add", "add", "시안을 먼저 보여 주기", removes: [], adds: [memory("시안 먼저", "화면을 바꾸기 전에 시안을 먼저 보여 줘요.")]),
            "late": change("late", "add", "릴리즈 노트는 한국어로", removes: [], adds: [memory("릴리즈 노트", "릴리즈 노트는 한국어로 써요.")]),
        ]
        return ["id": id, "createdAt": "2026-12-24T03:36:00.000Z", "sessionsReviewed": 14, "memoriesReviewed": 214, "changes": ids.compactMap { all[$0] }]
    }

    private static let cards: [(String, [String: Any])] = [
        ("quiet", ["lastRun": quietRun, "runs": runs, "pendingCompactions": 4, "schedule": schedule("quiet")]),
        ("interval-dropped", ["lastRun": quietRun, "runs": runs, "pendingCompactions": 12, "droppedSinceLastRun": ["compactions": 1, "archives": 2],
                              "schedule": schedule("interval", notBefore: "2026-12-24T09:36:00.000Z")]),
        ("review", ["lastRun": quietRun, "runs": runs, "pendingCompactions": 4, "proposal": proposal, "schedule": schedule("review")]),
        ("running-over-proposal", ["running": ["startedAt": "2026-12-25T03:40:00.000Z", "sessionCount": 4], "runs": runs, "proposal": proposal]),
        ("retry", ["lastRun": failedRun, "runs": runs, "pendingCompactions": 4, "paused": true, "schedule": schedule("retry")]),
        ("nothing-queued", ["lastRun": quietRun, "runs": runs, "schedule": schedule("conversations", runBy: nil)]),
        ("next-check", ["lastRun": quietRun, "runs": runs, "pendingCompactions": 4, "schedule": schedule("nextCheck")]),
        ("off", ["enabled": false, "lastRun": quietRun, "runs": runs]),
        ("never-run", [:]),
    ]

    private static let reviews: [(String, [String: Any])] = [
        ("opened", ["proposal": proposal]),
        ("new-arrived", ["proposal": merged]),
        ("while-running", ["proposal": proposal, "running": ["startedAt": "2026-12-25T03:40:00.000Z", "sessionCount": 4]]),
    ]

    /// A state the daemon could send: cleanup on, nothing run yet, plus the given fields.
    private func model(_ fields: [String: Any]) throws -> PickyHubMemoryDreamingViewModel {
        let base: [String: Any] = ["available": true, "enabled": true, "pendingCompactions": 0, "paused": false]
        let data = try JSONSerialization.data(withJSONObject: base.merging(fields) { $1 })
        return PickyHubMemoryDreamingViewModel(client: FakePickyAgentClient(), state: try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyMemoryDreamingState.self, from: data))
    }

    private func render(_ view: some View, width: CGFloat, dark: Bool, to url: URL) throws {
        let content = view
            .frame(width: width)
            .fixedSize(horizontal: false, vertical: true)
            .padding(PickyHubTheme.Spacing.group)
            .background(PickyHubTheme.Colors.canvas)
            .environment(\.pickyHubTypographyEnabled, true)
            .environment(\.locale, LocaleManager.nonisolatedEffectiveLocale)
        let appearance: NSAppearance.Name = dark ? .darkAqua : .aqua
        let host = NSHostingView(rootView: content)
        host.appearance = NSAppearance(named: appearance)
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(content, logicalSize: host.fittingSize, scale: 2, appearance: appearance, settlesLayout: true))
        try #require(bitmap.representation(using: .png, properties: [:])).write(to: url)
    }
}
