//
//  PickyMeetingHubRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the production meeting detail pane (`PickyHubMeetingDetailView`) and the import sheet, at the width the pane
//  has in a 1020pt and a 760pt Hub window: the transcript tab of a meeting over an hour long (the time column, long lines, the
//  player with its search marks), the notes tab with memos and the ask field, the info tab with its event, and the import sheet for
//  a recording and for a text file. Writes PNGs only when `PICKY_MEETING_HUB_GALLERY_OUTPUT` names an output directory, e.g. by
//  `TEST_RUNNER_PICKY_MEETING_HUB_GALLERY_OUTPUT=/private/tmp/meeting-hub xcodebuild test -only-testing:...`.
//

import AppKit
import AVFoundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyMeetingHubRenderGalleryTests {
    /// The detail pane of the meetings page: the viewport (window minus the 190pt sidebar), the page's 30pt margins, the list, and its divider.
    private static let panes: [(name: String, window: CGFloat, list: CGFloat, compact: Bool)] = [
        ("1020", 1020, 280, false),
        ("760", 760, 220, true),
    ]

    private static func paneWidth(_ pane: (name: String, window: CGFloat, list: CGFloat, compact: Bool)) -> CGFloat {
        pane.window - PickyHubTheme.Layout.sidebarWidth - PickyHubTheme.Layout.contentHorizontalPadding * 2 - pane.list - 1
    }

    // MARK: Fixture

    private static let start = Date(timeIntervalSince1970: 1_777_777_200)
    private static let durationMs = 4_085_000 // 1:08:05

    private func segments() -> [PickyMeetingSegment] {
        let lines: [(Int, PickyMeetingSpeaker?, String)] = [
            (4_000, .them, "안녕하세요, 오늘은 연간 요금제 가격 얘기부터 할게요."),
            (252_000, .me, "가격표는 제가 오늘 오후까지 메일로 보내드릴게요."),
            (790_000, .them, "할인율은 20%로 가면 어떨까요? 이전 분기에는 15%였는데 경쟁사가 18%까지 내려서 우리도 맞춰야 한다고 생각해요. 대신 연간 결제에만 적용하고 월간 결제는 그대로 두는 걸로요."),
            (1_920_000, .them, "자료는 https://example.com/pricing/2026/annual-plan/discount-policy/final-review-draft-v3 에 올려 뒀어요."),
            (3_593_000, .me, "가격 얘기는 여기까지 하고 출시 일정으로 넘어갈게요."),
            (3_604_000, .them, "출시는 12월 첫째 주로 잡았어요."),
            (3_715_000, .me, "그러면 온보딩 화면은 B안으로 가는 걸로 정리할게요."),
            (3_900_000, nil, "자막 한 줄 (화자를 알 수 없어요)"),
            (4_070_000, .them, "고생하셨어요, 오늘은 여기서 마칠게요."),
        ]
        return lines.enumerated().map { index, entry in
            PickyMeetingSegment(
                startMs: entry.0, endMs: min(Self.durationMs, entry.0 + 9_000), speaker: entry.1, text: entry.2,
                suspect: index == 7 ? true : nil)
        }
    }

    private func summary(textOnly: Bool = false) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: "meeting-1", title: "11월 가격 정책 회의", source: textOnly ? .imported : .recorded, status: .ready,
            startedAt: Self.start, endedAt: Self.start.addingTimeInterval(Double(Self.durationMs) / 1_000), durationMs: Self.durationMs,
            event: PickyMeetingCalendarEvent(
                title: "11월 가격 정책 회의", start: Self.start, end: Self.start.addingTimeInterval(4_500),
                attendees: [PickyMeetingAttendee(name: "마야", email: "maya@example.com"), PickyMeetingAttendee(name: "하르샤")], origin: .google, ref: "google:abc"),
            visibleRunId: "run-1", transcriber: textOnly ? PickyMeetingTranscriber.file : PickyMeetingTranscriber.groqTurbo, textOnly: textOnly ? true : nil,
            actionCounts: PickyMeetingActionCounts(total: 2, open: 1, handing: 0, running: 0, done: 1), bytes: 34_603_008,
            createdAt: Self.start, updatedAt: Self.start)
    }

    private func detail(textOnly: Bool, audioPath: String?) -> PickyMeetingDetail {
        let summary = summary(textOnly: textOnly)
        return PickyMeetingDetail(
            summary: summary,
            audio: audioPath.map { [PickyMeetingAudioFile(role: .system, path: $0, bytes: 1_000, durationMs: Self.durationMs)] } ?? [],
            folder: "/tmp/meeting-1",
            notes: PickyMeetingNotes(
                summary: "연간 요금제 할인 폭과 출시 일정을 정했어요.\n\n- 할인율은 연간 결제에만 20%\n- 출시는 12월 첫째 주",
                decisions: ["온보딩 화면은 B안"], runId: "run-1", createdAt: Self.start),
            actions: [
                PickyMeetingAction(meetingId: "meeting-1", number: 1, title: "마야 님에게 가격표 메일", kind: .draft, status: .open, evidenceMs: 3_715_000, quote: "가격표는 제가 오늘 오후까지 메일로 보내드릴게요.", updatedAt: Self.start),
                PickyMeetingAction(meetingId: "meeting-1", number: 2, title: "환불 정책 문서 갱신", kind: .pickle, status: .done, evidenceMs: 790_000, updatedAt: Self.start),
            ],
            runs: [PickyMeetingTranscriptRun(id: "run-1", meetingId: "meeting-1", transcriber: textOnly ? PickyMeetingTranscriber.file : PickyMeetingTranscriber.groqTurbo, state: .done, createdAt: Self.start, finishedAt: Self.start)],
            memos: [
                PickyMeetingMemo(id: "memo-1", text: "견적서에 부가세 표시 확인", atMs: 252_000, createdAt: Self.start),
                PickyMeetingMemo(id: "memo-2", text: "끝나고 쓴 메모: 마야 님 일정 확인", createdAt: Self.start),
            ])
    }

    /// A silent file as long as the meeting, so the player has the meeting's real duration.
    private func silentAudio(in directory: URL) throws -> String {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("system.caf")
        let rate = 8_000.0
        let format = try #require(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true))
        let file = try AVAudioFile(forWriting: url, settings: format.settings, commonFormat: .pcmFormatInt16, interleaved: true)
        let frames = AVAudioFrameCount(rate * Double(Self.durationMs) / 1_000)
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
        buffer.frameLength = frames
        try file.write(from: buffer)
        return url.path
    }

    private func actions(_ lines: [PickyMeetingSegment]) -> PickyHubMeetingDetailView.Actions {
        .init(
            retry: { _ in }, setActionDone: { _, _ in }, handOff: { _, _ in }, openPickle: { _ in }, canOpenPickle: { _ in false },
            loadTranscript: { _ in lines }, retranscribe: { _ in }, useTranscript: { _ in }, deleteMeeting: {}, deleteAudio: {},
            addMemo: { _ in }, removeMemo: { _ in }, ask: { _ in true }, editEvent: {}, unlinkEvent: {})
    }

    private func pane(
        _ tab: PickyHubMeetingDetailTab, _ spec: (name: String, window: CGFloat, list: CGFloat, compact: Bool),
        textOnly: Bool = false, audioPath: String?, focus: PickyHubMeetingTranscriptFocus? = nil, height: CGFloat = 560
    ) -> some View {
        PickyHubMeetingDetailView(
            summary: summary(textOnly: textOnly), detail: detail(textOnly: textOnly, audioPath: audioPath),
            tab: .constant(tab), transcriptFocus: .constant(focus), isCompact: spec.compact, busy: [], actions: actions(segments()))
            .frame(width: Self.paneWidth(spec), height: height, alignment: .topLeading)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
    }

    private func write(_ content: some View, name: String, size: CGSize, dark: Bool, to output: URL) throws {
        let view = content
            .environment(\.pickyAppFontScale, 1)
            .padding(20)
            .frame(width: size.width + 40, height: size.height + 40, alignment: .topLeading)
            .background(PickyHubTheme.Colors.canvas)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, dark ? .dark : .light)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let logical = CGSize(width: size.width + 40, height: size.height + 40)
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
            view, logicalSize: logical, scale: 2, appearance: dark ? .darkAqua : .aqua, settlesLayout: true))
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"), options: .atomic)
        #expect(NSImage(data: png) != nil)
    }

    @Test func writesMeetingHubGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_MEETING_HUB_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let audioDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingHubGallery-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: audioDirectory) }
        let audio = try silentAudio(in: audioDirectory)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in Self.panes {
                let size = CGSize(width: Self.paneWidth(spec), height: 560)
                let find = PickyHubMeetingTranscriptFocus(runID: "run-1", startMs: 3_593_000, query: "가격")
                for dark in [false, true] {
                    try write(pane(.transcript, spec, audioPath: audio), name: "transcript-\(spec.name)", size: size, dark: dark, to: output)
                }
                try write(pane(.transcript, spec, audioPath: audio, focus: find), name: "transcript-find-\(spec.name)", size: size, dark: false, to: output)
                try write(pane(.transcript, spec, textOnly: true, audioPath: nil), name: "transcript-text-\(spec.name)", size: size, dark: false, to: output)
                try write(pane(.notes, spec, audioPath: audio), name: "notes-\(spec.name)", size: size, dark: false, to: output)
                // Scrolled content below the fold: the memos and their composer, in a pane tall enough to show them.
                try write(pane(.notes, spec, audioPath: audio, height: 900), name: "notes-tall-\(spec.name)", size: CGSize(width: size.width, height: 900), dark: false, to: output)
                try write(pane(.info, spec, audioPath: audio), name: "info-\(spec.name)", size: size, dark: false, to: output)
            }
            let sheetFile = PickyHubMeetingImportFile(url: URL(fileURLWithPath: "/Users/me/음성 261103_170212.m4a"), bytes: 44_040_192, durationMs: 2_640_000, recordedAt: Self.start)
            let textFile = PickyHubMeetingImportFile(url: URL(fileURLWithPath: "/Users/me/현장 미팅 회의록.vtt"), bytes: 42_000, durationMs: nil, recordedAt: nil)
            let planned = PickyMeetingSummary(
                id: "planned-1", title: "현장 미팅", source: .planned, status: .planned,
                event: PickyMeetingCalendarEvent(title: "현장 미팅", start: Self.start, end: Self.start.addingTimeInterval(3_600), attendees: [PickyMeetingAttendee(name: "마야"), PickyMeetingAttendee(name: "하르샤"), PickyMeetingAttendee(name: "바비")]),
                createdAt: Self.start)
            for (name, file, suggestions) in [("import-audio", sheetFile, [planned]), ("import-text", textFile, [])] {
                let sheet = PickyHubMeetingImportSheet(
                    file: file, suggestions: suggestions, initialTranscriber: PickyMeetingTranscriber.groqTurbo, onCancel: {}, onImport: { _ in })
                    .frame(width: 440)
                    .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.modal, shadow: true)
                let fit = NSHostingView(rootView: sheet).fittingSize
                try write(sheet, name: name, size: CGSize(width: 440, height: ceil(fit.height)), dark: false, to: output)
            }
            let editor = PickyHubMeetingEventEditor(
                draft: PickyHubMeetingsPresentation.EventDraft(event: summary().event, fallbackStart: Self.start), isEditing: true, onCancel: {}, onSave: { _ in })
                .frame(width: 440)
                .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.modal, shadow: true)
            let editorFit = NSHostingView(rootView: editor).fittingSize
            try write(editor, name: "event-editor", size: CGSize(width: 440, height: ceil(editorFit.height)), dark: false, to: output)
        }
    }

    // MARK: Step 2: mailbox posts of a meeting, planned meetings, the helpers card

    private func inboxDetail(briefing: Bool, width: CGFloat) -> some View {
        let source = PickyInboxSource(kind: .meeting, label: "11월 가격 정책 회의", meetingId: "meeting-1")
        let item = PickyInboxItemSummary(
            id: briefing ? "brief" : "notes", title: briefing ? "11월 가격 정책 회의 브리핑" : "11월 가격 정책 회의 정리: 할 일 4개", source: source, state: .new,
            createdAt: Self.start, deliveredAt: Self.start)
        let body = briefing
            ? "지난 회의(10월 22일)에서 정한 것:\n\n- 연간 요금제 할인은 15%\n- 재무팀 확인이 남은 할 일 1개\n\n오늘 정할 것: 할인율, 출시 시점."
            : "연간 요금제 할인 폭과 출시 일정을 정했어요.\n\n- 할인율은 연간 결제에만 20%\n- 출시는 12월 첫째 주"
        let handed: [PickyMeetingAction] = [
            PickyMeetingAction(meetingId: "meeting-1", number: 1, title: "마야 님에게 가격표 메일", kind: .draft, status: .open, evidenceMs: 252_000, quote: "가격표는 제가 오늘 오후까지 메일로 보내드릴게요.", updatedAt: Self.start),
            PickyMeetingAction(meetingId: "meeting-1", number: 2, title: "환불 정책 문서 갱신", kind: .pickle, status: .running, pickleSessionId: "pickle-1", updatedAt: Self.start),
            PickyMeetingAction(meetingId: "meeting-1", number: 3, title: "경쟁사 가격 다시 조사", kind: .pickle, status: .done, pickleSessionId: "pickle-2", updatedAt: Self.start),
        ]
        let post = PickyHubInboxMeetingPost(
            kind: briefing ? .briefing : .summary, meetingStatus: briefing ? .planned : .ready, autoRecord: false, actions: briefing ? [] : handed,
            canOpenPickle: { _ in true }, setActionDone: { _, _ in }, handOff: { _, _ in }, openPickle: { _ in }, setAutoRecord: { _ in })
        let meeting = PickyMeetingSummary(
            id: "meeting-1", title: "11월 가격 정책 회의", source: briefing ? .planned : .recorded, status: briefing ? .planned : .ready,
            durationMs: briefing ? nil : 42 * 60_000, event: PickyMeetingCalendarEvent(title: "11월 가격 정책 회의", start: Self.start), briefingItemId: briefing ? "brief" : nil, createdAt: Self.start)
        return PickyHubInboxDetail(
            item: item, topicItems: [item], content: PickyInboxItem(summary: item, body: body),
            sourceLabel: PickyHubInboxPresentation.meetingSourceLabel(item: item, meeting: meeting), continueTarget: "Picky", canOpenSource: true, meetingPost: post,
            draft: .constant(""), isSending: false, sendFailed: false, isCompact: false,
            actions: .init(markDone: {}, markPending: {}, remind: { _ in }, receiveNow: {}, openSource: {}, copyLink: {}, delete: {}, send: {}, openItem: { _ in }))
            .frame(width: width, height: 620, alignment: .topLeading)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
    }

    @Test func writesMeetingStepTwoHubGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_MEETING_HUB_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let spec = Self.panes[0]
            let width = PickyHubTheme.Layout.sidebarWidth * 0 + spec.window - PickyHubTheme.Layout.sidebarWidth - PickyHubTheme.Layout.contentHorizontalPadding * 2 - 290 - 1
            for dark in [false, true] {
                try write(inboxDetail(briefing: false, width: width), name: "inbox-meeting-summary", size: CGSize(width: width, height: 620), dark: dark, to: output)
                try write(inboxDetail(briefing: true, width: width), name: "inbox-meeting-briefing", size: CGSize(width: width, height: 620), dark: dark, to: output)
            }

            let soon = Self.start.addingTimeInterval(3_600)
            func planned(_ id: String, _ title: String, _ start: Date, briefing: String?, auto: Bool) -> PickyMeetingSummary {
                PickyMeetingSummary(
                    id: id, title: title, source: .planned, status: .planned, event: PickyMeetingCalendarEvent(title: title, start: start, end: start.addingTimeInterval(3_600)),
                    autoRecord: auto, briefingItemId: briefing, createdAt: Self.start)
            }
            let list = [
                planned("p1", "디자인 리뷰", soon, briefing: "b1", auto: true),
                planned("p2", "주간 1:1", soon.addingTimeInterval(86_400), briefing: "b2", auto: false),
                planned("p3", "채용 면접", soon.addingTimeInterval(90_000), briefing: nil, auto: false),
                summary(),
            ]
            let listView = PickyHubMeetingsList(
                meetings: list, selectedID: "p1", searchText: .constant(""), searchPhase: .idle, onSelect: { _ in }, onOpenHit: { _ in },
                briefingStates: ["p1": .arrived, "p2": .scheduled], onSetAutoRecord: { _, _ in })
                .frame(width: 280, height: 300, alignment: .topLeading)
                .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            try write(listView, name: "list-upcoming", size: CGSize(width: 280, height: 300), dark: false, to: output)

            let paneWidth = Self.paneWidth(spec)
            let plannedPane = PickyHubMeetingDetailView(
                summary: list[0], detail: nil, tab: .constant(.notes), transcriptFocus: .constant(nil), isCompact: false, busy: [],
                briefing: .arrived, actions: actions([]))
                .frame(width: paneWidth, height: 360, alignment: .topLeading)
                .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            try write(plannedPane, name: "planned-detail", size: CGSize(width: paneWidth, height: 360), dark: false, to: output)

            let store = PickyMeetingStore(environment: .inert)
            store.apply(PickyMeetingsSnapshot(revision: 1, meetings: [], settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple, briefingLeadMinutes: 10)))
            let card = PickyHubMeetingAutomationSettingsCard(store: store).frame(width: 620)
            let fit = NSHostingView(rootView: card).fittingSize
            try write(card, name: "settings-helpers", size: CGSize(width: 620, height: ceil(fit.height)), dark: false, to: output)
        }
    }
}
