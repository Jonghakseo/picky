import AppKit
import SwiftUI
@testable import Picky

// Proposal only: the transcript tab's "알아듣기 어려운 줄" control as a switch instead of a plain-text button (Slack #feedback,
// 0.23.8 build 3628, 2026-12-01). Production code is unchanged.
//
// Reused production pieces
//   PickyHubMenuPicker (the run picker), PickyHubButton (다시 정리, and the button option), pickySwitch(.hub) with the mini size
//   and the tertiary caption label of the list's "자동 브리핑" switch (PickyHubMeetingsList.autoBriefingSwitch),
//   pickyHubInputChrome (find field), PickyHubMeetingHighlight, PickyHubMeetingsPresentation (speaker label, clock),
//   PickyHubTheme and DS tokens.
// Redrawn with production tokens because the production views are private: the transcript line (PickyHubMeetingSegmentRow, wide
// layout, unnamed voice with its chevron, the suspect mark), the find row, and the footer of PickyHubMeetingTranscriptView. The
// player bar and the speaker hint above the lines are left out: they do not change here.

typealias C = PickyHubTheme.Colors
typealias Ty = PickyHubTheme.Typography

// MARK: - Fixtures

enum Fx {
    static let lines: [PickyMeetingSegment] = [
        .init(startMs: 0, endMs: 2_000, voice: 1, text: "하는 경우도 굉장히 많은데"),
        .init(startMs: 2_000, endMs: 5_000, voice: 1, text: "사실 이제 안쓰겠어 하는 고객들은"),
        .init(startMs: 5_000, endMs: 7_000, voice: 1, text: "저희 인터뷰 요청을 드려도"),
        .init(startMs: 7_000, endMs: 9_000, voice: 2, text: "잘 멘칭이 안되더라고요."),
        .init(startMs: 9_400, endMs: 10_600, voice: 2, text: "감사합니다.", suspect: true),
        .init(startMs: 11_000, endMs: 12_000, voice: 1, text: "선화품이라는 한정된 툴 안에서"),
        .init(startMs: 12_000, endMs: 15_000, voice: 1, text: "저희가 어떤 이유로 이탈하시는지 궁금하다고"),
        .init(startMs: 15_200, endMs: 16_800, voice: 1, text: "구독과 좋아요 부탁드립니다.", suspect: true),
        .init(startMs: 17_000, endMs: 20_000, voice: 1, text: "보통 떠나는 사람은 그렇죠."),
        .init(startMs: 20_100, endMs: 20_900, voice: 2, text: "네 네 네 네 네 네 네 네", suspect: true),
        .init(startMs: 21_000, endMs: 23_000, voice: 1, text: "그 다음에 액션이 아무것도 없다 보니까"),
    ]
    static let unclearCount = PickyHubMeetingsPresentation.unclearLineCount(lines)
    /// Detail pane content widths: about what a 1020pt Hub window leaves the tab, and the narrow (760pt window) pane.
    static let wide: CGFloat = 600 // design-token-exception: mockup fixture pane width
    static let narrow: CGFloat = 420 // design-token-exception: mockup fixture pane width
}

// MARK: - The options

enum Option {
    /// Production today: plain caption text under the run picker that flips between "N개 보기" and "숨기기".
    case current
    /// Recommended: a labelled switch at the right end of the find row, above the lines it filters.
    case findRowSwitch
    /// The switch where the text is today, in the footer.
    case footerSwitch
    /// Keep a button, but drawn as one, with an eye glyph.
    case button
}

enum Copy {
    static let switchLabel = "알아듣기 어려운 줄 표시"
    static var count: String { "\(Fx.unclearCount)개" }
    static var buttonShow: String { "알아듣기 어려운 줄 \(Fx.unclearCount)개 보기" }
    static let buttonHide = "알아듣기 어려운 줄 숨기기"
}

// MARK: - Transcript tab (find row, lines, footer)

struct TranscriptTab: View {
    let option: Option
    let showsUnclear: Bool
    var isCompact = false
    @State private var run = "r2"

    private var listed: [PickyMeetingSegment] {
        PickyHubMeetingsPresentation.listedSegments(Fx.lines, showsUnclear: showsUnclear)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            findRow.padding(.vertical, DS.Spacing.space2)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(listed.enumerated()), id: \.offset) { _, segment in LineRow(segment: segment, isCompact: isCompact) }
            }
            footer.padding(.top, DS.Spacing.space2)
        }
        .frame(width: isCompact ? Fx.narrow : Fx.wide, alignment: .leading)
    }

    // The production find row, with the switch at its right end in the recommended option. The narrow pane puts the switch on a
    // line of its own under the field, the way the list's "자동 브리핑" switch drops under its caption.
    @ViewBuilder private var findRow: some View {
        if option == .findRowSwitch {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DS.Spacing.space2) { findField; Spacer(minLength: DS.Spacing.space3); unclearSwitch }
                VStack(alignment: .leading, spacing: DS.Spacing.space2) { findField; unclearSwitch }
            }
        } else {
            HStack(spacing: DS.Spacing.space2) { findField; Spacer(minLength: 0) }
        }
    }

    private var findField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").pickyFont(size: Ty.glyph).accessibilityHidden(true)
            Text(verbatim: L10n.t("hub.meetings.transcript.find")).pickyFont(size: Ty.bodySmall)
            Spacer(minLength: 0)
        }
        .foregroundColor(C.textTertiary)
        .pickyHubInputChrome(isFocused: false)
        .frame(maxWidth: 260) // design-token-exception: production find field width (PickyHubMeetingTranscriptView.findRow)
    }

    /// The label says what turning it on does; the count tells how many lines are behind it, and does not change with the switch.
    private var unclearSwitch: some View {
        HStack(spacing: DS.Spacing.space2) {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: "questionmark.circle").pickyFont(size: Ty.glyph).accessibilityHidden(true)
                Text(verbatim: Copy.switchLabel).pickyFont(size: Ty.caption, weight: .medium)
                Text(verbatim: Copy.count).pickyFont(size: Ty.caption).monospacedDigit()
            }
            .foregroundColor(C.textTertiary)
            .fixedSize()
            Toggle(Copy.switchLabel, isOn: .constant(showsUnclear))
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
                .controlSize(.mini)
        }
        .fixedSize()
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DS.Spacing.space2) { shownLabel; runPicker; Spacer(minLength: 0) }
                VStack(alignment: .leading, spacing: DS.Spacing.space1) { shownLabel; runPicker }
            }
            switch option {
            case .current:
                Text(verbatim: PickyHubMeetingsPresentation.unclearToggleTitle(count: Fx.unclearCount, isShowing: showsUnclear))
                    .pickyFont(size: Ty.caption, weight: .medium)
                    .foregroundColor(C.textSecondary)
            case .footerSwitch:
                unclearSwitch
            case .button:
                PickyHubButton(
                    title: showsUnclear ? Copy.buttonHide : Copy.buttonShow,
                    role: .secondary,
                    systemImage: showsUnclear ? "eye.slash" : "eye",
                    titleIsLiteral: true
                ) {}
                .fixedSize()
            case .findRowSwitch:
                EmptyView()
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "hub.meetings.context.resummarize", role: .secondary, systemImage: "text.badge.checkmark") {}
                    .fixedSize()
                Spacer(minLength: 0)
            }
        }
    }

    private var shownLabel: some View {
        Text(l10n: "hub.meetings.transcript.shown")
            .pickyFont(size: Ty.caption)
            .foregroundColor(C.textTertiary)
            .lineLimit(1)
            .fixedSize()
    }

    private var runPicker: some View {
        PickyHubMenuPicker(
            title: L10n.t("hub.meetings.transcript.shown"),
            selection: $run,
            options: [
                PickyNativeMenuOption(value: "r2", title: "Groq · 정확하게 · 오후 10:00 · \(L10n.t("hub.meetings.transcript.inUse"))"),
                PickyNativeMenuOption(value: "r1", title: "Apple · 오후 9:20"),
            ]
        )
        .pickyHubSettingsMenuWidth(isCompact ? 170 : PickyHubSettingsLayout.modelMenuWidth) // design-token-exception: production compact menu width
    }
}

/// `PickyHubMeetingSegmentRow` in the wide pane, not hovered: time, an unnamed voice with its chevron, the words, the suspect mark.
struct LineRow: View {
    let segment: PickyMeetingSegment
    let isCompact: Bool

    var body: some View {
        Group {
            if isCompact {
                VStack(alignment: .leading, spacing: 2) { // design-token-exception: production line spacing (PickyHubMeetingSegmentRow)
                    HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) { time; speaker; Spacer(minLength: 0) }
                    HStack(alignment: .firstTextBaseline, spacing: 10) { words; mark; Spacer(minLength: 0) }
                }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    time; speaker; words; mark; Spacer(minLength: 0)
                    Color.clear.frame(width: 18, height: 18) // design-token-exception: the hidden copy-link button keeps its production room
                }
            }
        }
        .padding(.vertical, DS.Spacing.space2)
        .padding(.horizontal, DS.Spacing.space2)
    }

    private var time: some View {
        ZStack(alignment: .leading) {
            Text(verbatim: "0:00:00").hidden()
            Text(verbatim: PickyHubMeetingsPresentation.clock(milliseconds: segment.startMs, inMeetingOf: 3_880_000)).foregroundColor(C.action)
        }
        .pickyFont(size: Ty.caption)
        .monospacedDigit()
        .fixedSize()
    }

    private var speaker: some View {
        HStack(spacing: 3) { // design-token-exception: production chevron gap (PickyHubMeetingSegmentRow.speakerLabel)
            Text(verbatim: PickyHubMeetingsPresentation.speakerLabel(segment.speaker, voice: segment.voice, voiceName: nil) ?? "")
                .pickyFont(size: Ty.caption, weight: .semibold)
                .foregroundColor(C.textSecondary)
                .lineLimit(1)
            Image(systemName: "chevron.down")
                .pickyFont(size: Ty.glyphMark, weight: .semibold)
                .foregroundColor(C.textTertiary)
        }
        .frame(width: isCompact ? nil : 64, alignment: .leading) // design-token-exception: production speaker column width
    }

    private var words: some View {
        Text(PickyHubMeetingHighlight.attributed(segment.text, query: ""))
            .pickyFont(size: Ty.body)
            .foregroundColor(segment.suspect == true ? C.textTertiary : C.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
            .layoutPriority(1)
    }

    @ViewBuilder private var mark: some View {
        if segment.suspect == true {
            Image(systemName: "questionmark.circle").pickyFont(size: Ty.glyph).foregroundColor(C.textTertiary)
        }
    }
}

// MARK: - Render

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let view: AnyView
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let specs: [SceneSpec] = [
            .init(id: "01-current-hidden", title: "지금: 숨겨 둔 상태",
                  note: "버튼인데 테두리·아이콘·강조색이 없어서, 위의 '보고 있는 받아쓰기'와 같은 회색 라벨로 읽힙니다.",
                  view: AnyView(TranscriptTab(option: .current, showsUnclear: false))),
            .init(id: "02-current-shown", title: "지금: 보이는 상태 (제보 화면)",
                  note: "누르면 문구가 '숨기기'로 바뀝니다. 문구는 눌렀을 때 할 일인데, 사용자는 지금 상태로 읽습니다.",
                  view: AnyView(TranscriptTab(option: .current, showsUnclear: true))),
            .init(id: "10-find-switch-off", title: "추천: 찾기 줄 오른쪽 스위치, 꺼짐",
                  note: "줄을 거르는 보기 옵션이라 거르는 목록 위, 찾기 칸 옆에 둡니다. 꺼져 있으면 숨겨져 있다는 게 스위치로 보이고, 몇 줄이 숨었는지는 라벨의 '3개'가 말합니다. 라벨은 상태에 따라 바뀌지 않습니다. 모양은 목록의 '자동 브리핑' 스위치와 같습니다(캡션 라벨 + mini 스위치).",
                  view: AnyView(TranscriptTab(option: .findRowSwitch, showsUnclear: false))),
            .init(id: "11-find-switch-on", title: "추천: 찾기 줄 오른쪽 스위치, 켜짐",
                  note: "켜면 어려운 줄이 흐린 글자와 ? 표시로 제자리에 나옵니다(지금 동작 그대로). 푸터에는 받아쓰기 선택과 다시 정리만 남습니다.",
                  view: AnyView(TranscriptTab(option: .findRowSwitch, showsUnclear: true))),
            .init(id: "12-find-switch-narrow", title: "추천: 좁은 패인 (760pt 창)",
                  note: "한 줄에 안 들어가면 스위치가 찾기 칸 아래 줄로 내려갑니다.",
                  view: AnyView(TranscriptTab(option: .findRowSwitch, showsUnclear: false, isCompact: true))),
            .init(id: "20-footer-switch-off", title: "대안 A: 지금 자리(푸터)에 스위치, 꺼짐",
                  note: "자리만 그대로 두고 스위치로 바꾼 안. 바꾸는 범위가 가장 작지만, 긴 받아쓰기에서는 목록 끝까지 내려가야 보입니다.",
                  view: AnyView(TranscriptTab(option: .footerSwitch, showsUnclear: false))),
            .init(id: "21-footer-switch-on", title: "대안 A: 푸터 스위치, 켜짐",
                  note: "",
                  view: AnyView(TranscriptTab(option: .footerSwitch, showsUnclear: true))),
            .init(id: "30-button-hidden", title: "대안 B: 버튼 유지, 버튼 모양으로 (숨겨 둔 상태)",
                  note: "PickyHubButton(보조)과 눈 아이콘. 누르는 것이라는 건 분명해지지만, 상태는 여전히 문구를 읽어야 압니다. '다시 정리'와 버튼 두 개가 세로로 쌓입니다.",
                  view: AnyView(TranscriptTab(option: .button, showsUnclear: false))),
            .init(id: "31-button-shown", title: "대안 B: 버튼 유지 (보이는 상태)",
                  note: "",
                  view: AnyView(TranscriptTab(option: .button, showsUnclear: true))),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                for light in [false, true] { try render(spec, light: light, fontScale: 1, output: output, manifest: &manifest) }
            }
            try render(specs[2], light: false, fontScale: 1.3, output: output, manifest: &manifest)
            try render(specs[4], light: true, fontScale: 1.3, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubMenuPicker, PickyHubButton, pickySwitch(.hub), pickyHubInputChrome, PickyHubTheme; transcript line and footer redrawn with production tokens",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let base = spec.view
            .padding(PickyHubTheme.Spacing.cardInset)
            .background(C.canvas)
            .environment(\.pickyAppFontScale, fontScale)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: base)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let fit = host.fittingSize
        let size = CGSize(width: ceil(fit.width), height: ceil(fit.height))
        guard size.width > 0, size.height > 0 else { throw NSError(domain: "Invalid geometry \(spec.id) \(size)", code: 1) }
        let view = base.frame(width: size.width, height: size.height, alignment: .topLeading)
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let suffix = fontScale == 1 ? "" : "-130"
        let name = "\(spec.id)-\(light ? "light" : "dark")\(suffix).png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": spec.id + suffix + (fontScale == 1 ? "" : (light ? "-light" : "-dark")),
            "title": spec.title + (fontScale == 1 ? "" : " (글자 130%)"), "note": spec.note, "file": name,
            "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
            "scale": fontScale, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
