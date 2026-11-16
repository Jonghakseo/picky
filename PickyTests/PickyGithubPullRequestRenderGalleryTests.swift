//
//  PickyGithubPullRequestRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the PR chip on the production context line and of the popover content in every state the plan names
//  (docs/github-connector-plan.md 5.5, 5.6; target look: the picky-swift-ui-mockup github-connector mockup). The context line is
//  the production `PickyConversationContextLineView`, fed a store that holds the Host's summaries. The popover is drawn without
//  the native popover's chrome, on the surface it sits on. Nothing is written unless a run asks for it by writing the output
//  path to the request file:
//
//    mkdir -p build/render-gallery && echo "$PWD/build/render-gallery/github-pr" > build/render-gallery/.github-pr-output-path
//    xcodebuild ... test -only-testing:PickyTests/PickyGithubPullRequestRenderGalleryTests
//
//  The gallery shows static appearance only. It does not prove native popover anchoring, menus, hover, or keyboard focus.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

private typealias F = PickyGithubFixtures

@MainActor
@Suite(.serialized)
struct PickyGithubPullRequestRenderGalleryTests {
    private static let outputRequestFile = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("build/render-gallery/.github-pr-output-path")
    private static let renderScale: CGFloat = 2

    private enum Appearance: String, CaseIterable {
        case dark, light

        var nsAppearance: NSAppearance.Name { self == .dark ? .darkAqua : .aqua }
        var colorScheme: ColorScheme { self == .dark ? .dark : .light }
    }

    private struct PopoverScene {
        let name: String
        let summary: PickyGithubPullRequestSummary
        var detail: PickyGithubPullRequestDetail?
        var action: PickyGithubActionState = .idle
        var requestedAgain: Set<String> = []
        var laterAt: Date?
        var handOffFailure: String?
        /// The Host refused the last change of the auto-management section.
        var autoManageFailure: String?
        var watching = true
        var confirm: PickyGithubPopoverContent.Confirm?
        /// The app's font scale (the Settings slider): 1.3 is the largest the plan checks the popover at.
        var fontScale = 1.0
        /// The scrolling middle's limit. A render draws every section (nothing scrolls offscreen), unless a scene shows the cap.
        var scrollMaxHeight: CGFloat = .infinity
        /// A screen's visible height: the scrolling middle then gets what is left after the parts that are measured (header, box, footer).
        var screenVisibleHeight: CGFloat?
        /// Also drawn in English (the longest labels).
        var alsoEnglish = false
        /// The Host's response styles; nil is the standard list (the two built-ins and one of the user's own) in the scene's language.
        var styles: [PickyGithubResponseStyle]?
        /// "직접 써서 맡기기…" is open. `composeText` replaces what it starts with, the style's own instruction.
        var composing = false
        var composeText: String?
        /// The auto-management row's settings (style and note) are open.
        var followSettingsOpen = false

        func presentation(language: Language) -> PickyGithubPopoverPresentation {
            PickyGithubPopoverPresentation.make(summary, inputs: .init(
                detail: detail, action: action, requestedAgain: requestedAgain, laterActivityAt: laterAt,
                handOffFailure: handOffFailure, autoManageFailure: autoManageFailure, watching: watching,
                styles: styles ?? F.styles(language: language.styleLanguage), now: F.now
            ))
        }
    }

    private enum Language: String {
        case ko, en

        var styleLanguage: PickyGithubStyleLanguage { self == .ko ? .ko : .en }
        var choice: PickyLanguage { self == .ko ? .korean : .english }
        var locale: Locale { Locale(identifier: self == .ko ? "ko_KR" : "en_US") }
    }

    @Test func writesTheGalleryWhenAnOutputDirectoryIsRequested() throws {
        guard let rawOutput = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !rawOutput.isEmpty
        else { return }

        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        var written: [String] = []
        for language in [Language.ko, .en] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(language.choice) {
                for appearance in Appearance.allCases {
                    if language == .ko {
                        let chips = try render(chipLines(), appearance: appearance, language: language)
                        let chipName = "chips-\(appearance.rawValue)-ko.png"
                        try chips.write(to: output.appendingPathComponent(chipName), options: .atomic)
                        written.append(chipName)
                    }
                    for scene in popoverScenes() where language == .ko || scene.alsoEnglish {
                        let png = try render(popoverView(scene, language: language), appearance: appearance, language: language, fontScale: scene.fontScale, settles: scene.screenVisibleHeight != nil)
                        let name = "popover-\(scene.name)-\(appearance.rawValue)-\(language.rawValue).png"
                        try png.write(to: output.appendingPathComponent(name), options: .atomic)
                        written.append(name)
                    }
                }
            }
        }
        for name in written {
            let data = try Data(contentsOf: output.appendingPathComponent(name))
            #expect(NSImage(data: data) != nil, "\(name) is not an image")
        }
    }

    // MARK: Chips on the production context line

    private static let chipStates: [(id: String, summary: PickyGithubPullRequestSummary)] = [
        ("waiting-running", F.summary(reviewDecision: .reviewRequired, ci: F.ci(.running, total: 12, passed: 10, running: 2))),
        ("blocked-unread", F.summary(
            reviewDecision: .changesRequested, unresolved: 4, ci: F.ci(.failing, total: 12, passed: 10, failing: 1, running: 1),
            activity: F.activity(.review, reviews: 2)
        )),
        ("ready", F.summary(reviewDecision: .approved, ci: F.ci(.passing, total: 12, passed: 12))),
        ("approved-threads", F.summary(reviewDecision: .approved, unresolved: 1, ci: F.ci(.passing, total: 12, passed: 12))),
        ("draft", F.summary(number: 815, isDraft: true, ci: F.ci(.passing, total: 12, passed: 12))),
        ("merged", F.summary(number: 801, state: .merged, reviewDecision: .approved, ci: F.ci(.passing, total: 12, passed: 12))),
    ]

    private func chipLines() -> some View {
        let store = PickyGithubPullRequestStore(environment: .inert)
        store.apply(F.update(Self.chipStates.map { (id: $0.id, summaries: [$0.summary], unlinked: []) }))
        let viewModel = PickySessionListViewModel(client: LocalStubPickyAgentClient(), notificationCenter: PickyNoopNotificationCenter())
        return VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            ForEach(Self.chipStates, id: \.id) { state in
                PickyConversationContextLineView(viewModel: viewModel, session: Self.makeSession(id: state.id))
            }
        }
        .environment(\.pickyGithubPullRequestStore, store)
        .frame(width: PickyHUDDockLayout.detailWidth, alignment: .leading)
        .padding(DS.Spacing.space3)
        .background(DS.Colors.surface1)
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous))
    }

    // MARK: Popover states

    private func popoverScenes() -> [PopoverScene] {
        let blockedDetail = { (summary: PickyGithubPullRequestSummary) in
            F.detail(
                sessionID: "s", for: summary,
                threads: [
                    F.thread("src/payment/cache.ts", line: 42, author: "lee-lead", preview: "플래그를 끄기 전에 캐시를 비워야 하지 않을까요?", replies: 1),
                    F.thread("src/payment/cache.test.ts", line: 88, author: "lee-lead", preview: "만료 경계 케이스 테스트가 빠졌어요."),
                    F.thread("src/config/flags.ts", line: 17, author: "kim-reviewer", preview: "이름을 payment_cache_v1로 맞춰 주세요.", outdated: true),
                ],
                moreThreads: 1,
                ciJobs: [
                    PickyGithubCIJob(name: "lint (ubuntu-latest)", state: .failing, url: URL(string: "https://github.com/creatrip/api/actions/runs/1")),
                    PickyGithubCIJob(name: "e2e-tests", state: .running, url: nil),
                ],
                passedCount: 10
            )
        }
        let failingCI = F.ci(.failing, total: 12, passed: 10, failing: 1, running: 1)
        let reviewers = [
            F.reviewer("kim-reviewer", .approved, stale: true),
            F.reviewer("lee-lead", .changesRequested, stale: true),
        ]
        let blocked = F.summary(
            reviewDecision: .changesRequested, reviewers: reviewers, requestedReviewers: ["park-qa"],
            unresolved: 4, threadsTotal: 9, ci: failingCI, mergeState: .blocked
        )
        let waiting = F.summary(
            reviewDecision: .reviewRequired, reviewers: reviewers, requestedReviewers: ["park-qa"],
            unresolved: 2, threadsTotal: 9, ci: F.ci(.running, total: 12, passed: 11, running: 1), mergeState: .blocked
        )
        let reviewersNow = [F.reviewer("kim-reviewer", .approved), F.reviewer("lee-lead", .changesRequested)]
        func event(handling: PickyGithubActivity.Handling, autoManage: Bool, styleId: String = "ask", styleName: String? = nil, note: String? = nil) -> PickyGithubPullRequestSummary {
            F.summary(
                reviewDecision: .changesRequested, reviewers: reviewersNow, requestedReviewers: ["park-qa"], unresolved: 4, threadsTotal: 9,
                ci: failingCI, mergeState: .blocked, autoManage: autoManage, responseStyleId: styleId, responseStyleName: styleName ?? "Ask first", note: note,
                activity: F.activity(.review, reviews: 1, comments: 3, handling: handling, styleName: handling == .handed ? styleName : nil)
            )
        }
        let autoMergeOn = F.summary(
            reviewDecision: .reviewRequired, requestedReviewers: ["park-qa"], ci: F.ci(.running, total: 12, passed: 11, running: 1),
            mergeState: .blocked, autoMergeBy: "Jonghakseo"
        )
        let approver = [F.reviewer("kim-reviewer", .approved)]
        let behind = F.summary(
            number: 809, title: "수신함 첨부 보관 위치 변경", reviewDecision: .approved, reviewers: approver,
            ci: F.ci(.passing, total: 12, passed: 12), mergeState: .behind
        )
        let ready = F.summary(
            number: 809, title: "수신함 첨부 보관 위치 변경", headSha: "a1b2c3d4e5f6", reviewDecision: .approved,
            reviewers: [F.reviewer("kim-reviewer", .approved), F.reviewer("lee-lead", .approved)],
            ci: F.ci(.passing, total: 12, passed: 12), mergeState: .clean, mergeMethods: [.merge, .squash, .rebase], deleteBranchOnMerge: true
        )
        let readyWithEvent = F.summary(
            number: 809, title: "수신함 첨부 보관 위치 변경", headSha: "a1b2c3d4e5f6", reviewDecision: .approved,
            reviewers: [F.reviewer("kim-reviewer", .approved), F.reviewer("lee-lead", .approved)],
            ci: F.ci(.passing, total: 12, passed: 12), mergeState: .clean, mergeMethods: [.merge, .squash, .rebase], deleteBranchOnMerge: true,
            activity: F.activity(.comment, actor: "lee-lead", reviews: 0, comments: 2)
        )
        return [
            PopoverScene(name: "12-blocked", summary: blocked, detail: blockedDetail(blocked), alsoEnglish: true),
            PopoverScene(name: "12-blocked-130", summary: blocked, detail: blockedDetail(blocked), fontScale: 1.3, alsoEnglish: true),
            PopoverScene(name: "12b-blocked-scroll", summary: blocked, detail: blockedDetail(blocked), scrollMaxHeight: 260),
            PopoverScene(name: "13-requested", summary: waiting, requestedAgain: ["kim-reviewer", "lee-lead"]),
            // Auto-management on: the style picker under the title (a native pop-up, drawn closed), the chosen style's instruction, and the PR's own note.
            PopoverScene(name: "11-follow-style", summary: F.summary(
                reviewDecision: .reviewRequired, reviewers: reviewers, requestedReviewers: ["park-qa"], unresolved: 2, threadsTotal: 9,
                ci: F.ci(.running, total: 12, passed: 11, running: 1), mergeState: .blocked, autoManage: true
            ), alsoEnglish: true, followSettingsOpen: true),
            PopoverScene(name: "11-follow-style-130", summary: F.summary(
                reviewDecision: .reviewRequired, requestedReviewers: ["park-qa"], ci: F.ci(.running, total: 12, passed: 11, running: 1),
                mergeState: .blocked, autoManage: true
            ), fontScale: 1.3, alsoEnglish: true, followSettingsOpen: true),
            PopoverScene(name: "11b-follow-custom-note", summary: F.summary(
                reviewDecision: .reviewRequired, requestedReviewers: ["park-qa"], ci: F.ci(.running, total: 12, passed: 11, running: 1),
                mergeState: .blocked, autoManage: true, responseStyleId: "style-ci", responseStyleName: "CI만 고치기", note: "e2e 테스트까지 돌려줘"
            ), followSettingsOpen: true),
            PopoverScene(name: "11c-follow-paused", summary: F.summary(
                reviewDecision: .reviewRequired, requestedReviewers: ["park-qa"], ci: F.ci(.running, total: 12, passed: 11, running: 1),
                mergeState: .blocked, autoManage: true, autoManagePaused: true
            )),
            // Auto-management off: the picker and the PR's note are still offered, so the row is as tall as it is while on.
            PopoverScene(name: "11d-follow-off-note", summary: F.summary(
                reviewDecision: .reviewRequired, requestedReviewers: ["park-qa"], ci: F.ci(.running, total: 12, passed: 11, running: 1),
                mergeState: .blocked, autoManage: false, note: "e2e 테스트까지 돌려줘"
            ), alsoEnglish: true, followSettingsOpen: true),
            // The Host refused the last change: one line in the section.
            PopoverScene(name: "11e-follow-failed", summary: F.summary(
                reviewDecision: .reviewRequired, requestedReviewers: ["park-qa"], ci: F.ci(.running, total: 12, passed: 11, running: 1),
                mergeState: .blocked, autoManage: true
            ), autoManageFailure: "There is no response style style-gone.", alsoEnglish: true),
            PopoverScene(name: "13b-auto-merge-on", summary: autoMergeOn),
            PopoverScene(name: "13b-auto-merge-on-130", summary: autoMergeOn, fontScale: 1.3, alsoEnglish: true),
            // The screen's height decides the scrolling part: the parts that do not scroll (header, box, footer) are measured at 130%.
            PopoverScene(
                name: "12c-scroll-cap-event-130", summary: event(handling: .none, autoManage: false), detail: blockedDetail(event(handling: .none, autoManage: false)),
                fontScale: 1.3, screenVisibleHeight: 760
            ),
            // The hand-over is a split button; its menu is native and does not render. The caption says which style it uses.
            PopoverScene(name: "14-event-off", summary: event(handling: .none, autoManage: false), alsoEnglish: true),
            PopoverScene(name: "14-event-off-130", summary: event(handling: .none, autoManage: false), fontScale: 1.3, alsoEnglish: true),
            PopoverScene(name: "14b-event-later", summary: event(handling: .none, autoManage: false), laterAt: F.activity().at, alsoEnglish: true),
            // After 나중에 the button still sends the PR's style: the line under the activity says which, with a custom one by name.
            PopoverScene(name: "14b-event-later-custom", summary: event(handling: .none, autoManage: false, styleId: "style-ci", styleName: "CI만 고치기"), laterAt: F.activity().at, alsoEnglish: true),
            PopoverScene(name: "14b-event-later-130", summary: event(handling: .none, autoManage: false), laterAt: F.activity().at, fontScale: 1.3),
            PopoverScene(name: "14e-event-chosen-style", summary: event(handling: .none, autoManage: false, styleId: "style-ci")),
            // "직접 써서 맡기기…": the box holds a field that starts with the style's own instruction, and one primary button.
            PopoverScene(name: "14f-compose", summary: event(handling: .none, autoManage: false), alsoEnglish: true, composing: true),
            PopoverScene(name: "14f-compose-130", summary: event(handling: .none, autoManage: false), fontScale: 1.3, composing: true),
            PopoverScene(name: "14g-compose-after-later", summary: event(handling: .none, autoManage: false), laterAt: F.activity().at, composing: true),
            PopoverScene(
                name: "14h-compose-note-too-long", summary: event(handling: .none, autoManage: false, note: "e2e 테스트까지 돌려줘"),
                composing: true, composeText: String(repeating: "가", count: 2_001)
            ),
            PopoverScene(name: "14i-compose-note", summary: event(handling: .none, autoManage: false, note: "e2e 테스트까지 돌려줘"), composing: true, composeText: "이번에는 CI 로그만 보고 lint를 고쳐 줘."),
            PopoverScene(name: "14c-event-hand-off-refused", summary: event(handling: .none, autoManage: false), handOffFailure: "The Pickle could not be reached: the Pickle's session did not answer."),
            // The Pickle took the activity (or the user opened it on GitHub) while the hand-off failed: the failure has a box of its own.
            PopoverScene(name: "14d-hand-off-refused-no-activity", summary: ready, handOffFailure: "The Pickle could not be reached: the Pickle's session did not answer."),
            PopoverScene(name: "15-event-ask", summary: event(handling: .asking, autoManage: true)),
            PopoverScene(name: "16-event-act", summary: event(handling: .acting, autoManage: true, styleId: "act")),
            // Any other style than the two built-ins as written is named: "asking" and "acting" would not be true of it.
            PopoverScene(name: "16c-event-handed", summary: event(handling: .handed, autoManage: true, styleId: "style-ci", styleName: "CI만 고치기"), alsoEnglish: true),
            PopoverScene(name: "16b-ci-stopped", summary: F.summary(
                ci: F.ci(.failing, total: 12, passed: 11, failing: 1), mergeState: .blocked, autoManage: true, autoManagePaused: true,
                activity: F.activity(.ci, actor: nil, reviews: 0, ciFailures: 1, failingJob: "lint", ciAttempts: 5)
            )),
            PopoverScene(name: "17-ready", summary: ready),
            PopoverScene(name: "18-confirm", summary: ready, confirm: .merge(.squash, headSha: ready.headSha)),
            // While a question is open the activity box steps aside: one primary on the screen.
            PopoverScene(name: "18b-confirm-hides-event", summary: readyWithEvent, confirm: .merge(.squash, headSha: ready.headSha)),
            PopoverScene(name: "19-behind", summary: behind, alsoEnglish: true),
            PopoverScene(name: "19-behind-130", summary: behind, fontScale: 1.3, alsoEnglish: true),
            PopoverScene(name: "19b-behind-event", summary: F.summary(
                number: 809, title: "수신함 첨부 보관 위치 변경", reviewDecision: .approved, reviewers: approver,
                ci: F.ci(.passing, total: 12, passed: 12), mergeState: .behind,
                activity: F.activity(.review, reviews: 1, comments: 3)
            )),
            PopoverScene(name: "20-failed", summary: ready, action: .failed(.merge, message: "Head branch was modified. Review the changes and try the merge again.")),
            PopoverScene(name: "20b-failed-gh", summary: ready, action: .failed(.merge, message: "GraphQL: Pull request is not mergeable (mergePullRequest)")),
            PopoverScene(name: "21-master-off", summary: blocked, detail: blockedDetail(blocked), watching: false),
            PopoverScene(name: "22-merged", summary: F.summary(
                number: 801, title: "독 레이아웃 이동 기준 정리", state: .merged, reviewDecision: .approved, ci: F.ci(.passing, total: 9, passed: 9),
                followUntil: F.now.addingTimeInterval(14 * 86_400)
            ), alsoEnglish: true),
            // A comment arrived after the merge: it is the user's to hand over, never "곧 알려요".
            PopoverScene(name: "22b-merged-activity", summary: F.summary(
                number: 801, title: "독 레이아웃 이동 기준 정리", state: .merged, reviewDecision: .approved, ci: F.ci(.passing, total: 9, passed: 9),
                autoManage: true, followUntil: F.now.addingTimeInterval(14 * 86_400),
                activity: F.activity(.comment, actor: "kim-reviewer", reviews: 0, comments: 2)
            )),
            // The merge went through; the Host kept the remote branch (a fork here) and says why.
            PopoverScene(name: "22c-merged-branch-kept", summary: F.summary(
                number: 801, title: "독 레이아웃 이동 기준 정리", state: .merged, reviewDecision: .approved, ci: F.ci(.passing, total: 9, passed: 9),
                followUntil: F.now.addingTimeInterval(14 * 86_400)
            ), action: .notice(.merge, message: "The head branch is in a fork.")),
            // Merged or closed: no switch and no picker, one plain line where the section was.
            PopoverScene(name: "22d-closed", summary: F.summary(
                number: 790, title: "Remote 페어링 문구 다듬기", state: .closed, ci: F.ci(.failing, total: 5, passed: 4, failing: 1), followUntil: F.now.addingTimeInterval(14 * 86_400)
            ), alsoEnglish: true),
            PopoverScene(name: "23-unreadable", summary: F.summary(
                number: 809, title: "수신함 첨부 보관 위치 변경", reviewDecision: .changesRequested, unresolved: 2, threadsTotal: 3,
                ci: F.ci(.failing, total: 12, passed: 11, failing: 1), mergeState: .blocked, autoManage: true, unreadable: true
            )),
        ]
    }

    private func popoverView(_ scene: PopoverScene, language: Language) -> some View {
        let presentation = scene.presentation(language: language)
        return PickyGithubPopoverContent(
            summary: scene.summary, presentation: presentation, initialConfirm: scene.confirm,
            initialCompose: scene.composing ? (scene.composeText ?? presentation.chosenStyle.instruction) : nil,
            initialFollowSettingsOpen: scene.followSettingsOpen,
            screenVisibleHeight: scene.screenVisibleHeight, scrollMaxHeight: scene.screenVisibleHeight == nil ? scene.scrollMaxHeight : nil
        )
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2))
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    // MARK: Rendering

    private static func makeSession(id: String) -> PickySessionListViewModel.SessionCard {
        let date = Date(timeIntervalSince1970: 1_775_000_000)
        return PickySessionListViewModel.SessionCard.fromAgentSession(
            PickyAgentSession(
                id: id, title: "결제 캐시 플래그 정리", status: .completed, cwd: "/tmp/picky", createdAt: date, updatedAt: date,
                lastSummary: "Ready", logs: [], tools: [], artifacts: [], changedFiles: [], messages: [], queuedSteers: [], queuedFollowUps: [],
                steeringMode: .oneAtATime, followUpMode: .oneAtATime, activitySummary: .zero, contextUsage: nil, currentAssistantRun: nil,
                pendingExtensionUiRequest: nil, notifyMainOnCompletion: false, notifyMacOSOnCompletion: false
            )
        )
    }

    private func render(_ content: some View, appearance: Appearance, language: Language, fontScale: Double = 1, settles: Bool = false) throws -> Data {
        // The scale is the app's: `PickyHUDTypography` reads it from a static the store sets. A scratch settings file keeps the
        // scale of a scene off the user's real settings, and 100% is put back afterwards.
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("picky-github-gallery-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        let fontStore = PickyAppFontScaleStore(settingsStore: PickySettingsStore(url: scratch.appendingPathComponent("settings.json")))
        fontStore.setScale(fontScale)
        defer {
            fontStore.setScale(1.0)
            try? FileManager.default.removeItem(at: scratch)
        }
        let inset = DS.Spacing.space4
        func root(padding: CGFloat, frame: CGSize?) -> AnyView {
            AnyView(PickyAppFontScaleRoot(store: fontStore) {
                content
                    .environment(\.locale, language.locale)
                    .preferredColorScheme(appearance.colorScheme)
                    .transaction { $0.animation = nil }
                    .fixedSize()
                    .padding(padding)
                    .frame(width: frame?.width, height: frame?.height, alignment: .topLeading)
                    .background(DS.Colors.surface3)
            })
        }
        let measuring = NSHostingView(rootView: root(padding: 0, frame: nil))
        measuring.appearance = NSAppearance(named: appearance.nsAppearance)
        measuring.layoutSubtreeIfNeeded()
        if settles { PickyRenderGalleryRasterizer.settle(measuring) }
        let fitting = measuring.fittingSize
        guard fitting.width > 0, fitting.height > 0 else { throw RenderError.empty }
        let logical = CGSize(width: fitting.width + inset * 2, height: fitting.height + inset * 2)
        let renderSize = CGSize(
            width: (logical.width * Self.renderScale).rounded(.up) / Self.renderScale,
            height: (logical.height * Self.renderScale).rounded(.up) / Self.renderScale
        )
        var bitmap: NSBitmapImageRep?
        NSAppearance(named: appearance.nsAppearance)?.performAsCurrentDrawingAppearance {
            bitmap = PickyRenderGalleryRasterizer.rasterize(
                root(padding: inset, frame: renderSize), logicalSize: renderSize, scale: Self.renderScale, appearance: appearance.nsAppearance,
                settlesLayout: settles
            )
        }
        guard let png = bitmap?.representation(using: .png, properties: [:]) else { throw RenderError.empty }
        return png
    }

    private enum RenderError: Error { case empty }
}
