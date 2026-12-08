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

    /// The same meeting as the diarizer would hear it: three voices instead of the two tracks.
    private func diarizedSegments() -> [PickyMeetingSegment] {
        let voices = [1, 2, 3, 1, 2, 3, 1]
        return segments().prefix(voices.count).enumerated().map { index, segment in
            PickyMeetingSegment(startMs: segment.startMs, endMs: segment.endMs, voice: voices[index], text: segment.text)
        }
    }

    /// Every state an action row can be in, for the Hub's rows (the card shows the same ones in its own gallery).
    private func everyActionState() -> [PickyMeetingAction] {
        func make(_ number: Int, _ title: String, _ owner: PickyMeetingActionOwner, _ status: PickyMeetingActionStatus, ms: Int?, quote: String?, session: String? = nil, reason: String? = nil, name: String? = nil) -> PickyMeetingAction {
            PickyMeetingAction(meetingId: "meeting-1", number: number, title: title, owner: owner, ownerName: name, status: status, evidenceMs: ms, quote: quote, pickleSessionId: session, reason: reason, updatedAt: Self.start)
        }
        return [
            make(1, "결제 실패 로그에서 환불 건 추리기", .me, .open, ms: 190_000, quote: "경쟁사가 18%까지 내려서"),
            make(2, "가격표 메일 보내기", .other, .open, ms: 52_000, quote: "가격표는 제가 오늘 오후까지 메일로 보내드릴게요.", name: "마야"),
            make(3, "연간 요금 할인율, 재무팀과 확인", .unknown, .open, ms: 520_000, quote: "재무팀 확인이 남아 있어요."),
            make(4, "월간 결제 약관 초안 정리", .me, .handing, ms: 700_000, quote: nil),
            make(5, "환불 정책 문서 갱신", .me, .running, ms: 410_000, quote: nil, session: "s-5"),
            make(6, "가격표 PDF 만들기", .me, .done, ms: 252_000, quote: nil, session: "s-6"),
            make(7, "청구서 양식 점검", .me, .open, ms: 600_000, quote: "청구서 양식은 다시 봐야 해요.", reason: "Working folder does not exist: \(NSHomeDirectory())/work/billing"),
            make(8, "고객사 일정 메일 초안", .other, .open, ms: 640_000, quote: nil, reason: "The Pickle was deleted."),
        ]
    }

    /// The speaker count the Host reports: the attendee count (the fixture's two) unless a scene says the user chose one or 자동.
    private typealias Speakers = (count: Int?, fromAttendees: Bool)

    private func summary(textOnly: Bool = false, speakers: Speakers = (2, true)) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: "meeting-1", title: "11월 가격 정책 회의", source: textOnly ? .imported : .recorded, status: .ready,
            startedAt: Self.start, endedAt: Self.start.addingTimeInterval(Double(Self.durationMs) / 1_000), durationMs: Self.durationMs,
            event: PickyMeetingCalendarEvent(
                title: "11월 가격 정책 회의", start: Self.start, end: Self.start.addingTimeInterval(4_500),
                attendees: [PickyMeetingAttendee(name: "마야", email: "maya@example.com"), PickyMeetingAttendee(name: "하르샤")], origin: .google, ref: "google:abc"),
            speakerCount: speakers.count, speakerCountFromAttendees: speakers.fromAttendees ? true : nil,
            visibleRunId: "run-1", transcriber: textOnly ? PickyMeetingTranscriber.file : PickyMeetingTranscriber.groqTurbo, textOnly: textOnly ? true : nil,
            actionCounts: PickyMeetingActionCounts(total: 2, open: 1, handing: 0, running: 0, done: 1), bytes: 34_603_008,
            createdAt: Self.start, updatedAt: Self.start)
    }

    private func detail(textOnly: Bool, audioPath: String?, voiceNames: [PickyMeetingVoiceName] = [], actions: [PickyMeetingAction]? = nil) -> PickyMeetingDetail {
        let summary = summary(textOnly: textOnly)
        return PickyMeetingDetail(
            summary: summary,
            audio: audioPath.map { [PickyMeetingAudioFile(role: .system, path: $0, bytes: 1_000, durationMs: Self.durationMs)] } ?? [],
            folder: "/tmp/meeting-1",
            notes: PickyMeetingNotes(
                summary: "연간 요금제 할인 폭과 출시 일정을 정했어요.\n\n- 할인율은 연간 결제에만 20%\n- 출시는 12월 첫째 주",
                decisions: ["온보딩 화면은 B안"], runId: "run-1", createdAt: Self.start),
            actions: actions ?? [
                PickyMeetingAction(meetingId: "meeting-1", number: 1, title: "가격표 메일 보내기", owner: .other, ownerName: "마야", status: .open, evidenceMs: 3_715_000, quote: "가격표는 제가 오늘 오후까지 메일로 보내드릴게요.", updatedAt: Self.start),
                PickyMeetingAction(meetingId: "meeting-1", number: 2, title: "환불 정책 문서 갱신", owner: .me, status: .done, evidenceMs: 790_000, updatedAt: Self.start),
            ],
            runs: [PickyMeetingTranscriptRun(id: "run-1", meetingId: "meeting-1", transcriber: textOnly ? PickyMeetingTranscriber.file : PickyMeetingTranscriber.groqTurbo, state: .done, createdAt: Self.start, finishedAt: Self.start, voiceNames: voiceNames)],
            memo: "- 04:12 견적서에 **부가세** 표시 확인\n- 끝나고 쓴 메모: 마야 님 일정 확인\n  - 다음 주 화요일 오후\n- [ ] 환불 정책 초안 받기\n- [x] 가격표 공유",
            context: "## 사람\n- 마야: PM\n- **Altos**: 고객사\n\n결제 연동 B안을 정하는 자리")
    }

    /// A silent file as long as the meeting, so the player has the meeting's real duration.
    private func silentAudio(in directory: URL, durationMs: Int = Self.durationMs) throws -> String {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("system.caf")
        let rate = 8_000.0
        let format = try #require(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true))
        let file = try AVAudioFile(forWriting: url, settings: format.settings, commonFormat: .pcmFormatInt16, interleaved: true)
        let frames = AVAudioFrameCount(rate * Double(durationMs) / 1_000)
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
        buffer.frameLength = frames
        try file.write(from: buffer)
        return url.path
    }

    private func actions(_ lines: [PickyMeetingSegment]) -> PickyHubMeetingDetailView.Actions {
        .init(
            retry: { _ in }, setActionDone: { _, _ in }, beginHandOff: { _ in }, openPickle: { _ in }, canOpenPickle: { _ in true },
            loadTranscript: { _ in lines }, retranscribe: { _ in }, useTranscript: { _ in }, deleteMeeting: {}, deleteAudio: {},
            ask: { _ in true }, linkEvent: {}, unlinkEvent: {})
    }

    private func pane(
        _ tab: PickyHubMeetingDetailTab, _ spec: (name: String, window: CGFloat, list: CGFloat, compact: Bool),
        textOnly: Bool = false, audioPath: String?, focus: PickyHubMeetingTranscriptFocus? = nil, height: CGFloat = 560,
        documentsOpen: Bool? = nil, documentOffer: PickyHubMeetingDocumentKind? = nil,
        diarized: Bool = false, voiceNames: [PickyMeetingVoiceName] = [], isRewritingNotes: Bool = false, actionList: [PickyMeetingAction]? = nil,
        speakers: Speakers = (2, true)
    ) -> some View {
        PickyHubMeetingDetailView(
            summary: summary(textOnly: textOnly, speakers: speakers), detail: detail(textOnly: textOnly, audioPath: audioPath, voiceNames: voiceNames, actions: actionList),
            tab: .constant(tab), transcriptFocus: .constant(focus), isCompact: spec.compact, busy: [],
            documentsOpen: .constant(documentsOpen), documentOffer: documentOffer, isRewritingNotes: isRewritingNotes,
            actions: actions(diarized ? diarizedSegments() : segments()))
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
                for dark in [false, true] {
                    try write(
                        pane(.notes, spec, audioPath: audio, height: 900, actionList: everyActionState()),
                        name: "actions-all-states-\(spec.name)", size: CGSize(width: size.width, height: 900), dark: dark, to: output)
                }
                // Scrolled content below the fold: the context and the memo, in a pane tall enough to show them.
                try write(pane(.notes, spec, audioPath: audio, height: 900), name: "notes-tall-\(spec.name)", size: CGSize(width: size.width, height: 900), dark: false, to: output)
                // Speakers: none named (the hint and the chevrons), all named while the notes are rewritten (the progress line).
                let everyone = [
                    PickyMeetingVoiceName(voice: 1, me: true), PickyMeetingVoiceName(voice: 2, name: "마야"), PickyMeetingVoiceName(voice: 3, name: "하르샤"),
                ]
                try write(pane(.transcript, spec, audioPath: nil, diarized: true), name: "transcript-unnamed-\(spec.name)", size: size, dark: false, to: output)
                try write(
                    pane(.transcript, spec, audioPath: nil, diarized: true, voiceNames: [PickyMeetingVoiceName(voice: 1, me: true)]),
                    name: "transcript-partly-named-\(spec.name)", size: size, dark: false, to: output)
                try write(
                    pane(.transcript, spec, audioPath: nil, diarized: true, voiceNames: everyone, isRewritingNotes: true),
                    name: "transcript-rewriting-\(spec.name)", size: size, dark: false, to: output)
                try write(
                    pane(.notes, spec, audioPath: nil, voiceNames: everyone, isRewritingNotes: true),
                    name: "notes-rewriting-\(spec.name)", size: size, dark: false, to: output)
                // The 맥락 · 메모 row opened, and with the offer that follows saving one of them.
                try write(
                    pane(.notes, spec, audioPath: audio, height: 1_000, documentsOpen: true, documentOffer: .context),
                    name: "notes-docs-open-\(spec.name)", size: CGSize(width: size.width, height: 1_000), dark: false, to: output)
                // 화자 수: the attendee count with its note (light and dark), a number the user chose, and 자동.
                for dark in [false, true] {
                    try write(pane(.info, spec, audioPath: audio), name: "info-\(spec.name)", size: size, dark: dark, to: output)
                }
                try write(pane(.info, spec, audioPath: audio, speakers: (4, false)), name: "info-speakers-chosen-\(spec.name)", size: size, dark: false, to: output)
                try write(pane(.info, spec, audioPath: audio, speakers: (nil, false)), name: "info-speakers-auto-\(spec.name)", size: size, dark: false, to: output)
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
            // Asked after the speaker count of a transcribed meeting changed: a number with Groq, 자동 with Apple, the three
            // transcribers listed as after "바꾸기" (which a static render cannot press), and the two busy states.
            typealias Interrupted = PickyHubMeetingsPresentation.SpeakerCountFollowUp.Interrupted
            let asks: [(String, Int?, String, Bool, Interrupted?)] = [
                ("speakers-ask-chosen", 4, PickyMeetingTranscriber.groqTurbo, false, nil), ("speakers-ask-auto", nil, PickyMeetingTranscriber.apple, false, nil),
                ("speakers-ask-choosing", 4, PickyMeetingTranscriber.groqTurbo, true, nil),
                ("speakers-ask-summarizing", 5, PickyMeetingTranscriber.apple, false, .notes),
                ("speakers-ask-transcribing", 5, PickyMeetingTranscriber.apple, false, .transcription),
            ]
            for (name, count, transcriber, lists, interrupts) in asks {
                let dialog = PickyHubMeetingSpeakerCountDialog(
                    count: count, interrupts: interrupts, initialTranscriber: transcriber, listsTranscribers: lists, onLater: {}, onTranscribeAgain: { _ in })
                    .frame(width: 390)
                    .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.modal, shadow: true)
                let fit = NSHostingView(rootView: dialog).fittingSize
                for dark in [false, true] {
                    try write(dialog, name: name, size: CGSize(width: 390, height: ceil(fit.height)), dark: dark, to: output)
                }
            }
            // The hand-off confirmation in the Hub's modal chrome.
            let handoff = PickyMeetingHandoffSheet(
                presentation: PickyMeetingHandoffPresentation(
                    items: [
                        PickyMeetingHandoffItem(number: 1, title: "결제 실패 로그에서 환불 건 추리기", owner: .me),
                        PickyMeetingHandoffItem(number: 2, title: "가격표 메일 보내기", owner: .other(name: "마야")),
                        PickyMeetingHandoffItem(number: 7, title: "청구서 양식 점검", owner: .me),
                    ], initiallyChecked: [1, 2, 7], initialFolder: NSHomeDirectory() + "/work/billing"),
                hosting: .hubModal, onConfirm: { _ in }, onCancel: {})
                .frame(width: 400)
                .pickyHubCard(radius: PickyHubTheme.Radius.modal, fill: PickyHubTheme.Colors.modal, shadow: true)
            let handoffFit = NSHostingView(rootView: handoff).fittingSize
            for dark in [false, true] {
                try write(handoff, name: "handoff-modal", size: CGSize(width: 400, height: ceil(handoffFit.height)), dark: dark, to: output)
            }
            let editors: [(String, AnyView)] = [
                ("time-editor", AnyView(PickyHubMeetingTimeEditor(
                    draft: PickyHubMeetingsPresentation.TimeDraft(meeting: summary(), start: summary().event?.start),
                    filledFromEvent: summary().event?.title, onCancel: {}, onSave: { _ in }))),
                ("attendee-editor", AnyView(PickyHubMeetingAttendeeEditor(
                    attendees: summary().people, fromCalendar: true, onCancel: {}, onSave: { _ in }))),
            ]
            for (name, editor) in editors {
                let card = editor
                    .frame(width: 440)
                    .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.modal, shadow: true)
                let editorFit = NSHostingView(rootView: card).fittingSize
                try write(card, name: name, size: CGSize(width: 440, height: ceil(editorFit.height)), dark: false, to: output)
            }
        }
    }

    // MARK: Step 2: mailbox posts of a meeting, planned meetings, the helpers card

    private func inboxBriefingDetail(width: CGFloat) -> some View {
        let source = PickyInboxSource(kind: .meeting, label: "11월 가격 정책 회의", meetingId: "meeting-1")
        let item = PickyInboxItemSummary(
            id: "brief", title: "11월 가격 정책 회의 브리핑", source: source, state: .new, createdAt: Self.start, deliveredAt: Self.start)
        let body = "지난 회의(10월 22일)에서 정한 것:\n\n- 연간 요금제 할인은 15%\n- 재무팀 확인이 남은 할 일 1개\n\n오늘 정할 것: 할인율, 출시 시점."
        let post = PickyHubInboxMeetingPost(kind: .briefing, meetingStatus: .planned, autoRecord: false, setAutoRecord: { _ in })
        let meeting = PickyMeetingSummary(
            id: "meeting-1", title: "11월 가격 정책 회의", source: .planned, status: .planned,
            event: PickyMeetingCalendarEvent(title: "11월 가격 정책 회의", start: Self.start), briefingItemId: "brief", createdAt: Self.start)
        return PickyHubInboxDetail(
            item: item, topicItems: [item], content: PickyInboxItem(summary: item, body: body),
            sourceLabel: PickyHubInboxPresentation.meetingSourceLabel(item: item, meeting: meeting), continueTarget: "Picky", canOpenSource: true, meetingPost: post,
            draft: .constant(""), isSending: false, sendFailed: false,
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
                try write(inboxBriefingDetail(width: width), name: "inbox-meeting-briefing", size: CGSize(width: width, height: 620), dark: dark, to: output)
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
                briefingStates: ["p1": .arrived, "p2": .scheduled])
                .frame(width: 280, height: 300, alignment: .topLeading)
                .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            try write(listView, name: "list-upcoming", size: CGSize(width: 280, height: 300), dark: false, to: output)
            // The "자동 브리핑" switch on the upcoming heading, at the list's width in a wide and a narrow window. The list sorts by the
            // clock, so these meetings are planned from now to land in its upcoming section.
            let fromNow = Date().addingTimeInterval(3_600)
            let upcomingList = [
                planned("p1", "디자인 리뷰", fromNow, briefing: "b1", auto: true),
                planned("p2", "주간 1:1", fromNow.addingTimeInterval(86_400), briefing: "b2", auto: false),
                planned("p3", "채용 면접", fromNow.addingTimeInterval(90_000), briefing: nil, auto: false),
                summary(),
            ]
            for (name, listWidth) in [("list-auto-briefing", CGFloat(280)), ("list-auto-briefing-narrow", CGFloat(220))] {
                for dark in [false, true] {
                    let switchList = PickyHubMeetingsList(
                        meetings: upcomingList, selectedID: "p1", searchText: .constant(""), searchPhase: .idle, onSelect: { _ in }, onOpenHit: { _ in },
                        briefingStates: ["p1": .arrived, "p2": .scheduled], autoBriefing: false)
                        .frame(width: listWidth, height: 300, alignment: .topLeading)
                        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                        .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
                    try write(switchList, name: name, size: CGSize(width: listWidth, height: 300), dark: dark, to: output)
                }
            }
            // The planned panel's briefing line in each state, at the pane width of a 1020pt and a 760pt window.
            let states: [(String, PickyHubMeetingsPresentation.BriefingState, PickyHubMeetingsPresentation.PlannedRecordControl)] = [
                ("offered", .offered(leadMinutes: 10), .autoRecordSwitch), ("automatic", .automatic(leadMinutes: 10), .autoRecordSwitch),
                ("writing", .writing(hasPost: false), .autoRecordSwitch), ("scheduled", .scheduled, .autoRecordSwitch),
                ("arrived", .arrived, .startNow), ("failed", .failed, .startNow),
            ]
            for pane in Self.panes {
                let width = Self.paneWidth(pane) - PickyHubTheme.Spacing.cardInset * 2
                let panels = VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array(states.enumerated()), id: \.offset) { _, state in
                        PickyHubMeetingPlannedPanel(
                            briefing: state.1, control: state.2, autoRecord: false, isStarting: false,
                            onOpenBriefing: {}, onSetAutoRecord: { _ in }, onStart: {})
                    }
                }
                .frame(width: width)
                .padding(PickyHubTheme.Spacing.cardInset)
                .background(PickyHubTheme.Colors.canvas)
                try write(panels, name: "planned-briefing-\(pane.name)", size: CGSize(width: width + PickyHubTheme.Spacing.cardInset * 2, height: 760), dark: false, to: output)
            }

            let paneWidth = Self.paneWidth(spec)
            // Before the record window the panel offers the switch; from ten minutes before the start, the button.
            for (name, now) in [("planned-detail", soon.addingTimeInterval(-86_400)), ("planned-detail-now", soon.addingTimeInterval(-300))] {
                let plannedPane = PickyHubMeetingDetailView(
                    summary: list[0], detail: nil, tab: .constant(.notes), transcriptFocus: .constant(nil), isCompact: false, busy: [],
                    briefing: .arrived, now: now, actions: actions([]))
                    .frame(width: paneWidth, height: 360, alignment: .topLeading)
                    .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                    .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
                try write(plannedPane, name: name, size: CGSize(width: paneWidth, height: 360), dark: false, to: output)
            }

            // A meeting being recorded: the banner counts the time and opens the card; the documents stay open, empty ones with a hint.
            let recordingStart = Self.start
            let recording = PickyMeetingSummary(
                id: "rec-1", title: "11월 가격 정책 회의", source: .recorded, status: .recording, startedAt: recordingStart,
                event: PickyMeetingCalendarEvent(title: "11월 가격 정책 회의", start: recordingStart, end: recordingStart.addingTimeInterval(3_600)),
                createdAt: recordingStart, updatedAt: recordingStart)
            var recordingActions = actions([])
            recordingActions.openMeetingCard = {}
            for (name, summary) in [("recording-detail", recording), ("paused-detail", PickyMeetingSummary(
                id: "rec-2", title: "11월 가격 정책 회의", source: .recorded, status: .paused, startedAt: recordingStart,
                createdAt: recordingStart, updatedAt: recordingStart))] {
                let pane = PickyHubMeetingDetailView(
                    summary: summary, detail: PickyMeetingDetail(summary: summary), tab: .constant(.notes), transcriptFocus: .constant(nil),
                    isCompact: false, busy: [], now: recordingStart.addingTimeInterval(23 * 60 + 41), actions: recordingActions)
                    .frame(width: paneWidth, height: 420, alignment: .topLeading)
                    .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                    .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
                try write(pane, name: name, size: CGSize(width: paneWidth, height: 420), dark: false, to: output)
            }

            let store = PickyMeetingStore(environment: .inert)
            store.apply(PickyMeetingsSnapshot(revision: 1, meetings: [], settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple, briefingLeadMinutes: 10)))
            let card = PickyHubMeetingAutomationSettingsCard(store: store).frame(width: 620)
            let fit = NSHostingView(rootView: card).fittingSize
            try write(card, name: "settings-helpers", size: CGSize(width: 620, height: ceil(fit.height)), dark: false, to: output)
        }
    }
}

// MARK: - Virtual meetings

/// The production Hub pieces of a virtual meeting, in the states of the approved mockup
/// (.agents/skills/picky-swift-ui-mockup/references/virtual-meeting/, scenes 01, 10 to 12, 40 to 44, 50 to 52), under the same scene
/// numbers so the two galleries can be compared side by side.
extension PickyMeetingHubRenderGalleryTests {
    private enum VirtualFixture {
        static let start = Date(timeIntervalSince1970: 1_779_420_660) // a Sunday noon, KST
        static let persona = "악마의 대변인"

        static func virtual(
            _ id: String, _ title: String, status: PickyMeetingStatus = .ready, hoursAgo: Double, minutes: Int = 18, total: Int = 2, done: Int = 0,
            unread: Bool = false, persona: String = persona, mode: PickyMeetingTalkMode = .handsFree, now: Date
        ) -> PickyMeetingSummary {
            let started = now.addingTimeInterval(-hoursAgo * 3_600)
            let finished = status == .ready
            return PickyMeetingSummary(
                id: id, title: title, source: .virtual, status: status, startedAt: started,
                endedAt: finished ? started.addingTimeInterval(Double(minutes) * 60) : nil, durationMs: finished ? minutes * 60_000 : nil,
                visibleRunId: "run-1", transcriber: PickyMeetingTranscriber.virtual,
                actionCounts: PickyMeetingActionCounts(total: total, open: total - done, handing: 0, running: 0, done: done),
                notesUnread: unread ? true : nil, virtual: PickyMeetingVirtual(personaName: persona, mode: mode), bytes: 9_856_000,
                createdAt: started, updatedAt: started)
        }

        static func recorded(now: Date) -> PickyMeetingSummary {
            let started = now.addingTimeInterval(-27 * 3_600)
            return PickyMeetingSummary(
                id: "r1", title: "11월 가격 정책 회의", source: .recorded, status: .ready, startedAt: started, endedAt: started.addingTimeInterval(4_085),
                durationMs: 4_085_000, actionCounts: PickyMeetingActionCounts(total: 4, open: 3, handing: 0, running: 0, done: 1),
                createdAt: started, updatedAt: started)
        }

        static func planned(now: Date) -> PickyMeetingSummary {
            let starts = now.addingTimeInterval(20 * 3_600)
            return PickyMeetingSummary(
                id: "p1", title: "디자인 리뷰", source: .planned, status: .planned,
                event: PickyMeetingCalendarEvent(title: "디자인 리뷰", start: starts, end: starts.addingTimeInterval(3_600), attendees: [PickyMeetingAttendee(name: "마야"), PickyMeetingAttendee(name: "하르샤")]),
                createdAt: now)
        }

        static let personas: [PickyMeetingPersona] = [
            ("partner", "생각 정리 상대", "들은 말을 정리해 돌려주고 빠진 것을 물어요."),
            ("devil", "악마의 대변인", "내 주장의 반대편에서 근거를 요구해요."),
            ("socrates", "소크라테스식 질문자", "답을 주지 않고 질문만 이어 가요."),
            ("interviewer", "면접관", "자료를 바탕으로 묻고 꼬리 질문을 해요."),
            ("investor", "투자자", "숫자와 위험을 캐물어요."),
            ("customer", "까다로운 고객", "불만과 요구를 들고 와요."),
        ].map { PickyMeetingPersona(id: $0.0, name: $0.1, description: $0.2, createdAt: start) }
        static let cfo = PickyMeetingPersona(
            id: "cfo", name: "깐깐한 CFO", description: "숫자와 현금흐름만 본다. 근거 없는 낙관에는 바로 되묻는다. 말은 짧고 건조하게 한다.",
            feedback: "숫자 근거가 약했던 대목과, 질문에 바로 답하지 못한 대목을 짚어 준다.", createdAt: start)
        static let mentor = PickyMeetingPersona(id: "mentor", name: "첫 직장 사수", description: "다정하지만 결론부터 말하라고 한다.", createdAt: start)

        static let notes = PickyMeetingNotes(
            summary: "가격 20% 인상 가설을 반대 입장에서 따져 봤어요.\n\n- 인터뷰 응답자가 만족 고객에 치우쳤다는 반론에 답하지 못했어요.\n- 연동 기능이 가격보다 먼저라는 주장은 수치로 받아냈어요.",
            decisions: ["해지 설문으로 표본의 치우침을 확인한다"],
            feedback: "- **버틴 논점**: 연동 기능이 가격보다 먼저라는 주장은 수치로 받아냈어요.\n- **무너진 논점**: 표본이 치우쳤다는 지적에는 근거가 없었어요.\n- **다음에는**: 반론을 듣고 바로 답하기보다, 어떤 데이터로 확인할지 먼저 말해 보세요.",
            runId: "run-1", createdAt: start)

        static func actions(_ id: String) -> [PickyMeetingAction] {
            [
                PickyMeetingAction(meetingId: id, number: 1, title: "해지 설문에서 가격을 이유로 든 비율 뽑기", owner: .me, status: .open, evidenceMs: 492_000, quote: "그 부분은 해지 설문 데이터를 봐야 할 것 같아요.", updatedAt: start),
                PickyMeetingAction(meetingId: id, number: 2, title: "인터뷰에 응하지 않은 고객 10명 추가 섭외", owner: .me, status: .open, evidenceMs: 655_000, updatedAt: start),
            ]
        }

        static let segments: [PickyMeetingSegment] = [
            (2_000, false, "가격을 20% 올려도 이탈이 없을 거라고 하셨죠. 근거가 뭔가요?"),
            (11_000, true, "지난 분기 인터뷰에서 열 명 중 여덟 명이 가격보다 연동 기능을 먼저 꼽았어요."),
            (24_000, false, "인터뷰에 응한 고객은 이미 만족한 고객일 가능성이 높습니다. 응하지 않은 고객은 어떻게 볼 건가요?"),
            (492_000, true, "그 부분은 해지 설문 데이터를 봐야 할 것 같아요. 가격을 이유로 든 비율이 따로 있어요."),
            (505_000, false, "그 비율이 얼마면 인상을 미루겠습니까? 기준을 먼저 정하시죠."),
            (655_000, true, "15%를 넘으면 미룰게요. 그리고 응하지 않은 고객 열 명을 더 만나 보겠습니다."),
        ].map { PickyMeetingSegment(startMs: $0.0, endMs: $0.0 + 8_000, speaker: $0.1 ? .me : nil, voice: $0.1 ? nil : 1, text: $0.2) }

        static func detail(_ summary: PickyMeetingSummary, audioPath: String?) -> PickyMeetingDetail {
            PickyMeetingDetail(
                summary: summary,
                audio: audioPath.map { [PickyMeetingAudioFile(role: .mic, path: $0, bytes: 9_856_000, durationMs: 1_085_000)] } ?? [],
                folder: "/tmp/\(summary.id)", notes: notes, actions: actions(summary.id),
                runs: [PickyMeetingTranscriptRun(
                    id: "run-1", meetingId: summary.id, transcriber: PickyMeetingTranscriber.virtual, state: .done, createdAt: start, finishedAt: start,
                    voiceNames: [PickyMeetingVoiceName(voice: 1, name: summary.virtualPersonaName ?? persona)])],
                persona: PickyMeetingVirtualPersona(id: "devil", description: "내 주장의 반대편에서 근거를 요구해요.", opens: .persona))
        }
    }

    private func virtualActions() -> PickyHubMeetingDetailView.Actions {
        .init(
            retry: { _ in }, setActionDone: { _, _ in }, beginHandOff: { _ in }, openPickle: { _ in }, canOpenPickle: { _ in false },
            loadTranscript: { _ in VirtualFixture.segments }, retranscribe: { _ in }, useTranscript: { _ in }, deleteMeeting: {}, deleteAudio: {},
            ask: { _ in true }, linkEvent: {}, unlinkEvent: {})
    }

    private func virtualDetail(
        _ tab: PickyHubMeetingDetailTab, summary: PickyMeetingSummary, compact: Bool, audioPath: String?, withoutNotes: Bool = false
    ) -> some View {
        let full = VirtualFixture.detail(summary, audioPath: audioPath)
        let detail = withoutNotes ? PickyMeetingDetail(summary: summary, folder: full.folder, runs: full.runs, persona: full.persona) : full
        return PickyHubMeetingDetailView(
            summary: summary, detail: detail, tab: .constant(tab), transcriptFocus: .constant(nil),
            isCompact: compact, busy: [], actions: virtualActions())
    }

    private func modal(_ content: some View, width: CGFloat) -> some View {
        content
            .frame(width: width)
            .pickyHubCard(radius: PickyHubTheme.Radius.modal, fill: PickyHubTheme.Colors.modal, shadow: true)
    }

    private func writeFitted(_ content: some View, name: String, width: CGFloat, to output: URL) throws {
        let fit = NSHostingView(rootView: content).fittingSize
        for dark in [false, true] {
            try write(content, name: name, size: CGSize(width: width, height: ceil(fit.height)), dark: dark, to: output)
        }
    }

    @Test func writesVirtualMeetingHubGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_MEETING_HUB_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true).appendingPathComponent("virtual", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let audioDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("PickyVirtualMeetingHubGallery-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: audioDirectory) }
        let audio = try silentAudio(in: audioDirectory, durationMs: 1_085_000)
        // The list sorts by the clock, so the meetings are placed from now.
        let now = Date()
        let selected = VirtualFixture.virtual("v1", "가격 인상 가설 검증", hoursAgo: 3, now: now)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            // 01: the page header, in the narrowest window and a wide one.
            for (name, compact, width) in [("01-page-header", true, CGFloat(760 - 190 - 60)), ("01-page-header-wide", false, CGFloat(1020 - 190 - 60))] {
                let header = PickyHubMeetingsPageHeader(isCompact: compact, showsImport: true, onHelpers: {}, onSettings: {}, onImport: {}, onVirtualMeeting: {})
                    .frame(width: width)
                try writeFitted(header, name: name, width: width, to: output)
            }

            // 10 to 12: the start sheet.
            let sheets: [(String, PickyHubVirtualMeetingStartDraft, [PickyMeetingPersona], Bool)] = {
                let plain = PickyHubVirtualMeetingStartDraft(choice: .picky, mode: .pushToTalk)
                plain.agenda = "유료 플랜 가격을 20% 올려도 되는지"
                let filled = PickyHubVirtualMeetingStartDraft(choice: .saved("devil"), mode: .handsFree)
                filled.agenda = "유료 플랜 가격을 20% 올려도 되는지"
                filled.context = "지난 분기 고객 인터뷰 10건을 근거로 삼고 있어요.\nhttps://www.notion.so/orbitlab/pricing-interviews-q3"
                let custom = PickyHubVirtualMeetingStartDraft(choice: .custom, mode: .pushToTalk)
                custom.agenda = "내년 예산안 리허설"
                custom.customDescription = "숫자와 현금흐름만 본다. 근거 없는 낙관에는 바로 되묻는다. 말은 짧고 건조하게 한다."
                custom.savesCustom = true
                custom.customName = "깐깐한 CFO"
                let failed = PickyHubVirtualMeetingStartDraft(choice: .saved("interviewer"), mode: .handsFree)
                failed.agenda = "프론트엔드 리드 모의면접"
                failed.failure = "다른 회의를 기록하고 있어요."
                let tooLong = PickyHubVirtualMeetingStartDraft(choice: .custom, mode: .pushToTalk)
                tooLong.agenda = String(repeating: "가격 인상 가설을 검증하고 싶어요. ", count: 18)
                tooLong.customDescription = "숫자와 현금흐름만 본다."
                tooLong.savesCustom = true
                tooLong.customName = String(repeating: "깐깐한 CFO ", count: 8)
                // Self-healing cycle 2: a full persona list turns keeping a written persona off, and a start on its way turns 상대 관리 off.
                let full = PickyHubVirtualMeetingStartDraft(choice: .custom, mode: .pushToTalk)
                full.agenda = "내년 예산안 리허설"
                full.customDescription = "숫자와 현금흐름만 본다."
                full.savesCustom = true
                full.customName = "깐깐한 CFO"
                let starting = PickyHubVirtualMeetingStartDraft(choice: .saved("devil"), mode: .handsFree)
                starting.agenda = "유료 플랜 가격을 20% 올려도 되는지"
                starting.isStarting = true
                return [
                    ("16-sheet-custom-full", full, Self.fullPersonaList, true),
                    ("17-sheet-starting", starting, VirtualFixture.personas, true),
                    ("10-sheet-default", plain, VirtualFixture.personas, true),
                    ("15-sheet-too-long", tooLong, VirtualFixture.personas, true),
                    ("11-sheet-filled", filled, VirtualFixture.personas + [VirtualFixture.cfo], true),
                    ("12-sheet-custom", custom, VirtualFixture.personas, true),
                    ("13-sheet-no-handsfree", PickyHubVirtualMeetingStartDraft(choice: .picky, mode: .pushToTalk), VirtualFixture.personas, false),
                    ("14-sheet-refused", failed, VirtualFixture.personas, true),
                ]
            }()
            for (name, draft, personas, handsFree) in sheets {
                let sheet = modal(PickyHubVirtualMeetingStartSheet(
                    draft: draft, personas: personas, handsFreeAvailable: handsFree, onManagePersonas: {}, onCancel: {}, onStart: { _ in }), width: 520)
                try writeFitted(sheet, name: name, width: 520, to: output)
            }

            // 40 and 41: the page with a finished virtual meeting's notes, in a 1020pt and a 760pt window.
            let page = [VirtualFixture.planned(now: now), selected, VirtualFixture.virtual("v2", "프론트엔드 리드 모의면접", hoursAgo: 26, minutes: 41, total: 3, done: 1, persona: "면접관", now: now), VirtualFixture.recorded(now: now)]
            for (name, spec, height) in [("40-page-notes", Self.panes[0], CGFloat(760)), ("41-page-notes-compact", Self.panes[1], CGFloat(1_000))] {
                let width = spec.window - PickyHubTheme.Layout.sidebarWidth - PickyHubTheme.Layout.contentHorizontalPadding * 2
                let scene = VStack(alignment: .leading, spacing: 0) {
                    PickyHubMeetingsPageHeader(isCompact: spec.compact, showsImport: true, onHelpers: {}, onSettings: {}, onImport: {}, onVirtualMeeting: {})
                        .padding(.bottom, PickyHubTheme.Spacing.group)
                    HStack(spacing: 0) {
                        PickyHubMeetingsList(meetings: page, selectedID: "v1", searchText: .constant(""), searchPhase: .idle, onSelect: { _ in }, onOpenHit: { _ in })
                            .frame(width: spec.list)
                        Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1)
                        virtualDetail(.notes, summary: selected, compact: spec.compact, audioPath: audio)
                    }
                    .frame(maxHeight: .infinity)
                    .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                    .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
                }
                .frame(width: width, height: height, alignment: .topLeading)
                for dark in [false, true] {
                    try write(scene, name: name, size: CGSize(width: width, height: height), dark: dark, to: output)
                }
            }

            // 42 and 43: the transcript and info tabs, at the pane width of a 1020pt window.
            let paneWidth = Self.paneWidth(Self.panes[0])
            for (name, tab, height) in [("42-detail-transcript", PickyHubMeetingDetailTab.transcript, CGFloat(520)), ("43-detail-info", .info, CGFloat(470))] {
                let pane = virtualDetail(tab, summary: selected, compact: false, audioPath: audio)
                    .frame(width: paneWidth, height: height, alignment: .topLeading)
                    .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                    .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
                for dark in [false, true] {
                    try write(pane, name: name, size: CGSize(width: paneWidth, height: height), dark: dark, to: output)
                }
            }

            // 45: a conversation the user ended without a word: no notes.
            let silent = virtualDetail(.notes, summary: VirtualFixture.virtual("v6", "아무 말 없이 끝낸 대화", hoursAgo: 1, total: 0, now: now), compact: false, audioPath: nil, withoutNotes: true)
                .frame(width: paneWidth, height: 300, alignment: .topLeading)
                .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            for dark in [false, true] {
                try write(silent, name: "45-detail-no-notes", size: CGSize(width: paneWidth, height: 300), dark: dark, to: output)
            }

            // 44: a virtual meeting in each state among the list's other meetings.
            let states = [
                VirtualFixture.virtual("v3", "온보딩 개편 방향", status: .recording, hoursAgo: 0.2, persona: "생각 정리 상대", now: now),
                VirtualFixture.virtual("v4", "시리즈 A 피치 리허설", status: .paused, hoursAgo: 1, persona: "투자자", now: now),
                VirtualFixture.virtual("v5", "내년 예산안 리허설", status: .summarizing, hoursAgo: 2, persona: "깐깐한 CFO", now: now),
                VirtualFixture.virtual("v1", "가격 인상 가설 검증", hoursAgo: 3, unread: true, now: now),
                VirtualFixture.virtual("v2", "프론트엔드 리드 모의면접", hoursAgo: 26, minutes: 41, total: 3, done: 1, persona: "면접관", now: now),
                VirtualFixture.recorded(now: now),
            ]
            let list = PickyHubMeetingsList(meetings: states, selectedID: nil, searchText: .constant(""), searchPhase: .idle, onSelect: { _ in }, onOpenHit: { _ in })
                .frame(width: 280, height: 440, alignment: .topLeading)
                .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
                .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            for dark in [false, true] {
                try write(list, name: "44-list-states", size: CGSize(width: 280, height: 440), dark: dark, to: output)
            }

            // 50 to 52: 상대 관리, the editor, and the delete confirmation.
            let manager = modal(PickyHubMeetingPersonaManagerSheet(
                personas: VirtualFixture.personas + [VirtualFixture.cfo, VirtualFixture.mentor], onEdit: { _ in }, onDelete: { _ in }, onAdd: {}, onClose: {}), width: 520)
            try writeFitted(manager, name: "50-persona-manager", width: 520, to: output)
            let editor = modal(PickyHubMeetingPersonaEditorSheet(persona: VirtualFixture.cfo, onCancel: {}, onSave: { _ in true }, onDelete: {}), width: 520)
            try writeFitted(editor, name: "51-persona-editor", width: 520, to: output)
            let newPersona = modal(PickyHubMeetingPersonaEditorSheet(persona: nil, onCancel: {}, onSave: { _ in true }), width: 520)
            try writeFitted(newPersona, name: "51-persona-new", width: 520, to: output)
            let delete = modal(PickyHubMeetingPersonaDeleteDialog(persona: VirtualFixture.cfo, onCancel: {}, onConfirm: {}), width: 420)
            try writeFitted(delete, name: "52-persona-delete", width: 420, to: output)
            let deleting = modal(PickyHubMeetingPersonaDeleteDialog(persona: VirtualFixture.cfo, isBusy: true, onCancel: {}, onConfirm: {}), width: 420)
            try writeFitted(deleting, name: "52-persona-delete-busy", width: 420, to: output)
            let managerFailed = modal(PickyHubMeetingPersonaManagerSheet(
                personas: VirtualFixture.personas, failure: L10n.t("hub.meetings.error.disconnected"),
                onEdit: { _ in }, onDelete: { _ in }, onAdd: {}, onClose: {}), width: 520)
            try writeFitted(managerFailed, name: "53-persona-manager-failed", width: 520, to: output)
            let editorTooLong = modal(PickyHubMeetingPersonaEditorSheet(
                persona: PickyMeetingPersona(
                    id: "long", name: "깐깐한 CFO", description: "숫자만 본다.", feedback: String(repeating: "답변마다 근거를 따진다. ", count: 80),
                    createdAt: Date(timeIntervalSince1970: 0)),
                onCancel: {}, onSave: { _ in true }), width: 520)
            try writeFitted(editorTooLong, name: "54-persona-editor-too-long", width: 520, to: output)
            // Self-healing cycle 2: a full list, and a save that failed after its editor was left.
            let managerFull = modal(PickyHubMeetingPersonaManagerSheet(
                personas: Self.fullPersonaList, onEdit: { _ in }, onDelete: { _ in }, onAdd: {}, onClose: {}), width: 520)
            try writeFitted(managerFull, name: "55-persona-manager-full", width: 520, to: output)
            let managerSaveFailed = modal(PickyHubMeetingPersonaManagerSheet(
                personas: VirtualFixture.personas, failure: L10n.t("hub.meetings.virtual.persona.saveFailed"),
                onEdit: { _ in }, onDelete: { _ in }, onAdd: {}, onClose: {}), width: 520)
            try writeFitted(managerSaveFailed, name: "56-persona-manager-save-failed", width: 520, to: output)
        }
    }

    /// As many personas as the Host keeps.
    private static let fullPersonaList: [PickyMeetingPersona] = VirtualFixture.personas + (VirtualFixture.personas.count..<PickyHubVirtualMeetingPresentation.personaMaxCount).map {
        PickyMeetingPersona(id: "extra-\($0)", name: "연습 상대 \($0 + 1)", description: "질문을 이어서 던져요.", createdAt: Date(timeIntervalSince1970: 0))
    }
}
