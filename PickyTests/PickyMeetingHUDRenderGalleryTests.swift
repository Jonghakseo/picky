//
//  PickyMeetingHUDRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the meeting HUD pieces: the dock row in every phase and size, the production rail with
//  the row in both orientations, the meeting card in each phase, the handoff sheet, and the New menu with its meeting
//  entry. The `virtual-*` scenes are the virtual meeting's rows and cards, in the states of the mockup's scenes 20 to 23 and 30 to 34
//  (.agents/skills/picky-swift-ui-mockup/references/virtual-meeting/), to compare against it. Writes PNGs only when `PICKY_MEETING_HUD_GALLERY_OUTPUT` names an output directory, e.g. by
//  `TEST_RUNNER_PICKY_MEETING_HUD_GALLERY_OUTPUT=/private/tmp/meeting-hud xcodebuild test -only-testing:...`.
//  (The other galleries read a request file under the repository; a test host without access to ~/Documents
//  blocks on that read, so this one takes the directory from the environment instead.)
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyMeetingHUDRenderGalleryTests {
    private struct Scene {
        let id: String
        let content: () -> AnyView
    }

    @Test func writesMeetingHUDGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_MEETING_HUD_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in scenes() {
                for dark in [true, false] {
                    let base = scene.content().environment(\.pickyAppFontScale, 1)
                    let fit = NSHostingView(rootView: base.environment(\.colorScheme, dark ? .dark : .light)).fittingSize
                    let canvas = CGSize(width: ceil(fit.width) + 40, height: ceil(fit.height) + 40)
                    let view = base.padding(20).frame(width: canvas.width, height: canvas.height, alignment: .topLeading)
                        .background(dark ? Color(hex: "#0E1013") : Color(hex: "#E9ECF2"))
                        .environment(\.locale, Locale(identifier: "ko"))
                        .environment(\.colorScheme, dark ? .dark : .light)
                        .transaction { $0.animation = nil; $0.disablesAnimations = true }
                    let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                        view, logicalSize: canvas, scale: 2, appearance: dark ? .darkAqua : .aqua))
                    let png = try #require(bitmap.representation(using: .png, properties: [:]))
                    try png.write(to: output.appendingPathComponent("\(scene.id)-\(dark ? "dark" : "light").png"), options: .atomic)
                    #expect(NSImage(data: png) != nil)
                }
            }
        }
    }

    // MARK: Fixtures

    private static let title = "11월 가격 정책 회의"
    private static let start = Date(timeIntervalSince1970: 1_777_777_200)

    private func dockPresentation(_ phase: PickyHUDDockMeetingPhase, title: String = PickyMeetingHUDRenderGalleryTests.title) -> PickyHUDDockMeetingPresentation {
        PickyHUDDockMeetingPresentation(meetingID: "m1", title: title, phase: phase)
    }

    private static let dockPhases: [(String, PickyHUDDockMeetingPhase)] = [
        ("recording", .recording(elapsed: 23 * 60 + 41, lastWords: "가격표에는 20% 기준으로 넣어 주세요")),
        ("listening", .recording(elapsed: 12, lastWords: nil)),
        ("paused", .paused(elapsed: 23 * 60 + 41)),
        ("stalled", .stalled(elapsed: 23 * 60 + 41)),
        ("silent", .silent(elapsed: 23 * 60 + 41)),
        ("handover", .handover(elapsed: 23 * 60 + 41, nextTitle: "디자인 리뷰")),
        ("summarizing", .summarizing),
        ("waiting", .waitingApp),
        ("groq", .groqWait(resumeAt: Date(timeIntervalSince1970: 1_777_784_400))),
        ("ready", .ready(actionCount: 4)),
        ("failed", .failed),
        ("upcoming-briefing", .upcoming(minutes: 10, startsAt: Date(timeIntervalSince1970: 1_777_777_800), briefing: .ready, canRecordNow: true)),
        ("upcoming-briefing-early", .upcoming(minutes: 25, startsAt: Date(timeIntervalSince1970: 1_777_777_800), briefing: .ready, canRecordNow: false)),
        ("upcoming", .upcoming(minutes: 3, startsAt: Date(timeIntervalSince1970: 1_777_777_800), briefing: .off, canRecordNow: true)),
        ("upcoming-offer", .upcoming(minutes: 10, startsAt: Date(timeIntervalSince1970: 1_777_777_800), briefing: .offered, canRecordNow: true)),
        ("upcoming-offer-early", .upcoming(minutes: 15, startsAt: Date(timeIntervalSince1970: 1_777_777_800), briefing: .offered, canRecordNow: false)),
        ("upcoming-preparing", .upcoming(minutes: 9, startsAt: Date(timeIntervalSince1970: 1_777_777_800), briefing: .preparing, canRecordNow: true)),
        ("upcoming-failed", .upcoming(minutes: 6, startsAt: Date(timeIntervalSince1970: 1_777_777_800), briefing: .failed, canRecordNow: true)),
        ("detected-call", .detectedCall(appName: "Zoom")),
    ]

    private func dockStrip(
        metrics: PickyHUDDockMetrics, hover: Bool, phases: [(String, PickyHUDDockMeetingPhase)] = PickyMeetingHUDRenderGalleryTests.dockPhases,
        title: String = PickyMeetingHUDRenderGalleryTests.title
    ) -> some View {
        VStack(spacing: 4) {
            ForEach(Array(phases.enumerated()), id: \.offset) { _, entry in
                PickyHUDDockMeetingRow(presentation: dockPresentation(entry.1, title: title), metrics: metrics)
                    .environment(\.pickyDockMeetingRowRenderHover, hover)
            }
        }
        .environment(\.pickyDockCompactLayout, PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false))
        .padding(6)
        .frame(width: metrics.listWidth + 12)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    private func live(health: PickyMeetingCardHealth = .listening, paused: Bool = false, strayCandidates: [String] = []) -> PickyMeetingCardPhase {
        let lines: [(String, PickyMeetingCardSpeaker, String, Bool, String?)] = [
            ("1", .them, "가격표는 언제쯤 받아 볼 수 있을까요?", true, nil),
            ("2", .me, "가격표는 제가 오늘 오후까지 메일로 보내드릴게요.", true, "마야 님에게 가격표 메일"),
            ("3", .them, "좋아요. 연간 요금 할인은 어떻게 가져가실 건가요?", true, nil),
            ("4", .me, "20%로 생각하고 있는데 재무팀 확인이 남아 있어요.", true, nil),
            ("5", .them, "그럼 가격표에는 20% 기준으로 넣어 주세요.", false, nil),
        ]
        return .live(PickyMeetingCardLive(
            lines: lines.map { PickyMeetingCardLine(id: $0.0, speaker: $0.1, text: $0.2, isFinal: $0.3, actionCandidate: $0.4) },
            isPaused: paused, health: health, strayCandidates: strayCandidates))
    }

    private func card(_ phase: PickyMeetingCardPhase, handover: PickyMeetingCardHandover? = nil) -> PickyMeetingCardView {
        var callbacks = PickyMeetingCardCallbacks()
        callbacks.onSubmitMemo = { _ in }
        callbacks.onAsk = { _ in }
        return PickyMeetingCardView(
            presentation: PickyMeetingCardPresentation(
                meetingID: "m1", title: Self.title, startedAt: Self.start, endedAt: Self.start.addingTimeInterval(42 * 60),
                attendees: ["마야", "하르샤"], elapsed: 23 * 60 + 41, phase: phase, handover: handover),
            callbacks: callbacks)
    }

    /// The card of a planned meeting or a call, which has its own title and no recording times.
    private func preStartCard(_ presentation: PickyMeetingCardPresentation) -> PickyMeetingCardView {
        PickyMeetingCardView(presentation: presentation)
    }

    private static let manyCandidates = [
        "견적서 다시 보내기", "다음 주 화요일까지 일정 공유", "환불 건수 확인", "온보딩 B안 화면 전달", "재무팀에 할인율 문의",
        "경쟁사 요금 페이지 모으기", "계약서 초안 검토", "데모 계정 만들기", "고객 인터뷰 일정 잡기", "PRD를 Notion에 올리기",
        "결제 실패 로그 정리", "출시 공지 초안 쓰기", "번역 요청 보내기", "디자인 리뷰 시간 옮기기", "FAQ 문서 갱신",
        "지표 대시보드 링크 공유", "지원팀에 변경 내용 안내", "테스트 결과 정리", "다음 회의 안건 모으기", "가격표 최종본 확인",
    ]

    private static let briefingPreview = "지난 회의(10월 22일)에서 정한 것:\n- 연간 요금제 할인은 15%\n- 재무팀 확인이 남은 할 일 1개\n오늘 정할 것: 할인율, 출시 시점."

    private static let actions: [PickyMeetingActionRow] = [
        PickyMeetingActionRow(number: 1, title: "가격표 메일 보내기", owner: .other(name: "마야"), state: .open, evidenceMs: 252_000, quote: "가격표는 제가 오늘 오후까지 메일로 보내드릴게요"),
        PickyMeetingActionRow(number: 2, title: "결제 실패 로그에서 환불 건 추리기", owner: .me, state: .open, evidenceMs: 1_060_000, quote: "지난주 환불 몇 건이었는지 먼저 봐야 할 것 같아요"),
        PickyMeetingActionRow(number: 3, title: "대량 내보내기 PRD를 Notion에 정리", owner: .me, state: .open, evidenceMs: 1_865_000, quote: "PRD는 다음 주 화요일까지 노션에 올릴게요"),
        PickyMeetingActionRow(number: 4, title: "연간 요금 할인율, 재무팀과 확인", owner: .unknown, state: .open, evidenceMs: 2_302_000, quote: "할인율은 재무팀이랑 한 번 더 얘기해 볼게요"),
    ]

    private static let edgeActions: [PickyMeetingActionRow] = [
        PickyMeetingActionRow(number: 2, title: "결제 실패 로그에서 환불 건 추리기", owner: .me, state: .handing, evidenceMs: 1_060_000, quote: "지난주 환불 몇 건이었는지"),
        PickyMeetingActionRow(number: 3, title: "대량 내보내기 PRD를 Notion에 정리", owner: .me, state: .failed(reason: "Working folder does not exist: \(NSHomeDirectory())/work/billing"), evidenceMs: 1_865_000, quote: "PRD는 다음 주 화요일까지"),
        PickyMeetingActionRow(number: 5, title: "경쟁사 요금 페이지 캡처 모으기", owner: .me, state: .pickleDeleted, evidenceMs: 1_330_000, quote: "다른 데 요금 페이지도 같이 보면 좋겠어요"),
        PickyMeetingActionRow(number: 6, title: "환불 정책 문서 갱신", owner: .me, state: .running(pickleTitle: "환불 정책"), evidenceMs: 400_000, quote: nil),
        PickyMeetingActionRow(number: 7, title: "PRD 정리", owner: .me, state: .done(pickleTitle: "PRD 정리"), evidenceMs: nil, quote: nil),
    ]

    private static let summary = """
    연간 요금제 할인 폭과 출시 일정을 정했어요. 온보딩은 B안으로 가고, 가격표는 오늘 마야 님에게 보내요.

    **정한 것**
    - 온보딩 화면은 B안으로 확정
    - 연간 요금 할인은 20%로 두고, 재무팀 확인 뒤 최종 결정
    """

    private func handoff(drafts: Bool, checked: Set<Int>? = nil) -> PickyMeetingHandoffSheet {
        let items = (drafts ? [PickyMeetingHandoffItem(number: 1, title: "가격표 메일 보내기", owner: .other(name: "마야"))] : [])
            + [PickyMeetingHandoffItem(number: 2, title: "환불 건 추리기", owner: .me), PickyMeetingHandoffItem(number: 3, title: "PRD 정리", owner: .unknown)]
        return PickyMeetingHandoffSheet(
            presentation: PickyMeetingHandoffPresentation(
                items: items, initiallyChecked: checked ?? Set(items.map(\.number)), initialFolder: "/Users/me/work/billing"),
            onConfirm: { _ in }, onCancel: {})
    }

    // MARK: Virtual meeting fixtures

    private static let virtualTitle = "가격 인상 가설 검증"
    private static let persona = "악마의 대변인"
    private static let virtualElapsed: TimeInterval = 12 * 60 + 41

    private static func talk(_ floor: PickyVirtualMeetingFloor, _ mode: PickyVirtualMeetingMode = .handsFree, words: String? = nil) -> PickyHUDDockMeetingPhase {
        .conversation(elapsed: virtualElapsed, mode: mode, floor: floor, spokenWords: words)
    }

    private static let spokenWords = "인터뷰에 응한 고객은 이미 만족한 고객일 가능성이 높습니다. 응하지 않은 고객은 어떻게 볼 건가요?"

    /// The mockup's scenes 20 to 22, top to bottom.
    private static let virtualDockPhases: [(String, PickyHUDDockMeetingPhase)] = [
        ("listening", talk(.listening)),
        ("speaking", talk(.speaking, words: spokenWords)),
        ("thinking", talk(.thinking)),
        ("waiting-key", talk(.waitingForKey, .pushToTalk)),
        ("paused", talk(.paused(bySilence: false))),
        ("auto-paused", talk(.paused(bySilence: true))),
        ("summarizing", .summarizing),
        ("ready", .ready(actionCount: 2)),
        // Not in the mockup (self-healing cycle 2): the engine getting ready, and a conversation that could not be finished.
        ("preparing", talk(.preparing)),
        ("failed", .conversationFailed),
    ]

    private static let virtualLines: [PickyMeetingCardLine] = [
        PickyMeetingCardLine(id: "1", speaker: .them, text: "가격을 20% 올려도 이탈이 없을 거라고 하셨죠. 근거가 뭔가요?", isFinal: true),
        PickyMeetingCardLine(id: "2", speaker: .me, text: "지난 분기 인터뷰에서 열 명 중 여덟 명이 가격보다 연동 기능을 먼저 꼽았어요.", isFinal: true),
        PickyMeetingCardLine(id: "3", speaker: .them, text: "인터뷰에 응한 고객은 이미 만족한 고객일 가능성이 높습니다. 응하지 않은 고객은 어떻게 볼 건가요?", isFinal: true),
    ]

    private func virtualCard(_ phase: PickyMeetingCardPhase) -> PickyMeetingCardView {
        var callbacks = PickyMeetingCardCallbacks()
        callbacks.onSubmitTyped = { _ in }
        callbacks.onAsk = { _ in }
        return PickyMeetingCardView(
            presentation: PickyMeetingCardPresentation(
                meetingID: "v1", title: Self.virtualTitle, startedAt: Self.start, endedAt: Self.start.addingTimeInterval(20 * 60),
                attendees: [], elapsed: Self.virtualElapsed, phase: phase),
            callbacks: callbacks)
    }

    private func conversation(
        _ floor: PickyVirtualMeetingFloor, _ mode: PickyVirtualMeetingMode = .handsFree, lines: [PickyMeetingCardLine] = PickyMeetingHUDRenderGalleryTests.virtualLines,
        materials: Int = 0, failure: PickyMeetingCardConversationFailure? = nil
    ) -> PickyMeetingCardPhase {
        .conversation(PickyMeetingCardConversation(
            personaName: Self.persona, mode: mode, floor: floor, lines: lines, materialsReading: materials, failure: failure))
    }

    private static let virtualSummary = "가격 20% 인상 가설을 반대 입장에서 따져 봤어요.\n\n- 인터뷰 응답자가 만족 고객에 치우쳤다는 반론에 답하지 못했어요.\n- 해지 설문으로 보완하기로 했어요."
    private static let virtualFeedback = "- **버틴 논점**: 연동 기능이 가격보다 먼저라는 주장은 수치로 받아냈어요.\n- **무너진 논점**: 표본이 치우쳤다는 지적에는 근거가 없었어요.\n- **다음에는**: 반론을 듣고 바로 답하기보다, 어떤 데이터로 확인할지 먼저 말해 보세요."
    private static let virtualActions: [PickyMeetingActionRow] = [
        PickyMeetingActionRow(number: 1, title: "해지 설문에서 가격을 이유로 든 비율 뽑기", owner: .me, state: .open, evidenceMs: 492_000, quote: "그 부분은 해지 설문 데이터를 봐야 할 것 같아요."),
        PickyMeetingActionRow(number: 2, title: "인터뷰에 응하지 않은 고객 10명 추가 섭외", owner: .me, state: .open, evidenceMs: 655_000, quote: nil),
    ]

    /// The mockup's scene 23: the name row above, the meeting's cell at the start of the rail below it.
    private func virtualHorizontalStrip(_ phase: PickyHUDDockMeetingPhase) -> some View {
        let metrics = PickyHUDDockMetrics(preset: .large)
        let side = metrics.horizontalCompactCellSide(fontScale: 1)
        let presentation = dockPresentation(phase, title: Self.virtualTitle)
        let tone = PickyHUDDockMeetingPolicy.content(for: presentation).tone
        return VStack(alignment: .leading, spacing: 6) {
            PickyHUDDockMeetingNameRow(presentation: presentation, metrics: metrics).frame(width: 420, height: metrics.rowActionSide + 4)
            PickyHUDDockMeetingCell(presentation: presentation, side: side)
                .background(RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous).fill(tone.tint.opacity(0.20)))
        }
        .padding(8)
        .frame(width: 436, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    private func newMenu(_ entry: PickyNewMenuMeetingEntry?) -> some View {
        PickyRecentPickleFolderPickerView(
            isPresented: .constant(true), pinnedPickleCwds: ["/Users/me/work/picky"],
            recentPickleCwds: ["/Users/me/work/billing", "/Users/me/work/landing"],
            onCreatePickleInRecentFolder: { _ in }, onChooseFolder: {}, onRemoveRecentPickleFolder: { _ in },
            onPinPickleFolder: { _ in }, onUnpinPickleFolder: { _ in }, onReorderPinnedPickleFolders: { _ in },
            availableSessionsForGroupCreation: [], onCreateGroup: { _, _, _ in },
            meetingEntry: entry)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(DS.Colors.surface1))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    // MARK: Rail

    private final class EmptyArchive: PickySessionArchiveMembership, PickySessionArchiveCommands {
        var archivedSessionIDs: [String] { [] }
        func existingSessionStore(sessionID: String) -> PickySessionStore? { nil }
        func unarchive(sessionID: String) {}
        func deleteArchivedSession(sessionID: String) {}
        func deleteArchivedSession(sessionID: String, onFailure: @escaping @MainActor (Error) -> Void) {}
        func deleteAllArchivedSessions() {}
        func deleteAllArchivedSessions(onFailure: @escaping @MainActor (Error) -> Void) {}
        func stopArchivedAsyncWork(sessionID: String) async throws {}
    }

    private func session(_ id: String, _ title: String, _ status: PickySessionStatus) -> PickyHUDDockSession {
        PickyHUDDockSession(session: PickySessionCard.fromAgentSession(PickyAgentSession(
            id: id, title: title, status: status, cwd: "/fixture", createdAt: Date(timeIntervalSince1970: 1_777_777_777),
            updatedAt: Date(timeIntervalSince1970: 1_777_777_777), lastSummary: "Fixture", logs: [], tools: [], artifacts: [], changedFiles: [])))
    }

    private func rail(side: PickyHUDDockSide, preset: PickyHUDDockSizePreset, phase: PickyHUDDockMeetingPhase, hover: Bool) -> some View {
        let sessions = [session("a", "Sentry 에러 정리", .running), session("b", "PR 4448 리뷰", .waiting_for_input)]
        let layout = PickyDockLayout(entries: sessions.map { .session(id: $0.id) })
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: sessions.map(\.id))
        let expansion = PickyHUDDockExpansionController()
        expansion.update(pointerInside: false, heldOpen: true)
        let archive = EmptyArchive()
        return PickyHUDDockRailView(
            sessions: sessions, baseProjection: projection, layout: layout,
            activeSessionID: nil, openedSessionID: nil, screenContextTargetSessionID: nil, screenContextTargetSticky: false,
            dockSide: side, isCommandShortcutHintVisible: false, pendingDoneFlashSessionIDs: [], unreadSessionIDs: [],
            metrics: PickyHUDDockMetrics(preset: preset), availableRailLength: 800,
            onOpenSession: { _ in }, onToggleScreenContextTarget: { _ in }, onToggleStickyScreenContextTarget: { _ in },
            onCompactSession: { _ in }, onArchiveSession: { _ in }, onStopSession: { _ in }, onCreatePickle: { _ in },
            pinnedPickleCwds: [], recentPickleCwds: [], onCreatePickleInRecentFolder: { _, _, _ in },
            onRemoveRecentPickleFolder: { _ in }, onPinPickleFolder: { _ in }, onUnpinPickleFolder: { _ in },
            onReorderPinnedPickleFolders: { _ in }, onCreateDockGroup: { _, _, _ in "g" }, onRenameDockGroup: { _, _ in },
            onSetDockGroupColor: { _, _ in }, onSetDockGroupCollapsed: { _, _ in }, onRemoveDockGroup: { _, _ in },
            onMoveSessionInDock: { _, _ in }, onMoveDockGroup: { _, _ in }, onDockHoverChanged: { _ in },
            onAddSlotExpandedChanged: { _ in }, onDoneFlashConsumed: { _ in }, onDockHandleDragChanged: { _ in },
            onDockHandleDragEnded: {}, onDockHandleDoubleClick: {},
            archiveAccess: PickyHUDArchivedSessionAccess(membership: archive, commands: archive),
            expansion: expansion
        )
        .environment(\.pickyDockMeeting, dockPresentation(phase))
        .environment(\.pickyDockMeetingRowRenderHover, hover)
    }

    private func scenes() -> [Scene] {
        var scenes: [Scene] = []
        for preset in PickyHUDDockSizePreset.allCases {
            let metrics = PickyHUDDockMetrics(preset: preset)
            scenes.append(Scene(id: "dock-rows-\(preset.rawValue)") {
                AnyView(HStack(alignment: .top, spacing: 24) {
                    dockStrip(metrics: metrics, hover: false)
                    dockStrip(metrics: metrics, hover: true)
                })
            })
        }
        scenes.append(Scene(id: "rail-vertical-large") {
            AnyView(HStack(alignment: .top, spacing: 24) {
                rail(side: .right, preset: .large, phase: .recording(elapsed: 1421, lastWords: "가격표에는 20% 기준으로 넣어 주세요"), hover: false)
                rail(side: .right, preset: .large, phase: .stalled(elapsed: 1421), hover: true)
            })
        })
        scenes.append(Scene(id: "rail-vertical-small") {
            AnyView(rail(side: .right, preset: .small, phase: .recording(elapsed: 1421, lastWords: "가격표에는 20% 기준으로"), hover: false))
        })
        scenes.append(Scene(id: "rail-horizontal-large") {
            AnyView(rail(side: .bottom, preset: .large, phase: .recording(elapsed: 1421, lastWords: "가격표에는 20% 기준으로"), hover: false))
        })
        // The recording's row while the next meeting's time came: resting and with the pointer over its buttons.
        let handoverPhase = PickyHUDDockMeetingPhase.handover(elapsed: 1421, nextTitle: "디자인 리뷰")
        for preset in [PickyHUDDockSizePreset.large, .small] {
            scenes.append(Scene(id: "rail-handover-\(preset.rawValue)") {
                AnyView(HStack(alignment: .top, spacing: 24) {
                    rail(side: .right, preset: preset, phase: handoverPhase, hover: false)
                    rail(side: .right, preset: preset, phase: handoverPhase, hover: true)
                })
            })
        }
        scenes.append(Scene(id: "rail-horizontal-handover") {
            AnyView(rail(side: .bottom, preset: .large, phase: handoverPhase, hover: false))
        })
        scenes.append(Scene(id: "name-row-handover") {
            let presentation = dockPresentation(handoverPhase)
            return AnyView(VStack(alignment: .leading, spacing: 12) {
                PickyHUDDockMeetingNameRow(presentation: presentation, metrics: PickyHUDDockMetrics(preset: .large))
                    .frame(width: 400)
                PickyHUDDockMeetingNameRow(presentation: dockPresentation(.ready(actionCount: 4)), metrics: PickyHUDDockMetrics(preset: .large))
                    .frame(width: 400)
            }.padding(12))
        })
        // The three label steps of the buttons at the label lane's widths (S 67pt, M 122pt, L 154pt), each phase that has two.
        scenes.append(Scene(id: "dock-button-steps") {
            let phases: [(String, PickyHUDDockMeetingPhase)] = [
                ("handover", handoverPhase),
                ("upcoming-briefing", .upcoming(minutes: 10, startsAt: Self.start, briefing: .ready, canRecordNow: true)),
                ("upcoming", .upcoming(minutes: 3, startsAt: Self.start, briefing: .off, canRecordNow: true)),
                ("call", .detectedCall(appName: "Zoom")),
            ]
            return AnyView(VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(phases.enumerated()), id: \.offset) { _, entry in
                    let presentation = dockPresentation(entry.1)
                    let content = PickyHUDDockMeetingPolicy.content(for: presentation)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: entry.0).pickyFont(size: 11, weight: .semibold).foregroundStyle(DS.Colors.textPrimary)
                        ForEach([PickyHUDDockSizePreset.small, .medium, .large], id: \.self) { preset in
                            let metrics = PickyHUDDockMetrics(preset: preset)
                            let layout = PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false)
                            let lane = metrics.listWidth - layout.iconColumnWidth
                                - layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding) - layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding)
                            HStack(spacing: 8) {
                                Text(verbatim: "\(preset.rawValue) \(Int(lane))pt").pickyFont(size: 11).foregroundStyle(DS.Colors.textSecondary)
                                    .frame(width: 70, alignment: .leading)
                                PickyHUDDockMeetingButtons(presentation: presentation, content: content, height: metrics.rowActionSide + 4, fills: true)
                                    .frame(width: lane, alignment: .leading)
                                    .background(RoundedRectangle(cornerRadius: 4).fill(DS.Colors.accent.opacity(0.10)))
                            }
                        }
                    }
                }
            }.padding(16).background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(DS.Colors.surface1)))
        })
        scenes.append(Scene(id: "card-live") { AnyView(card(live())) })
        scenes.append(Scene(id: "card-live-handover") {
            AnyView(card(live(), handover: PickyMeetingCardHandover(nextMeetingID: "m2", nextTitle: "디자인 리뷰")))
        })
        scenes.append(Scene(id: "card-upcoming") {
            let start = Self.start.addingTimeInterval(3_600)
            return AnyView(preStartCard(PickyMeetingCardPresentation(
                meetingID: "m2", title: "디자인 리뷰", startedAt: nil, endedAt: nil, attendees: ["마야", "하르샤"], elapsed: 0,
                phase: .upcoming(PickyMeetingCardUpcoming(
                    startsAt: start, minutes: 10, briefing: .ready, briefingPreview: Self.briefingPreview, canRecordNow: true, autoRecord: false)))))
        })
        scenes.append(Scene(id: "card-upcoming-early") {
            let start = Self.start.addingTimeInterval(3_600)
            return AnyView(preStartCard(PickyMeetingCardPresentation(
                meetingID: "m2", title: "디자인 리뷰", startedAt: nil, endedAt: nil, attendees: ["마야", "하르샤"], elapsed: 0,
                phase: .upcoming(PickyMeetingCardUpcoming(startsAt: start, minutes: 30, briefing: .offered, canRecordNow: false, autoRecord: true)))))
        })
        for (name, briefing, minutes) in [("offer", PickyMeetingBriefingStatus.offered, 10), ("preparing", .preparing, 9), ("failed", .failed, 6)] {
            scenes.append(Scene(id: "card-upcoming-\(name)") {
                let start = Self.start.addingTimeInterval(3_600)
                return AnyView(preStartCard(PickyMeetingCardPresentation(
                    meetingID: "m2", title: "디자인 리뷰", startedAt: nil, endedAt: nil, attendees: ["마야", "하르샤"], elapsed: 0,
                    phase: .upcoming(PickyMeetingCardUpcoming(startsAt: start, minutes: minutes, briefing: briefing, canRecordNow: true, autoRecord: false)))))
            })
        }
        scenes.append(Scene(id: "card-call") {
            AnyView(preStartCard(PickyMeetingPresentationBuilder.callCard(for: PickyDetectedCall(id: "zoom", appName: "Zoom", bundleID: "us.zoom.xos"))))
        })
        scenes.append(Scene(id: "card-live-stray") { AnyView(card(live(strayCandidates: ["견적서 다시 보내기", "다음 주 화요일까지 일정 공유"]))) })
        // An hour of promises (the Host keeps twenty): the lines, the buttons, and the memo field stay on the card.
        scenes.append(Scene(id: "card-live-stray-many") { AnyView(card(live(strayCandidates: Self.manyCandidates))) })
        scenes.append(Scene(id: "card-live-warning") { AnyView(card(live(health: .stalled, paused: false))) })
        scenes.append(Scene(id: "card-live-unavailable") { AnyView(card(.liveUnavailable(isPaused: false, health: .listening))) })
        scenes.append(Scene(id: "card-summarizing") {
            AnyView(card(.summarizing(PickyMeetingSummarizingProgress(
                savedMinutes: 42, transcriber: .groq, stage: .transcribing, groqStartedAt: Date(timeIntervalSinceNow: -5)))))
        })
        // Past the 30 seconds: the way around Groq is offered.
        scenes.append(Scene(id: "card-summarizing-slow") {
            AnyView(card(.summarizing(PickyMeetingSummarizingProgress(
                savedMinutes: 42, transcriber: .groq, stage: .transcribing, groqStartedAt: Date(timeIntervalSinceNow: -45)))))
        })
        scenes.append(Scene(id: "card-groq-wait") {
            AnyView(card(.groqBudgetWait(PickyMeetingGroqWaitProgress(
                savedMinutes: 88, doneMinutes: 80, remainingMinutes: 8, resumeAt: Date(timeIntervalSince1970: 1_777_784_400)))))
        })
        scenes.append(Scene(id: "card-done") {
            AnyView(card(.done(PickyMeetingCardDone(summaryMarkdown: Self.summary, actions: Self.actions))))
        })
        scenes.append(Scene(id: "card-done-edges") {
            AnyView(card(.done(PickyMeetingCardDone(summaryMarkdown: Self.summary, actions: Self.edgeActions))))
        })
        scenes.append(Scene(id: "handoff") {
            AnyView(HStack(alignment: .top, spacing: 24) { handoff(drafts: true); handoff(drafts: false) })
        })
        scenes.append(Scene(id: "handoff-none") { AnyView(handoff(drafts: true, checked: [])) })
        scenes.append(Scene(id: "card-done-all-handed") {
            AnyView(card(.done(PickyMeetingCardDone(summaryMarkdown: Self.summary, actions: [
                PickyMeetingActionRow(number: 1, title: "환불 정책 문서 갱신", owner: .me, state: .running(pickleTitle: "환불 정책"), evidenceMs: 400_000, quote: nil),
                PickyMeetingActionRow(number: 2, title: "경쟁사 요금표 정리", owner: .me, state: .running(pickleTitle: "요금표"), evidenceMs: 560_000, quote: nil),
                PickyMeetingActionRow(number: 3, title: "PRD 정리", owner: .me, state: .done(pickleTitle: "PRD 정리"), evidenceMs: nil, quote: nil),
                PickyMeetingActionRow(number: 4, title: "재무팀과 확인", owner: .me, state: .doneWithoutPickle, evidenceMs: nil, quote: nil),
            ]))))
        })
        appendVirtualScenes(to: &scenes)
        scenes.append(Scene(id: "new-menu") {
            AnyView(HStack(alignment: .top, spacing: 24) {
                newMenu(nil)
                newMenu(PickyNewMenuMeetingEntry(state: .idle))
                newMenu(PickyNewMenuMeetingEntry(state: .recording(elapsed: 23 * 60 + 41)))
            })
        })
        return scenes
    }

    private func appendVirtualScenes(to scenes: inout [Scene]) {
        for preset in PickyHUDDockSizePreset.allCases {
            let metrics = PickyHUDDockMetrics(preset: preset)
            scenes.append(Scene(id: "virtual-dock-rows-\(preset.rawValue)") {
                AnyView(HStack(alignment: .top, spacing: 24) {
                    dockStrip(metrics: metrics, hover: false, phases: Self.virtualDockPhases, title: Self.virtualTitle)
                    dockStrip(metrics: metrics, hover: true, phases: Self.virtualDockPhases, title: Self.virtualTitle)
                })
            })
        }
        scenes.append(Scene(id: "virtual-dock-horizontal") {
            let phases: [PickyHUDDockMeetingPhase] = [
                Self.talk(.listening), Self.talk(.speaking, words: Self.spokenWords), Self.talk(.waitingForKey, .pushToTalk),
                Self.talk(.paused(bySilence: false)), Self.talk(.paused(bySilence: true)), .ready(actionCount: 2),
            ]
            return AnyView(VStack(alignment: .leading, spacing: 16) {
                ForEach(Array(phases.enumerated()), id: \.offset) { _, phase in virtualHorizontalStrip(phase) }
            })
        })
        // The production rails, so the reserved length is checked by eye too: the paused-by-itself row is two lines at S.
        scenes.append(Scene(id: "virtual-rail-vertical-small") {
            AnyView(HStack(alignment: .top, spacing: 24) {
                rail(side: .right, preset: .small, phase: Self.talk(.paused(bySilence: true)), hover: false)
                rail(side: .right, preset: .small, phase: Self.talk(.listening), hover: true)
            })
        })
        scenes.append(Scene(id: "virtual-rail-horizontal-large") {
            AnyView(rail(side: .bottom, preset: .large, phase: Self.talk(.speaking, words: Self.spokenWords), hover: false))
        })
        let typing = PickyMeetingCardLine(id: "4", speaker: .me, text: "그 부분은 해지 설문 데이터를", isFinal: false)
        scenes.append(Scene(id: "virtual-card-listening") { AnyView(virtualCard(conversation(.listening, lines: Self.virtualLines + [typing]))) })
        scenes.append(Scene(id: "virtual-card-speaking") { AnyView(virtualCard(conversation(.speaking))) })
        scenes.append(Scene(id: "virtual-card-start") {
            AnyView(virtualCard(conversation(.waitingForKey, .pushToTalk, lines: Array(Self.virtualLines.prefix(1)), materials: 2)))
        })
        scenes.append(Scene(id: "virtual-card-auto-paused") { AnyView(virtualCard(conversation(.paused(bySilence: true)))) })
        // Sized as the card panel sizes it (`fixedSize` vertically): the notes' scroll view takes its content's height, not its 480pt cap.
        scenes.append(Scene(id: "virtual-card-finished") {
            AnyView(virtualCard(.done(PickyMeetingCardDone(
                summaryMarkdown: Self.virtualSummary, actions: Self.virtualActions,
                virtual: PickyMeetingCardVirtualDone(personaName: Self.persona, minutes: 18, feedbackMarkdown: Self.virtualFeedback))))
                .fixedSize(horizontal: false, vertical: true))
        })
        // Not in the mockup: a persona name longer than the speaker column, which is cut there.
        scenes.append(Scene(id: "virtual-card-long-name") {
            AnyView(virtualCard(.conversation(PickyMeetingCardConversation(
                personaName: "시리즈 B 리드 투자자 (매우 깐깐함)", mode: .handsFree, floor: .listening, lines: Self.virtualLines))))
        })
        // Not in the mockup: the answer failed, and the status line asks the user to say it again.
        scenes.append(Scene(id: "virtual-card-reply-failed") {
            AnyView(virtualCard(conversation(.waitingForKey, .pushToTalk, failure: .reply)))
        })
        // Not in the mockup: the answer came and no voice could play it.
        scenes.append(Scene(id: "virtual-card-voice-failed") {
            AnyView(virtualCard(conversation(.listening, failure: .voice)))
        })
        // Not in the mockup: the user ended the conversation without a word, and "이어서 대화" was pressed and waits for the Host.
        scenes.append(Scene(id: "virtual-card-finished-no-notes") {
            AnyView(virtualCard(.done(PickyMeetingCardDone(
                summaryMarkdown: "", actions: [],
                virtual: PickyMeetingCardVirtualDone(personaName: Self.persona, minutes: 1, feedbackMarkdown: nil, hasNotes: false, isContinuing: true))))
                .fixedSize(horizontal: false, vertical: true))
        })
        // Not in the mockup: the Host started the conversation and the engine is still getting ready (no lines, no field yet).
        scenes.append(Scene(id: "virtual-card-preparing") {
            AnyView(virtualCard(conversation(.preparing, lines: [])))
        })
    }
}
