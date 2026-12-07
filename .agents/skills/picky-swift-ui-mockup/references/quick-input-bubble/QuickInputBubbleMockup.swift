import AppKit
import SwiftUI
@testable import Picky

// Proposal only. Production code is unchanged.
//
// Three directions (A 정돈, B 중립, C 카드) for the chrome that lives beside the pointer: the Quick Input pill with its recent
// conversation card, and the cursor overlay (reply bubble, activity chips, question chip, waiting dots). Every board shows
// production ("현재") beside the proposals.
//
// Production views mounted as they are ("현재")
//   QuickInputPanelView with its view model, PickyCursorResponseBubbleView, PickyMainActivityChipStackView.
// Reused inside the proposals
//   PickyCursorResponseBubbleLayout (wrapping, the 8-line window, the reading highlight ranges: only the three text colors are
//   swapped), QuickInputScreenContextButton, PickyGrowingTextEditor, PickyMainAgentTranscriptRow, QuickInputPanelLayout and
//   QuickInputHistoryPolicy constants, PickyThemeGlyph (.pickle), the mascot asset, DS and PickyHUDTypography tokens.
// Redrawn from production values because the production views are private
//   the mascot at rest (PickyCursorMascotView), the waiting dots (CursorWaitingIndicatorView, one frame), the pill of A
//   (composerPill), the history card (QuickInputHistoryCard, without its scroll view), the chips of B (PickyMainActivityChipView).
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
                .padding(DS.Spacing.space4)
                .frame(width: proxy.size.width - DS.Spacing.space4, height: proxy.size.height - DS.Spacing.space4, alignment: .topLeading)
                .background(paper)
                .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous))
                .frame(width: proxy.size.width, height: proxy.size.height)
                .background(wall)
        }
    }
}

// MARK: - Mascot (production values, at rest)

struct MascotGlyph: View {
    static let image: NSImage? = Bundle(for: QuickInputPanelViewModel.self).image(forResource: "PickyCursorNormal")
    var body: some View {
        if let image = Self.image {
            Image(nsImage: image).resizable().renderingMode(.template).scaledToFit()
        }
    }
}

struct Mascot: View {
    var tint: Color = Fx.mascotBlue
    var body: some View {
        MascotGlyph().foregroundStyle(tint).frame(width: Fx.mascotSize, height: Fx.mascotSize)
            .frame(width: Fx.mascotFrame, height: Fx.mascotFrame)
            .shadow(color: tint.opacity(0.6), radius: 4) // design-token-exception: production PickyCursorStyle outer shadow
    }
}

/// The mascot with what `PickyCursorBubblePlacementLayout` puts around it: chips above-right, the bubble below-right, at the
/// production gaps.
struct CursorStage<Chips: View, Bubble: View>: View {
    var mascotTint: Color = Fx.mascotBlue
    @ViewBuilder var chips: Chips
    @ViewBuilder var bubble: Bubble

    /// From the mascot frame's leading edge to the bubble: half the frame plus the horizontal gap.
    private var bubbleLeading: CGFloat { Fx.mascotFrame / 2 + Fx.bubbleGap.width }

    var body: some View {
        VStack(alignment: .leading, spacing: Fx.bubbleGap.height - Fx.mascotFrame / 2) {
            chips.padding(.leading, bubbleLeading)
            Mascot(tint: mascotTint)
            bubble.padding(.leading, bubbleLeading)
        }
        .padding(DS.Spacing.space4)
        .padding(.bottom, DS.Spacing.space2)
        .frame(width: Fx.overlayStageWidth, alignment: .leading)
        .background(DesktopBackdrop())
    }
}

// MARK: - Variants

enum Variant: String, CaseIterable {
    case current, a, b, c

    var title: String {
        switch self {
        case .current: "현재"
        case .a: "A안 정돈"
        case .b: "B안 중립"
        case .c: "C안 카드"
        }
    }

    var quickInputNote: String {
        switch self {
        case .current:
            "production QuickInputPanelView 그대로입니다. 글자를 치면 받는 쪽(피키인지 피클인지)이 사라지고, 전송 실패 문구는 표면 없이 바탕 위에 놓입니다. 최근 대화 카드는 위쪽 45%가 흐려져 마지막에 보낸 말이 잘 안 보입니다."
        case .a:
            "캡슐과 버튼 배치는 그대로. 더한 것은 둘: 받는 쪽이 피클일 때 캡슐 위에 붙는 이름표, 실패 문구를 담는 표면. 익숙한 모양이 바뀌지 않아 위험이 가장 작습니다."
        case .b:
            "캡슐 안을 조용하게. 맨 앞은 받는 쪽(피키 얼굴 또는 피클 이름 토큰), 화면 포함은 배경 없는 아이콘, 맨 뒤 한 칸은 비었을 때 esc·글자가 있을 때 보내기로 바뀝니다. ×가 없어져 입력 중에 마우스로 닫는 방법은 사라집니다(Esc만). 최근 대화 카드는 흐림을 얕게 해서 마지막에 보낸 말이 읽힙니다."
        case .c:
            "2단 카드. 위는 글, 아래는 받는 쪽·화면 포함 여부를 글자로 적은 칩과 esc·보내기. 최근 대화가 있으면 같은 카드 위쪽에 진하게 붙고 '새 대화'가 늘 보입니다. 상태가 가장 분명하지만 한 줄 캡슐보다 26pt 높고, 잠깐 떴다 사라지는 표면치고는 무겁습니다."
        }
    }

    var overlayNote: String {
        switch self {
        case .current:
            "production 뷰 그대로입니다(글자 크기 '보통' 13pt). 파란 #3380FF 위 흰 글자는 대비 3.7:1, 흐리게 둔 안 읽은 문장은 2.3:1입니다. 말풍선·칩·대기 점이 각각 다른 색·모서리·그림자를 씁니다. 라이트에서 질문 대기 칩의 노란 글자는 흰 바탕과 대비가 낮습니다."
        case .a:
            "파란 말풍선은 유지하고 수치만 고칩니다. 채움을 blue600으로 낮춰 흰 글자 대비 5.2:1, 안 읽은 문장 3.7:1. 파란 광채와 흰 테두리를 빼고 그림자 하나만. 모서리 8→12. 칩과 대기 점은 그대로입니다."
        case .b:
            "말풍선·칩·질문 대기·대기 점이 모두 지금 활동 칩의 어두운 표면과 모서리(10)를 씁니다. 파랑은 마스코트에만 남습니다. 글자 대비 12:1 이상, 안 읽은 문장 4.7:1 이상. 먼저 시작한 칩은 표면째 흐리게 하지 않고 글자만 흐리게 해서 라이트 바탕에서 꺼진 버튼처럼 보이지 않습니다. 질문 대기 칩은 라이트에서 1.6:1이던 노란 글자가 10.7:1이 됩니다."
        case .c:
            "말풍선과 활동 표시가 퀵인풋과 같은 표면(앱의 라이트·다크를 따름)을 쓰는 카드가 됩니다. 말풍선 머리에 이름이 붙고 소리 내어 읽는 동안에는 스피커 표시가 붙습니다. 칩 여러 개는 카드 한 장의 줄이 됩니다. 읽는 문장 17:1/15:1, 나머지 7:1/8:1(라이트/다크)로 모두 읽기 좋지만, 그만큼 읽는 문장과 나머지의 차이는 셋 중 가장 약합니다. 머리 줄만큼(약 20pt) 높아지고, 흰 문서 위의 흰 카드는 그림자와 테두리로만 구분됩니다."
        }
    }
}

// MARK: - Shared surfaces

extension View {
    /// The Quick Input pill's surface, border, and two shadows (production values), at any radius.
    func quickInputSurface(radius: CGFloat, opacity: Double = 0.96, border: Color = DS.Colors.borderSubtle.opacity(0.55)) -> some View {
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

    /// The always-dark cursor-overlay surface the production activity chips use.
    func hudSurface(radius: CGFloat) -> some View {
        background(RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Hud.fill))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(Hud.border, lineWidth: 0.8))
    }

    func floatingShadow() -> some View {
        shadow(color: Color.black.opacity(DS.Elevation.floatingPanelShadowOpacity),
               radius: DS.Elevation.floatingPanelShadowRadius, y: DS.Elevation.floatingPanelShadowYOffset)
    }
}

/// `PickyMainActivityChipColors.standard` (private in production) and its chip radius.
enum Hud {
    static let fill = Color(red: 28 / 255, green: 30 / 255, blue: 36 / 255).opacity(0.94)
    static let border = Color.white.opacity(0.18)
    static let text = Color.white.opacity(0.92)
    static let dim = Color.white.opacity(0.5)
    static let waiting = Color(hex: "#FAC775")
    static let chipRadius: CGFloat = 10
    static let chipHeight: CGFloat = 30
}

func symbol(_ name: String) -> Text { Text(Image(systemName: name)) }

// MARK: - Reply bubble

/// The production bubble's text, laid out by the production layout, with the three text colors swapped.
struct BubbleText: View {
    let layout: PickyCursorResponseBubbleLayout
    let base: Color
    let reading: Color
    let unread: Color

    var body: some View {
        let metrics = layout.metrics
        VStack(alignment: .leading, spacing: metrics.lineSpacing + metrics.paragraphSpacing) {
            ForEach(Array(layout.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                Text(recolored(paragraph)).lineSpacing(metrics.lineSpacing).fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(.system(size: metrics.fontSize, weight: .medium)) // design-token-exception: user-chosen reply text size step drives the bubble layout metrics
        .foregroundColor(base)
        .multilineTextAlignment(.leading)
        .frame(width: layout.textWidth, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func recolored(_ paragraph: AttributedString) -> AttributedString {
        var result = paragraph
        for run in paragraph.runs {
            if run.swiftUI.foregroundColor == DS.Colors.overlayCursorUnreadText {
                result[run.range].swiftUI.foregroundColor = unread
            } else if run.swiftUI.foregroundColor == DS.Colors.overlayCursorReadingText {
                result[run.range].swiftUI.foregroundColor = reading
            }
        }
        return result
    }
}

struct ReplyBubble: View {
    let variant: Variant
    let layout: PickyCursorResponseBubbleLayout
    let isReadAloud: Bool

    var body: some View {
        let metrics = layout.metrics
        switch variant {
        case .current:
            PickyCursorResponseBubbleView(layout: layout)
        case .a:
            BubbleText(layout: layout, base: .white, reading: .white, unread: Color.white.opacity(0.76))
                .padding(.horizontal, metrics.horizontalPadding)
                .padding(.vertical, metrics.verticalPadding)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.blue600).floatingShadow())
        case .b:
            BubbleText(layout: layout, base: Hud.text, reading: .white, unread: Hud.dim)
                .padding(.horizontal, metrics.horizontalPadding)
                .padding(.vertical, metrics.verticalPadding)
                .hudSurface(radius: Hud.chipRadius)
                .floatingShadow()
        case .c:
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: DS.Spacing.space1) {
                    MascotGlyph().foregroundStyle(DS.Colors.accentText).frame(width: 12, height: 12)
                    Text(PickyMainAgentNamePolicy.defaultName).font(PickyHUDTypography.statusSemibold).foregroundStyle(DS.Colors.textSecondary)
                    if isReadAloud {
                        symbol("speaker.wave.2.fill").font(PickyHUDTypography.meta).foregroundStyle(DS.Colors.textTertiary)
                    }
                }
                BubbleText(layout: layout, base: DS.Colors.textPrimary, reading: DS.Colors.textPrimary, unread: DS.Colors.textSecondary)
            }
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space2)
            .quickInputSurface(radius: DS.CornerRadius.panel, opacity: 0.97)
        }
    }
}

// MARK: - Activity and waiting

struct ActivityStack: View {
    let variant: Variant
    let models: [PickyMainActivityChipModel]
    let isQuestionPending: Bool

    var body: some View {
        switch variant {
        case .current, .a:
            PickyMainActivityChipStackView(presentation: .init(models: models, isQuestionPending: isQuestionPending))
        case .b:
            if isQuestionPending {
                HStack(spacing: 6) {
                    symbol("questionmark.circle.fill").font(PickyHUDTypography.statusSemibold)
                    Text(L10n.t("overlay.question.waiting")).font(PickyHUDTypography.statusMedium)
                }
                .foregroundStyle(Hud.waiting)
                .padding(.horizontal, DS.Spacing.sm)
                .frame(minWidth: 132, minHeight: Hud.chipHeight, maxHeight: Hud.chipHeight, alignment: .leading)
                .hudSurface(radius: Hud.chipRadius)
            } else {
                VStack(alignment: .leading, spacing: DS.Spacing.xs) {
                    ForEach(Array(models.enumerated()), id: \.offset) { index, model in
                        HudChip(model: model, isDimmed: index == 0 && models.count > 1)
                    }
                }
                .fixedSize()
            }
        case .c:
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
            .quickInputSurface(radius: DS.CornerRadius.surface, opacity: 0.97)
        }
    }
}

/// The production chip (private there) with one change: an older chip dims its text, not its surface.
struct HudChip: View {
    let model: PickyMainActivityChipModel
    let isDimmed: Bool

    var body: some View {
        let isPickle = model.category == .pickle
        let label = isPickle ? Color(hex: "#D6E5FF") : Hud.text
        HStack(spacing: 6) {
            Group {
                if model.category == .thinking {
                    HStack(spacing: 2) { ForEach(0..<3, id: \.self) { _ in Circle().frame(width: 3, height: 3) } }.frame(width: 13)
                } else {
                    Circle().frame(width: 6, height: 6)
                }
            }
            Text(model.label).pickyFont(size: 11, weight: .medium).lineLimit(1)
            if let detail = model.detail {
                Text(detail).pickyFont(size: 11, weight: .regular, design: .monospaced).italic(model.category == .thinking)
                    .foregroundStyle(isPickle ? label.opacity(0.7) : Hud.dim).lineLimit(1).truncationMode(.tail)
            }
        }
        .foregroundStyle(label)
        .opacity(isDimmed ? 0.55 : 1)
        .padding(.horizontal, DS.Spacing.sm)
        .frame(minWidth: 132, maxWidth: 300, minHeight: Hud.chipHeight, maxHeight: Hud.chipHeight, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Hud.chipRadius, style: .continuous)
                .fill(isPickle ? Color(red: 23 / 255, green: 52 / 255, blue: 102 / 255).opacity(0.95) : Hud.fill)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Hud.chipRadius, style: .continuous)
                .stroke(isPickle ? Color(red: 120 / 255, green: 170 / 255, blue: 1).opacity(0.5) : Hud.border, lineWidth: 0.8)
        )
    }
}

/// One activity as a line of the C card: the chip's indicator, label, and detail on the card's own surface.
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

struct WaitingDots: View {
    let variant: Variant
    var body: some View {
        let dot: Color = switch variant {
        case .current, .a: DS.Colors.overlayCursorBlue
        case .b: Color.white
        case .c: DS.Colors.textSecondary
        }
        let dots = HStack(spacing: DS.Spacing.space1) {
            ForEach(0..<3, id: \.self) { index in Circle().fill(dot.opacity(index == 1 ? 0.95 : 0.55)).frame(width: 4, height: 4) }
        }
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, 5.5) // design-token-exception: production CursorWaitingIndicatorView inset
        switch variant {
        case .current, .a:
            dots.background(
                Capsule(style: .continuous).fill(DS.Colors.surface1.opacity(0.88))
                    .shadow(color: Color.black.opacity(0.16), radius: 8, x: 0, y: 3) // design-token-exception: production CursorWaitingIndicatorView shadow
                    .shadow(color: DS.Colors.overlayCursorBlue.opacity(0.18), radius: 6, x: 0, y: 0) // design-token-exception: production CursorWaitingIndicatorView glow
            )
            .overlay(Capsule(style: .continuous).stroke(DS.Colors.overlayCursorBlue.opacity(0.26), lineWidth: 0.8))
        case .b:
            dots.background(Capsule(style: .continuous).fill(Hud.fill))
                .overlay(Capsule(style: .continuous).stroke(Hud.border, lineWidth: 0.8))
        case .c:
            dots.quickInputSurface(radius: DS.CornerRadius.surface, opacity: 0.97)
        }
    }
}

// MARK: - Quick Input parts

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
            if state.sending { ProgressView().controlSize(.small) } else { symbol("arrow.up").font(PickyHUDTypography.supportingSemibold).bold() }
        }
        .frame(width: size, height: size)
        .foregroundColor(disabled ? DS.Colors.textTertiary : Color.white)
        .background(Circle().fill(disabled ? DS.Colors.borderSubtle.opacity(0.7) : DS.Colors.accent))
    }
}

struct CloseGlyph: View {
    var body: some View {
        symbol("xmark").font(PickyHUDTypography.statusSemibold).foregroundColor(DS.Colors.textTertiary).frame(width: 22, height: 22)
    }
}

/// Teaches the key and is the click target that closes: replaces the × where a proposal drops it.
struct EscKeycap: View {
    var body: some View {
        Text(verbatim: "esc").font(PickyHUDTypography.metaMedium).foregroundStyle(DS.Colors.textTertiary)
            .frame(width: 28, height: 18)
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 0.8))
    }
}

/// A's name tag and B's inline token: who the draft goes to when that is a Pickle.
struct PickleToken: View {
    let label: String
    var emphasized = false
    var body: some View {
        HStack(spacing: DS.Spacing.space1) {
            PickyThemeGlyph(slot: .pickle, tint: DS.Colors.accentText).frame(width: 11, height: 11)
            Text(label).font(PickyHUDTypography.statusMedium).foregroundStyle(emphasized ? DS.Colors.accentText : DS.Colors.textSecondary)
                .lineLimit(1).truncationMode(.tail)
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 22)
    }
}

struct ErrorChip: View {
    let message: String
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            symbol("exclamationmark.circle.fill").font(PickyHUDTypography.status).foregroundStyle(DS.Colors.destructive)
            Text(message).font(PickyHUDTypography.status).foregroundColor(DS.Colors.destructiveText).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .quickInputSurface(radius: DS.CornerRadius.surface, border: DS.Colors.destructive.opacity(0.35))
    }
}

/// The history card above the pill, rebuilt from production rows and constants (the production card is private).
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

// MARK: - Quick Input proposals

struct QuickInputProposal: View {
    let variant: Variant
    let state: QuickInputState
    @Environment(\.pickyAppFontScale) private var fontScale

    private let capsule = QuickInputPanelLayout.capsuleHeight
    private var showsHistory: Bool { state.recipient.showsMainAgentHistory && !state.history.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: QuickInputPanelLayout.historyPillSpacing) {
            switch variant {
            case .current:
                EmptyView()
            case .a:
                if showsHistory { HistoryCard(messages: state.history, fade: .production) }
                if let label = state.pickleLabel {
                    PickleToken(label: label).quickInputSurface(radius: DS.CornerRadius.pill)
                }
                pillA
                if let error = state.error { ErrorChip(message: error) }
            case .b:
                if showsHistory { HistoryCard(messages: state.history, fade: .shallow) }
                pillB
                if let error = state.error { ErrorChip(message: error) }
            case .c:
                cardC
            }
        }
        .frame(width: QuickInputPanelLayout.pillWidth, alignment: .leading)
        .padding(QuickInputPanelLayout.shadowOutset)
    }

    /// A: the production pill, part for part.
    private var pillA: some View {
        HStack(alignment: .bottom, spacing: 6) {
            QuickInputScreenContextButton(includedCount: state.screens, toggle: {})
                .padding(.leading, 6) // design-token-exception: production composerPill inset that centers the 28pt control in the capsule cap
                .frame(height: capsule)
            DraftField(state: state)
                .padding(.leading, 2) // design-token-exception: production composerPill gap after the screen-context control
                .padding(.vertical, QuickInputPanelLayout.draftVerticalInset(fontScale: fontScale))
                .frame(maxWidth: .infinity, alignment: .leading)
            SendButton(state: state).frame(height: capsule)
            CloseGlyph()
                .padding(.trailing, DS.Spacing.space2)
                .frame(height: capsule)
        }
        .frame(minHeight: capsule, alignment: .bottom)
        .quickInputSurface(radius: QuickInputPanelLayout.pillCornerRadius)
    }

    /// B: recipient first, a bare screen toggle, and one trailing slot that is esc when empty and send when not.
    private var pillB: some View {
        HStack(alignment: .bottom, spacing: 6) {
            Group {
                if let label = state.pickleLabel {
                    PickleToken(label: label, emphasized: true)
                        .frame(maxWidth: 112)
                        .background(Capsule(style: .continuous).fill(DS.Colors.accentSubtle))
                        .fixedSize()
                } else {
                    MascotGlyph().foregroundStyle(DS.Colors.accentText).frame(width: 18, height: 18)
                }
            }
            .padding(.leading, state.pickleLabel == nil ? DS.Spacing.space3 : DS.Spacing.space2)
            .frame(height: capsule)
            DraftField(state: state)
                .padding(.vertical, QuickInputPanelLayout.draftVerticalInset(fontScale: fontScale))
                .frame(maxWidth: .infinity, alignment: .leading)
            BareScreenToggle(count: state.screens).frame(height: capsule)
            Group {
                if state.isEmpty && !state.sending { EscKeycap() } else { SendButton(state: state) }
            }
            .frame(width: 28, height: capsule)
            .padding(.trailing, 6) // design-token-exception: production composerPill inset that centers the 28pt control in the capsule cap
        }
        .frame(minHeight: capsule, alignment: .bottom)
        .quickInputSurface(radius: QuickInputPanelLayout.pillCornerRadius)
    }

    /// C: a two-row card, with the recent conversation in the same card when there is one.
    private var cardC: some View {
        VStack(alignment: .leading, spacing: 0) {
            if showsHistory {
                HStack(spacing: DS.Spacing.space1) {
                    Text(L10n.t("quickInput.recentConversation")).font(PickyHUDTypography.metaSemibold).foregroundStyle(DS.Colors.textTertiary)
                    Spacer(minLength: DS.Spacing.space2)
                    symbol("arrow.counterclockwise").font(PickyHUDTypography.metaSemibold).foregroundStyle(DS.Colors.textSecondary)
                    Text("messages.newSession").font(PickyHUDTypography.statusMedium).foregroundStyle(DS.Colors.textSecondary)
                }
                .padding(.horizontal, HistoryCard.columnInset)
                .frame(height: Self.historyHeaderHeight)
                HistoryRows(messages: state.history)
                    .frame(height: QuickInputHistoryPolicy.defaultCardHeight - Self.historyHeaderHeight - DS.Spacing.space2, alignment: .top)
                    .clipped()
                    .padding(.bottom, DS.Spacing.space2)
                DS.Colors.borderSubtle.opacity(0.55).frame(height: 0.8)
            }
            DraftField(state: state)
                .padding(.horizontal, HistoryCard.columnInset)
                .padding(.top, DS.Spacing.space3)
                .padding(.bottom, DS.Spacing.space2)
            if let error = state.error {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    symbol("exclamationmark.circle.fill").font(PickyHUDTypography.status).foregroundStyle(DS.Colors.destructive)
                    Text(error).font(PickyHUDTypography.status).foregroundColor(DS.Colors.destructiveText).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, HistoryCard.columnInset)
                .padding(.bottom, DS.Spacing.space2)
            }
            HStack(spacing: 6) {
                recipientChip
                screenChip
                Spacer(minLength: DS.Spacing.space1)
                EscKeycap()
                SendButton(state: state, size: 26)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.bottom, DS.Spacing.space2)
        }
        .quickInputSurface(radius: DS.CornerRadius.panel)
    }

    private static let historyHeaderHeight: CGFloat = 30

    private var recipientChip: some View {
        HStack(spacing: DS.Spacing.space1) {
            if state.pickleLabel == nil {
                MascotGlyph().foregroundStyle(DS.Colors.accentText).frame(width: 12, height: 12)
            } else {
                PickyThemeGlyph(slot: .pickle, tint: DS.Colors.accentText).frame(width: 11, height: 11)
            }
            Text(state.pickleLabel ?? PickyMainAgentNamePolicy.defaultName).font(PickyHUDTypography.statusMedium)
                .foregroundStyle(DS.Colors.textSecondary).lineLimit(1).truncationMode(.tail)
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 22)
        .frame(maxWidth: 132, alignment: .leading)
        .fixedSize()
        .background(Capsule(style: .continuous).fill(DS.Colors.surface3))
    }

    private var screenChip: some View {
        let included = state.screens > 0
        let label = state.screens == 0 ? "화면 포함 안 함" : state.screens == 1 ? "화면 포함" : "화면 \(state.screens)개 포함"
        return HStack(spacing: DS.Spacing.space1) {
            ScreenGlyph(isIncluded: included, font: PickyHUDTypography.metaSemibold)
            Text(label).font(PickyHUDTypography.statusMedium)
        }
        .foregroundStyle(included ? DS.Colors.accentText : DS.Colors.textTertiary)
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 22)
        .background(Capsule(style: .continuous).fill(included ? DS.Colors.accentSubtle : Color.clear))
        .overlay(Capsule(style: .continuous).stroke(included ? Color.clear : DS.Colors.borderSubtle, lineWidth: 0.8))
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

/// B's screen toggle: the production icon states without the filled capsule, so the pill has one accent, the send button.
struct BareScreenToggle: View {
    let count: Int
    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            ScreenGlyph(isIncluded: count > 0, font: PickyHUDTypography.bodySemibold)
                .foregroundStyle(count > 0 ? DS.Colors.accentText : DS.Colors.textTertiary)
                .frame(width: 24, height: 24)
            if count >= 2 {
                Text(verbatim: "\(count)").font(PickyHUDTypography.badgeSemibold).foregroundColor(DS.Colors.textOnAccent)
                    .frame(minWidth: 13, minHeight: 13)
                    .background(Circle().fill(DS.Colors.accent))
            }
        }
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

@MainActor
struct QuickInputStage: View {
    let variant: Variant
    let state: QuickInputState

    var body: some View {
        Group {
            if variant == .current { current } else { QuickInputProposal(variant: variant, state: state) }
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
    let variant: Variant
    let scene: OverlayScene

    var body: some View {
        switch scene {
        case .short:
            CursorStage { EmptyView() } bubble: { bubble(Fx.short, reading: nil) }
        case .reading:
            CursorStage { EmptyView() } bubble: { bubble(Fx.long, reading: Fx.reading) }
        case .working:
            CursorStage(mascotTint: Fx.mascotAmber) { ActivityStack(variant: variant, models: Fx.chips, isQuestionPending: false) } bubble: { EmptyView() }
        case .pickle:
            CursorStage(mascotTint: Fx.mascotAmber) { ActivityStack(variant: variant, models: Fx.pickleChips, isQuestionPending: false) } bubble: { EmptyView() }
        case .question:
            CursorStage { ActivityStack(variant: variant, models: [], isQuestionPending: true) } bubble: { EmptyView() }
        case .dots:
            CursorStage { EmptyView() } bubble: { WaitingDots(variant: variant).fixedSize() }
        }
    }

    private func bubble(_ text: String, reading: PickyResponseReadingPosition?) -> some View {
        ReplyBubble(variant: variant, layout: PickyCursorResponseBubbleLayout(sourceText: text).emphasizing(reading), isReadAloud: reading != nil)
    }
}

@MainActor
struct VariantBoard<Scene: Hashable, Stage: View>: View {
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

/// The four variants of one state in a 2×2 grid, for the first look.
@MainActor
struct CompareBoard<Stage: View>: View {
    @ViewBuilder var stage: (Variant) -> Stage

    var body: some View {
        Grid(alignment: .topLeading, horizontalSpacing: DS.Spacing.space5, verticalSpacing: DS.Spacing.space5) {
            GridRow { tile(.current); tile(.a) }
            GridRow { tile(.b); tile(.c) }
        }
        .padding(DS.Spacing.space5)
        .background(DS.Colors.background)
    }

    private func tile(_ variant: Variant) -> some View { Tile(caption: variant.title) { stage(variant) } }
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
            var boards: [(id: String, title: String, note: String, view: AnyView)] = [
                ("01-compare-quick-input", "한눈에: 퀵인풋 · 최근 대화와 함께",
                 "같은 상태를 네 가지로. 왼쪽 위가 지금 모습입니다. 대화가 카드보다 짧아 위에서부터 채운 경우라, 마지막에 보낸 말이 카드 맨 위의 흐린 띠에 놓입니다.",
                 AnyView(CompareBoard { QuickInputStage(variant: $0, state: QuickInputScene.history.state) })),
                ("02-compare-quick-input-pickle", "한눈에: 퀵인풋 · 피클에게 보낼 때",
                 "글자를 친 뒤에도 받는 쪽이 보이는지 비교합니다. 지금은 자리 표시 글에만 이름이 있어, 치기 시작하면 사라집니다.",
                 AnyView(CompareBoard { QuickInputStage(variant: $0, state: QuickInputScene.pickle.state) })),
                ("03-compare-overlay-reading", "한눈에: 말풍선 · 긴 답을 읽는 중",
                 "읽는 문장은 진하게, 나머지는 흐리게 두는 production 규칙과 줄바꿈은 네 가지 모두 같습니다(PickyCursorResponseBubbleLayout 그대로). 바뀌는 것은 표면과 글자색뿐입니다.",
                 AnyView(CompareBoard { OverlayStage(variant: $0, scene: .reading) })),
                ("04-compare-overlay-working", "한눈에: 작업 중 표시",
                 "마스코트 위에 뜨는 활동 표시입니다. A는 production 칩 그대로, B는 같은 칩에서 먼저 시작한 쪽의 글자만 흐리게, C는 카드 한 장으로 묶습니다.",
                 AnyView(CompareBoard { OverlayStage(variant: $0, scene: .working) })),
            ]
            for variant in Variant.allCases {
                boards.append(("1\(variant.rawValue)-quick-input", "퀵인풋 · \(variant.title)", variant.quickInputNote, AnyView(
                    VariantBoard(scenes: QuickInputScene.allCases, caption: \.caption) { QuickInputStage(variant: variant, state: $0.state) })))
            }
            for variant in Variant.allCases {
                boards.append(("2\(variant.rawValue)-overlay", "말풍선 오버레이 · \(variant.title)", variant.overlayNote, AnyView(
                    VariantBoard(scenes: OverlayScene.allCases, caption: \.caption) { OverlayStage(variant: variant, scene: $0) })))
            }
            for board in boards {
                for light in [false, true] {
                    try render(board.view, id: board.id, title: board.title, note: board.note, light: light, output: output, manifest: &manifest)
                }
            }
        }
        try JSONSerialization.data(
            withJSONObject: [
                "renderer": "SwiftUI 제안 목업 / '현재' 칸은 production QuickInputPanelView·PickyCursorResponseBubbleView·PickyMainActivityChipStackView, 시안은 같은 레이아웃·토큰·하위 컴포넌트를 재사용",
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
