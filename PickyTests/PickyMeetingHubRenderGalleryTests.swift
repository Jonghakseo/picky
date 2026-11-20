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
