import AppKit
import SwiftUI
@testable import Picky

// Proposal only. Production code is unchanged.
//
// The chrome Picky draws outside its windows: the Quick Input composer with its recent conversation card, the cursor overlay
// (reply bubble, activity, question, waiting dots), and the stop pill at the top of the screen while Picky works.
//
// Round 1 (2026-12-07) compared three directions, A 정돈, B 중립, C 카드; commit 634758c7 holds that source. The user chose C
// for both surfaces, asked for a lighter Quick Input with smaller parts and a translucent recent conversation card, and asked
// for proposals for the stop pill. This file is round 2: the confirmed overlay, two lighter takes of the Quick Input card, and
// three takes of the stop pill on the same surface. Every board shows production ("현재") for comparison.
//
// Applied 2026-12-07: the overlay (C), Quick Input C-1, and stop pill 가 are in the app. Since then the "현재" tiles render
// the applied result, so a "현재" tile beside its proposal shows how close production came; the notes on the boards still
// describe the look before, which the first two commits of this folder can render.
//
// Production views mounted as they are ("현재")
//   QuickInputPanelView with its view model, PickyCursorResponseBubbleView, PickyMainActivityChipStackView,
//   PickyMainCancelPillView with its view model.
// Reused inside the proposals
//   PickyCursorResponseBubbleLayout (wrapping, the 8-line window, the reading highlight ranges: only the text colors are
//   swapped), PickyGrowingTextEditor, PickyMainAgentTranscriptRow, QuickInputPanelLayout and QuickInputHistoryPolicy constants,
//   PickyThemeGlyph (.pickle), the mascot asset, DS and PickyHUDTypography tokens, the existing overlay.mainCancel strings.
// Redrawn from production values because the production views are private
//   the mascot at rest (PickyCursorMascotView), the waiting dots (CursorWaitingIndicatorView, one frame), the history card
//   (QuickInputHistoryCard, without its scroll view).
// The desktop under everything is a fixture standing in for another app.

// MARK: - Fixtures

enum Fx {
    static let short = "빌드가 통과했어요. 바뀐 파일은 3개예요."
    static let long = """
    결제 모듈 리팩터링을 살펴봤어요. `PaymentService`가 재시도와 로깅을 함께 들고 있어서 두 군데로 나누는 게 좋겠어요.

    먼저 재시도 정책을 별도 타입으로 빼고, 기존 테스트가 그대로 통과하는지 확인할게요. 그다음 로깅을 미들웨어로 옮기면 서비스 본문은 절반쯤으로 줄어요. 지금 바로 피클에 맡길까요?
    """
    static let reading = PickyResponseReadingPosition(
        current: "먼저 재시도 정책을 별도 타입으로 빼고, 기존 테스트가 그대로 통과하는지 확인할게요.",
        upcoming: ["그다음 로깅을 미들웨어로 옮기면 서비스 본문은 절반쯤으로 줄어요.", "지금 바로 피클에 맡길까요?"]
    )
    static let draft = "이 PR 요약해줘"
    static let longDraft = "이 화면에 보이는 PR에서 결제 재시도 로직이 바뀐 부분만 골라서 요약해 주고, 테스트가 빠진 곳이 있으면 같이 알려줘"
    static let pickleLabel = "결제 모듈 리팩터링"
    static let history: [PickyMainAgentMessage] = [
        .init(role: .user, text: "오늘 일정 알려줘", createdAt: Date(timeIntervalSince1970: 1_796_600_000)),
        .init(role: .assistant, text: "오늘은 **2시 디자인 리뷰**와 4시 30분 주간 회의가 있어요. 리뷰 자료는 아직 올라오지 않았어요.",
              createdAt: Date(timeIntervalSince1970: 1_796_600_004)),
    ]
    static let chips: [PickyMainActivityChipModel] = [
        .init(category: .thinking, label: "생각 중…", detail: "캘린더부터 확인", isRunning: true),
        .init(category: .normal, label: "read", detail: "PaymentService.swift", isRunning: true),
    ]
    static let pickleChips: [PickyMainActivityChipModel] = [
        .init(category: .pickle, label: "피클 만들기", detail: "결제 모듈 리팩터링", isRunning: true),
    ]
    /// Production `PickyCursorStyle` defaults (private there).
    static let mascotSize: CGFloat = 25
    static let mascotFrame: CGFloat = 39
    static let mascotBlue = DS.Colors.overlayCursorBlue
    static let mascotAmber = Color(hex: "#FFB224")
    /// Production gaps of `PickyCursorBubblePlacementLayout` beside the mascot.
    static let bubbleGap = CGSize(width: 12, height: 20)
    static let overlayStageWidth: CGFloat = 460
    static let quickInputStageWidth: CGFloat = 380
    /// The stop pill's panel is 360pt wide in production (`PickyMainCancelPillPanelManager.panelSize`).
    static let pillPanelWidth: CGFloat = 360
}

// MARK: - Desktop fixture

/// Another app's window under the chrome: a page of body text. Its tone follows the scene's appearance, so each proposal is
/// judged on a light and on a dark desktop. Real words, not bars: a bar that happened to sit at a pill's edge read as an
/// underline that belonged to the proposal.
struct DesktopBackdrop: View {
    @Environment(\.colorScheme) private var scheme

    private static let page = String(repeating: "분기 회고 초안입니다. 지난 석 달 동안 결제 모듈의 재시도 정책을 정리했고, 로그 수집을 미들웨어로 옮겼습니다. 다음 분기에는 정산 배치를 나누고 알림 설정 화면을 다시 만들 계획입니다. 일정과 담당은 아래 표를 참고해 주세요. ", count: 12)

    var body: some View {
        let paper = scheme == .dark ? Color(hex: "#1B1D22") : Color(hex: "#FBFBFA")
        let ink = scheme == .dark ? Color.white.opacity(0.22) : Color.black.opacity(0.26)
        let wall = scheme == .dark ? Color(hex: "#0E0F12") : Color(hex: "#DDE1E6")
        GeometryReader { proxy in
            Text(Self.page)
                .font(PickyHUDTypography.supporting)
                .lineSpacing(DS.Spacing.space1)
                .foregroundStyle(ink)
                // Laid out whole and faded out at the page's end: no ellipsis, and no half-cut line that reads as a rule.
                .fixedSize(horizontal: false, vertical: true)
                .padding(DS.Spacing.space4)
                .frame(width: proxy.size.width - DS.Spacing.space4, height: proxy.size.height - DS.Spacing.space4, alignment: .topLeading)
                .clipped()
                .mask(VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: DS.Spacing.space6)
                    Color.clear.frame(height: DS.Spacing.space1)
                })
                .background(paper)
                .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous))
                .frame(width: proxy.size.width, height: proxy.size.height)
                .background(wall)
        }
    }
}

// MARK: - Shared pieces

struct MascotGlyph: View {
    static let image: NSImage? = Bundle(for: QuickInputPanelViewModel.self).image(forResource: "PickyCursorNormal")
    var body: some View {
        if let image = Self.image {
            Image(nsImage: image).resizable().renderingMode(.template).scaledToFit()
        }
    }
}

/// The cursor mascot at rest, with production `PickyCursorStyle` values.
struct Mascot: View {
    var tint: Color = Fx.mascotBlue
    var body: some View {
        MascotGlyph().foregroundStyle(tint).frame(width: Fx.mascotSize, height: Fx.mascotSize)
            .frame(width: Fx.mascotFrame, height: Fx.mascotFrame)
            .shadow(color: tint.opacity(0.6), radius: 4) // design-token-exception: production PickyCursorStyle outer shadow
    }
}

func symbol(_ name: String) -> Text { Text(Image(systemName: name)) }

extension View {
    /// The card surface the confirmed overlay shares with Quick Input: the production pill's fill, border, and two shadows.
    func cardSurface(radius: CGFloat, opacity: Double = 0.97, border: Color = DS.Colors.borderSubtle.opacity(0.55)) -> some View {
        background(
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(DS.Colors.surface1.opacity(opacity))
                .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(border, lineWidth: 0.8))
                .shadow(color: Color.black.opacity(QuickInputPanelLayout.mainShadowOpacity),
                        radius: QuickInputPanelLayout.mainShadowRadius, y: QuickInputPanelLayout.mainShadowYOffset)
                .shadow(color: Color.black.opacity(QuickInputPanelLayout.tightShadowOpacity),
                        radius: QuickInputPanelLayout.tightShadowRadius, y: QuickInputPanelLayout.tightShadowYOffset)
        )
    }
}

/// A key name in a small rounded box. `isPressed` fills it, for the first of two presses.
struct Keycap: View {
    var label = "esc"
    var isPressed = false
    var tint: Color = DS.Colors.textTertiary
    var body: some View {
        Text(verbatim: label).font(PickyHUDTypography.minimumMonospacedMedium).foregroundStyle(tint)
            .fixedSize()
            .padding(.horizontal, DS.Spacing.space1)
            .frame(height: 16)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact - 2, style: .continuous).fill(tint.opacity(isPressed ? 0.18 : 0)))
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.compact - 2, style: .continuous).stroke(tint.opacity(0.45), lineWidth: 0.8))
    }
}

/// The production screen-context icon: a display, cut by a slash while no screen is sent (SF Symbols has no display.slash).
struct ScreenGlyph: View {
    let isIncluded: Bool
    let font: Font
    var body: some View {
        symbol("display").font(font)
            .overlay {
                if !isIncluded {
                    GeometryReader { proxy in
                        let slash = Path { path in
                            path.move(to: .zero)
                            path.addLine(to: CGPoint(x: proxy.size.width, y: proxy.size.height))
                        }
                        slash.stroke(DS.Colors.surface1, style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
                        slash.stroke(style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
                    }
                }
            }
    }
}

// MARK: - Cursor overlay (C, confirmed)

/// The mascot with what `PickyCursorBubblePlacementLayout` puts around it: activity above-right, the bubble below-right, at
/// the production gaps.
struct CursorStage<Activity: View, Bubble: View>: View {
    var mascotTint: Color = Fx.mascotBlue
    @ViewBuilder var activity: Activity
    @ViewBuilder var bubble: Bubble

    /// From the mascot frame's leading edge to the bubble: half the frame plus the horizontal gap.
    private var bubbleLeading: CGFloat { Fx.mascotFrame / 2 + Fx.bubbleGap.width }

    var body: some View {
        VStack(alignment: .leading, spacing: Fx.bubbleGap.height - Fx.mascotFrame / 2) {
            activity.padding(.leading, bubbleLeading)
            Mascot(tint: mascotTint)
            bubble.padding(.leading, bubbleLeading)
        }
        .padding(DS.Spacing.space4)
        .padding(.bottom, DS.Spacing.space2)
        .frame(width: Fx.overlayStageWidth, alignment: .leading)
        .background(DesktopBackdrop())
    }
}

/// The production bubble's text, laid out by the production layout, with the text colors swapped.
struct BubbleText: View {
    let layout: PickyCursorResponseBubbleLayout

    var body: some View {
        let metrics = layout.metrics
        VStack(alignment: .leading, spacing: metrics.lineSpacing + metrics.paragraphSpacing) {
            ForEach(Array(layout.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                Text(recolored(paragraph)).lineSpacing(metrics.lineSpacing).fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(.system(size: metrics.fontSize, weight: .medium)) // design-token-exception: user-chosen reply text size step drives the bubble layout metrics
        .foregroundColor(DS.Colors.textPrimary)
        .multilineTextAlignment(.leading)
        .frame(width: layout.textWidth, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func recolored(_ paragraph: AttributedString) -> AttributedString {
        var result = paragraph
        for run in paragraph.runs {
            if run.swiftUI.foregroundColor == PickyCursorResponseBubbleLayout.unreadTextColor {
                result[run.range].swiftUI.foregroundColor = DS.Colors.textSecondary
            } else if run.swiftUI.foregroundColor == PickyCursorResponseBubbleLayout.readingTextColor {
                result[run.range].swiftUI.foregroundColor = DS.Colors.textPrimary
            }
        }
        return result
    }
}

struct ReplyCard: View {
    let layout: PickyCursorResponseBubbleLayout
    let isReadAloud: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: DS.Spacing.space1) {
                MascotGlyph().foregroundStyle(DS.Colors.accentText).frame(width: 12, height: 12)
                Text(PickyMainAgentNamePolicy.defaultName).font(PickyHUDTypography.statusSemibold).foregroundStyle(DS.Colors.textSecondary)
                if isReadAloud {
                    symbol("speaker.wave.2.fill").font(PickyHUDTypography.meta).foregroundStyle(DS.Colors.textTertiary)
                }
            }
            BubbleText(layout: layout)
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .cardSurface(radius: DS.CornerRadius.panel)
    }
}

struct ActivityCard: View {
    let models: [PickyMainActivityChipModel]
    let isQuestionPending: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if isQuestionPending {
                HStack(spacing: 6) {
                    symbol("questionmark.circle.fill").font(PickyHUDTypography.statusSemibold)
                    Text(L10n.t("overlay.question.waiting")).font(PickyHUDTypography.statusMedium)
                }
                .foregroundStyle(DS.Colors.warningText)
            } else {
                ForEach(Array(models.enumerated()), id: \.offset) { index, model in
                    ActivityLine(model: model).opacity(index == 0 && models.count > 1 ? 0.55 : 1)
                }
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .frame(minWidth: 132, maxWidth: 300, alignment: .leading)
        .fixedSize()
        .cardSurface(radius: DS.CornerRadius.surface)
    }
}

/// One activity as a line of the card: the chip's indicator, label, and detail on the card's own surface.
struct ActivityLine: View {
    let model: PickyMainActivityChipModel
    var body: some View {
        HStack(spacing: 6) {
            indicator.frame(width: 13)
            Text(model.label).font(PickyHUDTypography.statusMedium).foregroundStyle(DS.Colors.textPrimary).lineLimit(1)
            if let detail = model.detail {
                Text(detail).font(PickyHUDTypography.statusMonospacedMedium).foregroundStyle(DS.Colors.textTertiary).lineLimit(1)
            }
        }
    }

    @ViewBuilder private var indicator: some View {
        switch model.category {
        case .thinking:
            HStack(spacing: 2) { ForEach(0..<3, id: \.self) { _ in Circle().fill(DS.Colors.textSecondary).frame(width: 3, height: 3) } }
        case .pickle:
            PickyThemeGlyph(slot: .pickle, tint: DS.Colors.accentText).frame(width: 11, height: 11)
        case .normal:
            Circle().fill(DS.Colors.info).frame(width: 6, height: 6)
        }
    }
}

/// The confirmed dots, drawn before production had them. Production's are `CursorWaitingIndicatorView`.
struct WaitingDots: View {
    var body: some View {
        HStack(spacing: DS.Spacing.space1) {
            ForEach(0..<3, id: \.self) { index in
                Circle().fill(DS.Colors.textSecondary.opacity(index == 1 ? 0.95 : 0.55)).frame(width: 4, height: 4)
            }
        }
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, 5.5) // design-token-exception: production CursorWaitingIndicatorView inset
        .cardSurface(radius: DS.CornerRadius.surface)
    }
}

enum OverlayScene: String, CaseIterable {
    case short, reading, working, pickle, question, dots

    var caption: String {
        switch self {
        case .short: "짧은 답"
        case .reading: "긴 답 · 소리 내어 읽는 문장 강조"
        case .working: "작업 중 · 생각과 도구"
        case .pickle: "작업 중 · 피클 만들기"
        case .question: "질문 대기(질문 패널은 다른 화면)"
        case .dots: "커서 버디를 숨겼을 때의 대기 점"
        }
    }
}

@MainActor
struct OverlayStage: View {
    let isProposal: Bool
    let scene: OverlayScene

    var body: some View {
        switch scene {
        case .short:
            CursorStage { EmptyView() } bubble: { bubble(Fx.short, reading: nil) }
        case .reading:
            CursorStage { EmptyView() } bubble: { bubble(Fx.long, reading: Fx.reading) }
        case .working:
            CursorStage(mascotTint: Fx.mascotAmber) { activity(Fx.chips, question: false) } bubble: { EmptyView() }
        case .pickle:
            CursorStage(mascotTint: Fx.mascotAmber) { activity(Fx.pickleChips, question: false) } bubble: { EmptyView() }
        case .question:
            CursorStage { activity([], question: true) } bubble: { EmptyView() }
        case .dots:
            CursorStage { EmptyView() } bubble: {
                if isProposal { WaitingDots().fixedSize() } else { CursorWaitingIndicatorView() }
            }
        }
    }

    @ViewBuilder
    private func bubble(_ text: String, reading: PickyResponseReadingPosition?) -> some View {
        let layout = PickyCursorResponseBubbleLayout(sourceText: text).emphasizing(reading)
        if isProposal { ReplyCard(layout: layout, isReadAloud: reading != nil) } else { PickyCursorResponseBubbleView(layout: layout, isReadAloud: reading != nil) }
    }

    @ViewBuilder
    private func activity(_ models: [PickyMainActivityChipModel], question: Bool) -> some View {
        if isProposal {
            ActivityCard(models: models, isQuestionPending: question)
        } else {
            PickyMainActivityChipStackView(presentation: .init(models: models, isQuestionPending: question))
        }
    }
}

// MARK: - Quick Input

struct QuickInputState {
    var draft = ""
    var recipient: QuickInputRecipientProjection = .main
    var screens = 1
    var history: [PickyMainAgentMessage] = []
    var sending = false
    var error: String?

    var pickleLabel: String? {
        if case .pickle(_, let label) = recipient { return label }
        return nil
    }
    var isEmpty: Bool { draft.isEmpty }
    var screenLabel: String { screens == 0 ? "화면 포함 안 함" : screens == 1 ? "화면 포함" : "화면 \(screens)개 포함" }
}

enum QuickInputVariant: String {
    case current
    /// Round 1's C: the two-row card with the conversation in the same solid card.
    case round1
    /// The same rows with smaller parts.
    case small
    /// Send beside the text, and one caption line under it.
    case caption

    var title: String {
        switch self {
        case .current: "현재"
        case .round1: "이전 C안"
        case .small: "C-1 작게"
        case .caption: "C-2 캡션 줄"
        }
    }

    var note: String {
        switch self {
        case .current, .round1: ""
        case .small:
            "이전 C안의 구조(위는 글, 아래는 상태와 버튼)는 그대로 두고 부품을 줄였습니다. 받는 쪽은 배경 없는 작은 글자, 화면 포함은 18pt 알약, esc는 16pt 키 모양, 보내기는 28→22pt. 모서리는 지금 캡슐과 같은 20이라 한 줄일 때 둥글게 보입니다. 높이 66→58pt. 최근 대화는 지금처럼 반투명 카드가 따로 위에 뜹니다."
        case .caption:
            "가장 가벼운 쪽. 보내기를 글 옆으로 올리고, 아래에는 받는 쪽·화면 포함·esc를 한 줄 캡션으로 둡니다. 높이 53pt로 지금 캡슐(40pt)에 캡션 한 줄을 더한 정도입니다. 화면 포함은 배경 없이 파란 글자라 누를 수 있다는 표시가 C-1보다 약합니다."
        }
    }
}

struct DraftField: View {
    let state: QuickInputState
    @State private var isFocused = false
    var body: some View {
        let prompt = state.recipient.prompt(mainAgentName: PickyMainAgentNamePolicy.defaultName)
        PickyGrowingTextEditor(
            text: .constant(state.draft), placeholder: prompt, lines: 1...QuickInputPanelLayout.maxDraftLines,
            fontSize: PickyHUDTypography.bodyNSFont(fontScale: 1).pointSize, fontWeight: .medium, textColor: DS.Colors.textPrimary,
            placeholderColor: Color(nsColor: .placeholderTextColor), accessibilityLabel: prompt, isFocused: $isFocused)
    }
}

struct SendButton: View {
    let state: QuickInputState
    var size: CGFloat = 28
    var body: some View {
        let disabled = state.sending || state.isEmpty
        Group {
            if state.sending {
                ProgressView().controlSize(.small).scaleEffect(size < 26 ? 0.8 : 1)
            } else {
                symbol("arrow.up").font(size < 26 ? PickyHUDTypography.statusSemibold : PickyHUDTypography.supportingSemibold).bold()
            }
        }
        .frame(width: size, height: size)
        .foregroundColor(disabled ? DS.Colors.textTertiary : Color.white)
        .background(Circle().fill(disabled ? DS.Colors.borderSubtle.opacity(0.7) : DS.Colors.accent))
    }
}

/// Who the draft goes to: the mascot and the main agent's name, or the Pickle's glyph and name.
struct RecipientLabel: View {
    let state: QuickInputState
    let font: Font
    var body: some View {
        HStack(spacing: DS.Spacing.space1) {
            if state.pickleLabel == nil {
                MascotGlyph().foregroundStyle(DS.Colors.accentText).frame(width: 11, height: 11)
            } else {
                PickyThemeGlyph(slot: .pickle, tint: DS.Colors.accentText).frame(width: 10, height: 10)
            }
            Text(state.pickleLabel ?? PickyMainAgentNamePolicy.defaultName).font(font).foregroundStyle(DS.Colors.textSecondary)
                .lineLimit(1).truncationMode(.tail)
        }
    }
}

/// The history card above the composer, rebuilt from production rows and constants (the production card is private).
struct HistoryCard: View {
    enum Fade { case production, shallow }
    let messages: [PickyMainAgentMessage]
    let fade: Fade

    /// The horizontal inset of the production card's transcript column.
    static let columnInset: CGFloat = 14

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
        HistoryRows(messages: messages)
            .frame(height: QuickInputHistoryPolicy.defaultCardHeight - QuickInputHistoryPolicy.cardVerticalPadding, alignment: .top)
            .padding(.vertical, QuickInputPanelLayout.historyVerticalPadding)
            .clipShape(shape)
            .background(
                shape.fill(DS.Colors.surface1.opacity(QuickInputPanelLayout.historyLightweightSurfaceOpacity))
                    .overlay(shape.stroke(DS.Colors.borderSubtle.opacity(0.35), lineWidth: 0.8))
            )
            .mask(mask)
            // The production section always reserves the "새 대화" row above the card.
            .padding(.top, QuickInputPanelLayout.historyActionReservedHeight)
    }

    private var mask: LinearGradient {
        switch fade {
        case .production:
            LinearGradient(stops: [
                .init(color: .black.opacity(0), location: 0),
                .init(color: .black.opacity(0), location: QuickInputPanelLayout.historyDissolveHiddenLocation),
                .init(color: .black.opacity(QuickInputPanelLayout.historyDissolveMidOpacity), location: QuickInputPanelLayout.historyDissolveMidLocation),
                .init(color: .black, location: QuickInputPanelLayout.historyDissolveCrispLocation),
                .init(color: .black, location: 1),
            ], startPoint: .top, endPoint: .bottom)
        case .shallow:
            LinearGradient(stops: [
                .init(color: .black.opacity(0.25), location: 0),
                .init(color: .black, location: 0.3),
                .init(color: .black, location: 1),
            ], startPoint: .top, endPoint: .bottom)
        }
    }
}

struct HistoryRows: View {
    let messages: [PickyMainAgentMessage]
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(messages) { PickyMainAgentTranscriptRow(message: $0) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, HistoryCard.columnInset)
    }
}

struct QuickInputProposal: View {
    let variant: QuickInputVariant
    let state: QuickInputState
    var fade: HistoryCard.Fade = .production

    private var showsHistory: Bool { state.recipient.showsMainAgentHistory && !state.history.isEmpty }
    private let inset = HistoryCard.columnInset

    var body: some View {
        VStack(alignment: .leading, spacing: QuickInputPanelLayout.historyPillSpacing) {
            switch variant {
            case .current:
                EmptyView()
            case .round1:
                round1
            case .small:
                if showsHistory { HistoryCard(messages: state.history, fade: fade) }
                small
            case .caption:
                if showsHistory { HistoryCard(messages: state.history, fade: fade) }
                caption
            }
        }
        .frame(width: QuickInputPanelLayout.pillWidth, alignment: .leading)
        .padding(QuickInputPanelLayout.shadowOutset)
    }

    private var errorLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            symbol("exclamationmark.circle.fill").font(PickyHUDTypography.status).foregroundStyle(DS.Colors.destructive)
            Text(state.error ?? "").font(PickyHUDTypography.status).foregroundColor(DS.Colors.destructiveText).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, inset)
    }

    // MARK: C-1

    /// The screen toggle is the one thing in the footer a click changes, so it alone keeps a pill.
    private var screenPill: some View {
        let included = state.screens > 0
        return HStack(spacing: 3) {
            ScreenGlyph(isIncluded: included, font: PickyHUDTypography.minimumSemibold)
            Text(state.screenLabel).font(PickyHUDTypography.metaMedium)
        }
        .foregroundStyle(included ? DS.Colors.accentText : DS.Colors.textTertiary)
        .padding(.horizontal, 6) // design-token-exception: 18pt mini pill; the 8pt step reads as a full-size chip
        .frame(height: 18)
        .background(Capsule(style: .continuous).fill(included ? DS.Colors.accentSubtle : Color.clear))
        .overlay(Capsule(style: .continuous).stroke(included ? Color.clear : DS.Colors.borderSubtle, lineWidth: 0.8))
    }

    private var small: some View {
        VStack(alignment: .leading, spacing: 0) {
            DraftField(state: state)
                .padding(.horizontal, inset)
                .padding(.top, 9) // design-token-exception: with the 16pt line and 5pt gap this keeps the card at 58pt
                .padding(.bottom, 5) // design-token-exception: with the 16pt line and 9pt top this keeps the card at 58pt
            if state.error != nil { errorLine.padding(.bottom, 6) } // design-token-exception: same 6pt rhythm as the footer gap
            HStack(spacing: DS.Spacing.space2) {
                RecipientLabel(state: state, font: PickyHUDTypography.metaMedium).frame(maxWidth: 150, alignment: .leading).fixedSize()
                screenPill
                Spacer(minLength: DS.Spacing.space1)
                Keycap()
                SendButton(state: state, size: 22)
            }
            .padding(.leading, inset)
            .padding(.trailing, 7) // design-token-exception: centers the 22pt send button in the 20pt corner
            .padding(.bottom, 6) // design-token-exception: centers the 22pt send button in the 20pt corner
        }
        .cardSurface(radius: QuickInputPanelLayout.pillCornerRadius, opacity: 0.96)
    }

    // MARK: C-2

    private var caption: some View {
        let included = state.screens > 0
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .bottom, spacing: 6) {
                DraftField(state: state)
                    .padding(.leading, inset)
                    .padding(.top, 9) // design-token-exception: aligns the first line with the 24pt send button's center
                    .padding(.bottom, 5) // design-token-exception: aligns the last line with the 24pt send button's center
                    .frame(maxWidth: .infinity, alignment: .leading)
                SendButton(state: state, size: 24)
                    .padding(.trailing, 6) // design-token-exception: centers the 24pt send button in the 20pt corner
                    .padding(.bottom, 1) // design-token-exception: aligns the 24pt send button with the last text line
            }
            if state.error != nil { errorLine.padding(.bottom, DS.Spacing.space1) }
            HStack(spacing: 5) {
                RecipientLabel(state: state, font: PickyHUDTypography.minimumMedium).frame(maxWidth: 150, alignment: .leading).fixedSize()
                Text(verbatim: "·").font(PickyHUDTypography.minimum).foregroundStyle(DS.Colors.textTertiary)
                HStack(spacing: 3) {
                    ScreenGlyph(isIncluded: included, font: PickyHUDTypography.minimumSemibold)
                    Text(state.screenLabel).font(PickyHUDTypography.minimumMedium)
                }
                .foregroundStyle(included ? DS.Colors.accentText : DS.Colors.textTertiary)
                Spacer(minLength: DS.Spacing.space1)
                Keycap()
            }
            .padding(.leading, inset)
            .padding(.trailing, DS.Spacing.space3)
            .padding(.bottom, 7) // design-token-exception: 53pt card; the 8pt step leaves the caption floating above the round corner
        }
        .cardSurface(radius: QuickInputPanelLayout.pillCornerRadius, opacity: 0.96)
    }

    // MARK: Round 1's C, kept for comparison

    private static let historyHeaderHeight: CGFloat = 30

    private var round1: some View {
        let included = state.screens > 0
        return VStack(alignment: .leading, spacing: 0) {
            if showsHistory {
                HStack(spacing: DS.Spacing.space1) {
                    Text(L10n.t("quickInput.recentConversation")).font(PickyHUDTypography.metaSemibold).foregroundStyle(DS.Colors.textTertiary)
                    Spacer(minLength: DS.Spacing.space2)
                    symbol("arrow.counterclockwise").font(PickyHUDTypography.metaSemibold).foregroundStyle(DS.Colors.textSecondary)
                    Text("messages.newSession").font(PickyHUDTypography.statusMedium).foregroundStyle(DS.Colors.textSecondary)
                }
                .padding(.horizontal, inset)
                .frame(height: Self.historyHeaderHeight)
                HistoryRows(messages: state.history)
                    .frame(height: QuickInputHistoryPolicy.defaultCardHeight - Self.historyHeaderHeight - DS.Spacing.space2, alignment: .top)
                    .clipped()
                    .padding(.bottom, DS.Spacing.space2)
                DS.Colors.borderSubtle.opacity(0.55).frame(height: 0.8)
            }
            DraftField(state: state)
                .padding(.horizontal, inset)
                .padding(.top, DS.Spacing.space3)
                .padding(.bottom, DS.Spacing.space2)
            if state.error != nil { errorLine.padding(.bottom, DS.Spacing.space2) }
            HStack(spacing: 6) {
                RecipientLabel(state: state, font: PickyHUDTypography.statusMedium)
                    .padding(.horizontal, DS.Spacing.space2)
                    .frame(height: 22)
                    .frame(maxWidth: 132, alignment: .leading)
                    .fixedSize()
                    .background(Capsule(style: .continuous).fill(DS.Colors.surface3))
                HStack(spacing: DS.Spacing.space1) {
                    ScreenGlyph(isIncluded: included, font: PickyHUDTypography.metaSemibold)
                    Text(state.screenLabel).font(PickyHUDTypography.statusMedium)
                }
                .foregroundStyle(included ? DS.Colors.accentText : DS.Colors.textTertiary)
                .padding(.horizontal, DS.Spacing.space2)
                .frame(height: 22)
                .background(Capsule(style: .continuous).fill(included ? DS.Colors.accentSubtle : Color.clear))
                .overlay(Capsule(style: .continuous).stroke(included ? Color.clear : DS.Colors.borderSubtle, lineWidth: 0.8))
                Spacer(minLength: DS.Spacing.space1)
                Text(verbatim: "esc").font(PickyHUDTypography.metaMedium).foregroundStyle(DS.Colors.textTertiary)
                    .frame(width: 28, height: 18)
                    .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 0.8))
                SendButton(state: state, size: 26)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.bottom, DS.Spacing.space2)
        }
        .cardSurface(radius: DS.CornerRadius.panel, opacity: 0.96)
    }
}

@MainActor
struct QuickInputStage: View {
    let variant: QuickInputVariant
    let state: QuickInputState
    var fade: HistoryCard.Fade = .production

    var body: some View {
        Group {
            if variant == .current { current } else { QuickInputProposal(variant: variant, state: state, fade: fade) }
        }
        .padding(.top, DS.Spacing.space4)
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.bottom, DS.Spacing.space2)
        .frame(width: Fx.quickInputStageWidth, alignment: .leading)
        .background(DesktopBackdrop())
    }

    private var current: some View {
        let model = QuickInputPanelViewModel()
        model.beginPresentation(recipient: state.recipient)
        model.draftText = state.draft
        model.screenContextIncludedCount = state.screens
        model.recentMessages = state.history
        model.isSending = state.sending
        model.errorMessage = state.error
        return QuickInputPanelView(viewModel: model, tasks: PickyMainTaskStore()).fixedSize(horizontal: false, vertical: true)
    }
}

enum QuickInputScene: String, CaseIterable {
    case empty, typing, wrapped, pickle, history, sending, failed

    var caption: String {
        switch self {
        case .empty: "빈 입력 · 화면 1개 포함"
        case .typing: "입력 중"
        case .wrapped: "긴 초안(줄바꿈) · 화면 2개 포함"
        case .pickle: "받는 쪽이 피클 · 화면 포함 안 함"
        case .history: "최근 대화와 함께"
        case .sending: "보내는 중"
        case .failed: "전송 실패"
        }
    }

    var state: QuickInputState {
        switch self {
        case .empty: .init()
        case .typing: .init(draft: Fx.draft)
        case .wrapped: .init(draft: Fx.longDraft, screens: 2)
        case .pickle: .init(draft: "테스트도 같이 돌려줘", recipient: .pickle(sessionID: "p", label: Fx.pickleLabel), screens: 0)
        case .history: .init(draft: Fx.draft, history: Fx.history)
        case .sending: .init(draft: Fx.draft, sending: true)
        case .failed: .init(draft: Fx.draft, error: "Picky에 연결하지 못했어요. 다시 보내 주세요.")
        }
    }
}

// MARK: - Stop pill (top of the screen while Picky works)

enum StopPillVariant: String, CaseIterable {
    case current
    /// One capsule: stop with its key hint, a divider, close reply.
    case joined
    /// Production's two capsules and caption on the card surface.
    case reskinned
    /// One capsule that starts with what Picky is doing.
    case status

    var title: String {
        switch self {
        case .current: "현재"
        case .joined: "가. 한 캡슐"
        case .reskinned: "나. 표면만 교체"
        case .status: "다. 상태가 앞에"
        }
    }

    var note: String {
        switch self {
        case .current:
            "production PickyMainCancelPillView 그대로입니다. 2026-12-07에 '가'를 적용해서 지금은 그 결과가 그려집니다. 그 전에는 남색 바탕 캡슐 둘과 그 아래 설명 캡슐, 세 조각이 따로 떠 있었습니다."
        case .joined:
            "세 조각을 캡슐 하나로. '혹은 esc ×2로 중지' 설명 줄을 없애고 키 모양 esc ×2를 '작업 중지' 옆에 붙였습니다. 확정한 말풍선과 같은 표면이라 라이트·다크를 따릅니다. esc를 한 번 누르면 그 칸만 파랗게 바뀌어 한 번 더 누르라는 안내가 됩니다. '응답 닫기'의 설명은 지금처럼 올렸을 때만 아래에 뜹니다."
        case .reskinned:
            "배치와 문구는 지금 그대로, 표면과 글자색만 말풍선과 맞췄습니다. 바뀌는 것이 가장 적지만 세 조각이 따로 뜨는 것도 그대로입니다."
        case .status:
            "'가'의 앞에 마스코트와 '작업 중'을 붙였습니다. 커서에서 떨어진 화면 위쪽에서 이 알약이 무엇의 것인지 보이지만, 커서 옆 활동 표시와 같은 말을 한 번 더 하고 폭이 60pt쯤 늘어납니다."
        }
    }
}

enum StopPillScene: String, CaseIterable {
    case rest, dismissHover, escapeArmed, replyDismissed, cancelled

    var caption: String {
        switch self {
        case .rest: "기본"
        case .dismissHover: "'응답 닫기'에 포인터를 올림"
        case .escapeArmed: "esc를 한 번 누름"
        case .replyDismissed: "응답을 닫은 직후"
        case .cancelled: "중지한 직후"
        }
    }

    var state: PickyMainCancelPillState {
        switch self {
        case .rest, .dismissHover, .replyDismissed: .rest
        case .escapeArmed: .escapeArmed
        case .cancelled: .cancelled
        }
    }

    var replyControl: PickyMainCancelReplyControl {
        switch self {
        case .rest, .dismissHover, .escapeArmed: .available
        case .replyDismissed: .dismissedConfirmation
        case .cancelled: .hidden
        }
    }
}

struct StopPillProposal: View {
    let variant: StopPillVariant
    let scene: StopPillScene

    private let font = PickyHUDTypography.labelMedium
    private let height: CGFloat = 28
    private var isArmed: Bool { scene == .escapeArmed }
    private var isCancelled: Bool { scene == .cancelled }

    var body: some View {
        VStack(spacing: 5) {
            switch variant {
            case .current: EmptyView()
            case .joined, .status: joined
            case .reskinned: reskinned
            }
            caption
        }
        .fixedSize()
    }

    private func stopIcon(_ color: Color) -> some View {
        RoundedRectangle(cornerRadius: 2, style: .continuous).fill(color).frame(width: 7, height: 7) // design-token-exception: production stop glyph radius
    }

    /// The stop control's words: what a click does, what one more press of Escape does, or that it stopped.
    @ViewBuilder private func stopLabel(showsKeyHint: Bool) -> some View {
        if isCancelled {
            HStack(spacing: 6) {
                stopIcon(DS.Colors.textTertiary)
                Text(L10n.t("overlay.mainCancel.cancelled")).fixedSize()
            }
            .foregroundStyle(DS.Colors.textTertiary)
        } else if isArmed {
            HStack(spacing: 6) {
                stopIcon(DS.Colors.accentText)
                Keycap(isPressed: true, tint: DS.Colors.accentText)
                Text(L10n.t("overlay.mainCancel.escapeArmed")).fixedSize()
            }
            .foregroundStyle(DS.Colors.accentText)
        } else {
            HStack(spacing: 6) {
                stopIcon(DS.Colors.textPrimary)
                Text(L10n.t("overlay.mainCancel.stop")).fixedSize()
                if showsKeyHint {
                    HStack(spacing: 3) {
                        Keycap()
                        Text(verbatim: "×2").font(PickyHUDTypography.minimumMedium).foregroundStyle(DS.Colors.textTertiary).fixedSize()
                    }
                    .padding(.leading, 2) // design-token-exception: sets the key hint a little apart from the label it explains
                }
            }
            .foregroundStyle(DS.Colors.textPrimary)
        }
    }

    @ViewBuilder private var replyLabel: some View {
        switch scene.replyControl {
        case .available:
            Text(L10n.t("overlay.mainCancel.dismissReply")).fixedSize()
                .foregroundStyle(scene == .dismissHover ? DS.Colors.textPrimary : DS.Colors.textSecondary)
        case .dismissedConfirmation:
            HStack(spacing: 5) {
                symbol("checkmark").font(PickyHUDTypography.minimumSemibold)
                Text(L10n.t("overlay.mainCancel.replyDismissed")).fixedSize()
            }
            .foregroundStyle(DS.Colors.textTertiary)
        case .hidden:
            EmptyView()
        }
    }

    private var divider: some View { DS.Colors.borderStrong.frame(width: 1, height: 14) }

    private var joined: some View {
        HStack(spacing: 0) {
            if variant == .status, !isCancelled {
                HStack(spacing: 5) {
                    MascotGlyph().foregroundStyle(Fx.mascotAmber).frame(width: 13, height: 13)
                    Text(L10n.t("hud.liveStep.working")).fixedSize().foregroundStyle(DS.Colors.textSecondary)
                }
                .padding(.leading, DS.Spacing.space3)
                .padding(.trailing, DS.Spacing.space2)
                divider
            }
            stopLabel(showsKeyHint: true)
                .padding(.horizontal, DS.Spacing.space3)
                .frame(height: height)
                .background(isArmed ? DS.Colors.accentSubtle : Color.clear)
            if scene.replyControl != .hidden {
                divider
                replyLabel
                    .padding(.horizontal, DS.Spacing.space3)
                    .frame(height: height)
                    .background(scene == .dismissHover ? DS.Colors.surface3 : Color.clear)
            }
        }
        .font(font)
        .lineLimit(1)
        .clipShape(Capsule(style: .continuous))
        .cardSurface(radius: DS.CornerRadius.pill)
    }

    private var reskinned: some View {
        HStack(spacing: 6) {
            stopLabel(showsKeyHint: false)
                .padding(.horizontal, DS.Spacing.space3)
                .frame(height: height)
                .background(Capsule(style: .continuous).fill(isArmed ? DS.Colors.accentSubtle : Color.clear))
                .cardSurface(radius: DS.CornerRadius.pill)
            if scene.replyControl != .hidden {
                replyLabel
                    .padding(.horizontal, DS.Spacing.space3)
                    .frame(height: height)
                    .background(Capsule(style: .continuous).fill(scene == .dismissHover ? DS.Colors.surface3 : Color.clear))
                    .cardSurface(radius: DS.CornerRadius.pill)
            }
        }
        .font(font)
        .lineLimit(1)
    }

    /// Under the pill. 나 keeps the Escape line production had at rest; 가 and 다 say it inside the pill, so only the reply hint is
    /// left. The line's two strings left the catalog when 가 was applied, so they are written here.
    @ViewBuilder private var caption: some View {
        if scene == .dismissHover {
            captionSurface { Text(L10n.t("overlay.mainCancel.dismissReplyHint")).fixedSize() }
        } else if variant == .reskinned, scene == .rest || scene == .replyDismissed {
            captionSurface {
                HStack(spacing: DS.Spacing.space1) {
                    Text(verbatim: "혹은").fixedSize()
                    Keycap(tint: DS.Colors.textSecondary)
                    Text(verbatim: "×2로 중지").fixedSize()
                }
            }
        }
    }

    private func captionSurface(@ViewBuilder _ content: () -> some View) -> some View {
        content()
            .font(PickyHUDTypography.minimum)
            .foregroundStyle(DS.Colors.textSecondary)
            .lineLimit(1)
            .padding(.horizontal, DS.Spacing.space2)
            .frame(height: 22)
            .cardSurface(radius: DS.CornerRadius.pill)
    }
}

@MainActor
struct StopPillStage: View {
    let variant: StopPillVariant
    let scene: StopPillScene

    /// Room for the pill and one caption line, so every tile is the same height whether the caption shows or not.
    private static let contentHeight: CGFloat = 58

    var body: some View {
        Group {
            if variant == .current { current } else { StopPillProposal(variant: variant, scene: scene) }
        }
        .frame(width: Fx.pillPanelWidth, height: Self.contentHeight, alignment: .top)
        .padding(.vertical, DS.Spacing.space4)
        .padding(.horizontal, DS.Spacing.space2)
        .background(DesktopBackdrop())
    }

    private var current: some View {
        let model = PickyMainCancelPillViewModel()
        model.state = scene.state
        model.replyControl = scene.replyControl
        model.isDismissReplyHovered = scene == .dismissHover
        return PickyMainCancelPillView(viewModel: model, onHoverChanged: { _ in }, onCancel: {}, onDismissReplyHoverChanged: { _ in }, onDismissReply: {})
    }
}

// MARK: - Boards

struct Tile<Content: View>: View {
    let caption: String
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(caption).font(PickyHUDTypography.statusSemibold).foregroundStyle(DS.Colors.textSecondary)
            content
        }
    }
}

/// Every state of one variant, stacked.
@MainActor
struct StateBoard<Scene: Hashable, Stage: View>: View {
    let scenes: [Scene]
    let caption: (Scene) -> String
    @ViewBuilder var stage: (Scene) -> Stage

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space5) {
            ForEach(scenes, id: \.self) { scene in Tile(caption: caption(scene)) { stage(scene) } }
        }
        .padding(DS.Spacing.space5)
        .background(DS.Colors.background)
    }
}

/// Four takes of one state in a 2×2 grid, for the first look.
@MainActor
struct CompareBoard<A: View, B: View, C: View, D: View>: View {
    let captions: [String]
    @ViewBuilder var first: A
    @ViewBuilder var second: B
    @ViewBuilder var third: C
    @ViewBuilder var fourth: D

    var body: some View {
        Grid(alignment: .topLeading, horizontalSpacing: DS.Spacing.space5, verticalSpacing: DS.Spacing.space5) {
            GridRow { Tile(caption: captions[0]) { first }; Tile(caption: captions[1]) { second } }
            GridRow { Tile(caption: captions[2]) { third }; Tile(caption: captions[3]) { fourth } }
        }
        .padding(DS.Spacing.space5)
        .background(DS.Colors.background)
    }
}

// MARK: - Render

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)
        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let historyState = QuickInputScene.history.state
            let pickleState = QuickInputScene.pickle.state
            var boards: [(id: String, title: String, note: String, view: AnyView)] = [
                ("01-quick-input-compare", "퀵인풋 한눈에 · 최근 대화와 함께",
                 "왼쪽 위가 이전 C안입니다. C-1과 C-2는 최근 대화를 지금처럼 반투명 카드로 따로 띄웁니다(스크롤하면 진해지고 '새 대화'가 뜨는 동작도 지금 그대로). 오른쪽 아래는 C-1에서 카드 위쪽 흐림만 얕게 한 것으로, 마지막에 보낸 말이 읽힙니다. 흐림은 C-1·C-2 어느 쪽과도 따로 고를 수 있습니다.",
                 AnyView(CompareBoard(captions: ["이전 C안", "C-1 작게 · 지금의 흐림", "C-2 캡션 줄 · 지금의 흐림", "C-1 작게 · 얕은 흐림"]) {
                     QuickInputStage(variant: .round1, state: historyState)
                 } second: {
                     QuickInputStage(variant: .small, state: historyState)
                 } third: {
                     QuickInputStage(variant: .caption, state: historyState)
                 } fourth: {
                     QuickInputStage(variant: .small, state: historyState, fade: .shallow)
                 })),
                ("02-quick-input-compare-pickle", "퀵인풋 한눈에 · 피클에게 보낼 때",
                 "최근 대화가 없을 때의 크기와 무게를 비교합니다. 높이는 적용 전 캡슐 40pt, 이전 C안 66pt, C-1 58pt, C-2 53pt입니다. C-1을 적용한 뒤로 '현재'는 C-1과 같은 58pt입니다.",
                 AnyView(CompareBoard(captions: ["현재", "이전 C안", "C-1 작게", "C-2 캡션 줄"]) {
                     QuickInputStage(variant: .current, state: pickleState)
                 } second: {
                     QuickInputStage(variant: .round1, state: pickleState)
                 } third: {
                     QuickInputStage(variant: .small, state: pickleState)
                 } fourth: {
                     QuickInputStage(variant: .caption, state: pickleState)
                 })),
                ("03-stop-pill-compare", "상단 알약 한눈에 · 기본",
                 "Picky가 일하는 동안 화면 위쪽 가운데에 뜨는 알약입니다. 왼쪽 위가 지금 모습입니다.",
                 AnyView(CompareBoard(captions: StopPillVariant.allCases.map(\.title)) {
                     StopPillStage(variant: .current, scene: .rest)
                 } second: {
                     StopPillStage(variant: .joined, scene: .rest)
                 } third: {
                     StopPillStage(variant: .reskinned, scene: .rest)
                 } fourth: {
                     StopPillStage(variant: .status, scene: .rest)
                 })),
            ]
            boards.append(("1-quick-input-current", "퀵인풋 · 현재", "production QuickInputPanelView의 전체 상태입니다. C-1을 적용한 결과입니다.", AnyView(
                StateBoard(scenes: QuickInputScene.allCases, caption: \.caption) { QuickInputStage(variant: .current, state: $0.state) })))
            for variant in [QuickInputVariant.small, .caption] {
                boards.append(("1-quick-input-\(variant.rawValue)", "퀵인풋 · \(variant.title)", variant.note, AnyView(
                    StateBoard(scenes: QuickInputScene.allCases, caption: \.caption) { QuickInputStage(variant: variant, state: $0.state) })))
            }
            for variant in StopPillVariant.allCases {
                boards.append(("2-stop-pill-\(variant.rawValue)", "상단 알약 · \(variant.title)", variant.note, AnyView(
                    StateBoard(scenes: StopPillScene.allCases, caption: \.caption) { StopPillStage(variant: variant, scene: $0) })))
            }
            boards.append(("3-overlay-confirmed", "말풍선 오버레이 · C안(확정)",
                "1차에서 고른 그대로입니다. 퀵인풋과 같은 표면을 쓰는 카드로, 말풍선 머리에 이름과 읽는 중 표시가 붙고 활동 칩은 카드 한 장의 줄이 됩니다. 줄바꿈·8줄 창·읽는 문장 강조는 production 레이아웃 그대로입니다.",
                AnyView(StateBoard(scenes: OverlayScene.allCases, caption: \.caption) { OverlayStage(isProposal: true, scene: $0) })))
            boards.append(("3-overlay-current", "말풍선 오버레이 · 현재", "production 뷰입니다. C안을 적용한 뒤로는 위의 확정안과 같게 그려져야 합니다.",
                AnyView(StateBoard(scenes: OverlayScene.allCases, caption: \.caption) { OverlayStage(isProposal: false, scene: $0) })))
            for board in boards {
                for light in [false, true] {
                    try render(board.view, id: board.id, title: board.title, note: board.note, light: light, output: output, manifest: &manifest)
                }
            }
        }
        try JSONSerialization.data(
            withJSONObject: [
                "renderer": "SwiftUI 제안 목업 / '현재' 칸은 production QuickInputPanelView·PickyMainCancelPillView·PickyCursorResponseBubbleView·PickyMainActivityChipStackView, 시안은 같은 레이아웃·토큰·하위 컴포넌트를 재사용",
                "scenes": manifest,
            ],
            options: [.prettyPrinted, .sortedKeys]
        ).write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(
        _ view: AnyView, id: String, title: String, note: String, light: Bool, output: URL, manifest: inout [[String: Any]]
    ) throws {
        let content = view
            .environment(\.pickyAppFontScale, 1)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: content)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let size = host.fittingSize
        guard size.width > 0, size.height > 0 else { throw NSError(domain: "Invalid geometry: \(id)", code: 1) }
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(
            content, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua, settlesLayout: true
        ), let png = bitmap.representation(using: .png, properties: [:]) else { throw NSError(domain: "Rasterize: \(id)", code: 2) }
        let name = "\(id)-\(light ? "light" : "dark").png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": id, "title": title, "note": note, "file": name, "appearance": light ? "light" : "dark",
                         "width": size.width, "height": size.height, "scale": 1,
                         "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
