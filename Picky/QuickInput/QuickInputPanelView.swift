//
//  QuickInputPanelView.swift
//  Picky
//
//  Compact pill composer that floats next to the cursor when the user
//  double-taps Control. Text field, send button, close button.
//  Layout matches the design reference: rounded capsule, leading text input,
//  trailing send (↑) glyph in a circle, and a dismissal × at the very right.
//  A draft longer than the pill wraps and the pill grows upward, so the whole
//  request stays readable while it is typed.
//

import Combine
import SwiftUI

enum QuickInputRecipientProjection: Equatable {
    case main
    case pickle(sessionID: String, label: String)

    /// Placeholder for the composer. The main agent's name is user-chosen, so
    /// the caller supplies the durable name; a Pickle is named by its label.
    func prompt(mainAgentName: String) -> String {
        switch self {
        case .main:
            L10n.t("quickInput.placeholder.main", mainAgentName)
        case .pickle(_, let label):
            L10n.t("quickInput.placeholder.pickle", label)
        }
    }

    /// Prompt with the default main-agent name, for callers that do not show
    /// the user's name (the Pickle prompt never uses it).
    var prompt: String { prompt(mainAgentName: PickyMainAgentNamePolicy.defaultName) }

    var showsMainAgentHistory: Bool {
        if case .main = self { return true }
        return false
    }
}

enum QuickInputPanelLayout {
    static let pillWidth: CGFloat = 330
    static let capsuleHeight: CGFloat = 40
    /// A draft wraps onto this many lines at most; past them the field scrolls.
    static let maxDraftLines = 5
    /// Half the capsule's height: one line draws the capsule, and a wrapped
    /// draft keeps the same corners.
    static let pillCornerRadius: CGFloat = capsuleHeight / 2
    /// The least space kept above and below the draft's lines.
    static let minimumDraftVerticalInset: CGFloat = 6

    /// The space above and below the draft's lines: what centers one line of
    /// body text in the capsule. It stays the same when the draft wraps, so the
    /// line being typed does not move and the controls stay beside it.
    static func draftVerticalInset(fontScale: CGFloat) -> CGFloat {
        let lineHeight = lineMeasure.defaultLineHeight(for: PickyHUDTypography.bodyNSFont(fontScale: fontScale))
        return max(minimumDraftVerticalInset, (capsuleHeight - lineHeight) / 2)
    }

    /// Asked for a line height on every keystroke, so it is made once.
    private static let lineMeasure = NSLayoutManager()
    static let historyPillSpacing: CGFloat = 6
    /// Always reserved so revealing the solid-history action never changes
    /// the panel height or moves the cursor-anchored composer.
    static let historyActionRowHeight: CGFloat = 26
    static let historyActionSpacing: CGFloat = 4
    static var historyActionReservedHeight: CGFloat {
        historyActionRowHeight + historyActionSpacing
    }
    /// Component-level optical fades: shallow enough to leave the anchored
    /// prompt legible while still indicating additional scrollable content.
    static let historyTopFadeHeight: CGFloat = 18
    static let historyBottomFadeHeight: CGFloat = 24
    static let historySolidSurfaceOpacity: Double = 0.96
    /// Until the user scrolls, the card is a translucent surface whose whole
    /// body (background, border, and message text together) dissolves toward
    /// the top through one vertical mask, so it reads shorter than it is.
    static let historyLightweightSurfaceOpacity: Double = 0.55
    static let historyLightweightBottomFadeOpacity: Double = 0.6
    /// Dissolve mask stops, measured from the top of the card: the top 20%
    /// band is fully invisible, ~30% visible mid-fade, crisp bottom 30%.
    static let historyDissolveHiddenLocation: CGFloat = 0.2
    static let historyDissolveMidLocation: CGFloat = 0.45
    static let historyDissolveMidOpacity: Double = 0.3
    static let historyDissolveCrispLocation: CGFloat = 0.7
    static let historyVerticalPadding: CGFloat = 10
    static let historyBackgroundTransitionDuration: Double = 0.15
    static let mainShadowOpacity: Double = 0.08
    static let mainShadowRadius: CGFloat = 4
    static let mainShadowYOffset: CGFloat = 2
    static let tightShadowOpacity: Double = 0.04
    static let tightShadowRadius: CGFloat = 0.8
    static let tightShadowYOffset: CGFloat = 0.3
    static var shadowOutset: CGFloat {
        mainShadowRadius + abs(mainShadowYOffset)
    }
    static let panelWidth: CGFloat = pillWidth + shadowOutset * 2
    static let estimatedPanelHeight: CGFloat = capsuleHeight + shadowOutset * 2
}

@MainActor
final class QuickInputPanelViewModel: ObservableObject {
    @Published var draftText: String = ""
    @Published var isSending: Bool = false
    @Published var errorMessage: String?
    @Published var recentMessages: [PickyMainAgentMessage] = []
    /// Captured when the panel opens and delivered unchanged with submit.
    @Published private(set) var recipient: QuickInputRecipientProjection = .main
    /// Increments after every panel presentation so a retained hosting view
    /// re-applies its transcript anchor when the panel becomes visible again.
    @Published private(set) var presentationID = 0
    /// Includes the card chrome and is reduced by the manager when the cursor
    /// has limited space above it on the active display.
    @Published var historyCardHeightLimit: CGFloat = QuickInputHistoryPolicy.defaultCardHeight
    /// Lightweight until the user scrolls the history, then solid until the
    /// next presentation (predictable, no fade-back).
    @Published private(set) var historyBackgroundMode: QuickInputHistoryBackgroundMode = .lightweight
    @Published private(set) var isStartingNewSession = false
    /// Displays the next request attaches, pushed by the host while the
    /// screen-context controls are live. Nil hides the button.
    @Published var screenContextIncludedCount: Int?

    var onSubmit: (String, QuickInputRecipientProjection) -> Void = { _, _ in }
    var onStartNewSession: @MainActor () async -> String? = { nil }
    var onClose: () -> Void = {}
    var onToggleScreenContext: () -> Void = {}
    /// Opens the Pickle an answered question created. Nil where nothing can open one.
    var pickleOpener: PickyPickleOpener?
    /// Lets the AppKit panel remeasure after the transcript's SwiftUI content
    /// resolves its actual height.
    var onFittingSizeChanged: () -> Void = {}

    func submit() {
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isSending else { return }
        onSubmit(trimmed, recipient)
    }

    func close() {
        onClose()
    }

    func toggleScreenContext() {
        guard screenContextIncludedCount != nil, !isSending else { return }
        onToggleScreenContext()
    }

    /// The Pickle opens in the HUD, so Quick Input steps out of the way.
    func openPickle(_ sessionID: String) {
        guard let pickleOpener else { return }
        pickleOpener.open(sessionID)
        onClose()
    }

    func startNewSession() async {
        guard !isStartingNewSession else { return }
        isStartingNewSession = true
        errorMessage = nil
        defer { isStartingNewSession = false }

        errorMessage = await onStartNewSession()
    }

    func beginPresentation(recipient: QuickInputRecipientProjection = .main) {
        self.recipient = recipient
        presentationID &+= 1
        historyBackgroundMode.resetForPresentation()
    }

    /// Driven by the panel manager's scroll-wheel monitor so only genuine user
    /// scrolls (never the programmatic anchor scroll) solidify the card.
    func markHistoryUserScroll() {
        guard historyBackgroundMode == .lightweight else { return }
        historyBackgroundMode.recordUserScroll()
    }
}

struct QuickInputPanelView: View {
    @ObservedObject var viewModel: QuickInputPanelViewModel
    /// Tasks and delegation questions shown among the recent messages.
    @ObservedObject var tasks: PickyMainTaskStore
    /// Only the name label and prompt read this, so a rename re-renders this
    /// panel and nothing else.
    @ObservedObject private var identity: PickyMainAgentIdentityStore
    @FocusState private var isFieldFocused: Bool
    @Environment(\.pickyAppFontScale) private var fontScale

    /// Capsule height — matches the reference pill shape.
    private let capsuleHeight: CGFloat = QuickInputPanelLayout.capsuleHeight
    private let pillWidth: CGFloat = QuickInputPanelLayout.pillWidth
    private let shadowOutset: CGFloat = QuickInputPanelLayout.shadowOutset

    init(
        viewModel: QuickInputPanelViewModel,
        tasks: PickyMainTaskStore,
        mainAgentIdentity: PickyMainAgentIdentityStore? = nil
    ) {
        self.viewModel = viewModel
        self.tasks = tasks
        _identity = ObservedObject(wrappedValue: mainAgentIdentity ?? .readOnlyFallbackForLeafViews())
    }

    var body: some View {
        let items = PickyMainTaskPresentation.timelineItems(messages: viewModel.recentMessages, snapshot: tasks.snapshot)
        VStack(alignment: .leading, spacing: QuickInputPanelLayout.historyPillSpacing) {
            if viewModel.recipient.showsMainAgentHistory,
               QuickInputHistoryPolicy.shouldDisplayCard(
                for: items,
                cardHeightLimit: viewModel.historyCardHeightLimit
            ) {
                QuickInputHistorySection(viewModel: viewModel, tasks: tasks, items: items, mainAgentName: identity.displayName)
            }

            composerPill

            if let errorMessage = viewModel.errorMessage {
                Text(errorMessage)
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.destructiveText)
                    .padding(.horizontal, 14)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(width: pillWidth, alignment: .leading)
        .padding(shadowOutset)
        .frame(width: QuickInputPanelLayout.panelWidth, alignment: .leading)
        // The content sits on the panel's bottom edge, where the panel is
        // anchored, and may be shorter than the panel. Around content of a
        // fixed height AppKit shortens the panel by itself when a draft loses a
        // line, keeping the top edge, and the pill floats up.
        .frame(maxHeight: .infinity, alignment: .bottom)
        .onAppear { requestFieldFocus(for: viewModel.presentationID) }
        .onChange(of: viewModel.presentationID) { presentationID in
            requestFieldFocus(for: presentationID)
        }
    }

    /// One line draws the reference capsule. A draft too long for it wraps and
    /// the pill grows upward, like a chat composer: the panel's bottom edge is
    /// where it was invoked, so the line being typed and the controls on the
    /// last row stay where they are and the earlier lines move up.
    private var composerPill: some View {
        let draftInset = QuickInputPanelLayout.draftVerticalInset(fontScale: fontScale)
        return HStack(alignment: .bottom, spacing: 6) {
            if let screenCount = viewModel.screenContextIncludedCount {
                QuickInputScreenContextButton(
                    includedCount: screenCount,
                    toggle: { viewModel.toggleScreenContext() }
                )
                .padding(.leading, 6) // design-token-exception: centers the 28pt control in the 40pt capsule's leading cap.
                .frame(height: capsuleHeight)
            }

            TextField(viewModel.recipient.prompt(mainAgentName: identity.displayName), text: $viewModel.draftText, axis: .vertical)
                .lineLimit(1...QuickInputPanelLayout.maxDraftLines)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.bodyMedium)
                .foregroundColor(DS.Colors.textPrimary)
                .focused($isFieldFocused)
                .submitLabel(.send)
                .onSubmit { viewModel.submit() }
                .padding(.leading, viewModel.screenContextIncludedCount == nil ? 16 : 2)
                .padding(.vertical, draftInset)
                .frame(maxWidth: .infinity, alignment: .leading)

            sendButton
                .frame(height: capsuleHeight)

            closeButton
                .padding(.trailing, 8)
                .frame(height: capsuleHeight)
        }
        .frame(minHeight: capsuleHeight, alignment: .bottom)
        .background(
            RoundedRectangle(cornerRadius: QuickInputPanelLayout.pillCornerRadius, style: .continuous)
                .fill(DS.Colors.surface1.opacity(0.96))
                .overlay(
                    RoundedRectangle(cornerRadius: QuickInputPanelLayout.pillCornerRadius, style: .continuous)
                        .stroke(DS.Colors.borderSubtle.opacity(0.55), lineWidth: 0.8)
                )
                .shadow(
                    color: Color.black.opacity(QuickInputPanelLayout.mainShadowOpacity),
                    radius: QuickInputPanelLayout.mainShadowRadius,
                    x: 0,
                    y: QuickInputPanelLayout.mainShadowYOffset
                )
                .shadow(
                    color: Color.black.opacity(QuickInputPanelLayout.tightShadowOpacity),
                    radius: QuickInputPanelLayout.tightShadowRadius,
                    x: 0,
                    y: QuickInputPanelLayout.tightShadowYOffset
                )
        )
    }

    /// The panel stays alive after dismissal, so `onAppear` only covers its
    /// first presentation. Clear first so a retained `true` binding cannot
    /// suppress the next focus request, then wait until the key panel and its
    /// TextField are both installed in AppKit's responder chain.
    private func requestFieldFocus(for presentationID: Int) {
        isFieldFocused = false
        DispatchQueue.main.async {
            guard viewModel.presentationID == presentationID else { return }
            isFieldFocused = true
        }
    }

    private var sendButton: some View {
        Button(action: { viewModel.submit() }) {
            Group {
                if viewModel.isSending {
                    ProgressView()
                        .controlSize(.small)
                } else {
                    Image(systemName: "arrow.up")
                        .pickyFont(size: 12, weight: .bold)
                }
            }
            .frame(width: 28, height: 28)
            .foregroundColor(isSendDisabled ? DS.Colors.textTertiary : Color.white)
            .background(
                Circle().fill(isSendDisabled ? DS.Colors.borderSubtle.opacity(0.7) : DS.Colors.accent)
            )
        }
        .buttonStyle(.plain)
        .disabled(isSendDisabled)
        .hoverAffordance(brightness: isSendDisabled ? 0 : 0.06)
        .help(L10n.t("hud.composer.submit.send"))
        .accessibilityLabel(L10n.t("hud.composer.submit.send"))
        .accessibilityValue(viewModel.isSending ? L10n.t("common.sending") : "")
    }

    private var closeButton: some View {
        Button(action: { viewModel.close() }) {
            Image(systemName: "xmark")
                .pickyFont(size: 11, weight: .semibold)
                .foregroundColor(DS.Colors.textTertiary)
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .keyboardShortcut(.escape, modifiers: [])
        .hoverAffordance()
        .help(L10n.t("common.close"))
        .accessibilityLabel(L10n.t("common.close"))
    }

    private var isSendDisabled: Bool {
        viewModel.isSending
            || viewModel.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

}

/// Leading screen-context button. Icon-only: a click toggles whether the
/// screen is sent, and the icon's slash and tint show the current state.
struct QuickInputScreenContextButton: View {
    let includedCount: Int
    let toggle: () -> Void

    private var isIncluded: Bool { includedCount > 0 }
    private var showsCountBadge: Bool { includedCount >= 2 }

    var body: some View {
        Button {
            toggle()
        } label: {
            icon
                .foregroundColor(isIncluded ? DS.Colors.accentText : DS.Colors.textTertiary)
                .frame(minWidth: 28, minHeight: 28)
                .background(
                    Capsule(style: .continuous)
                        .fill(isIncluded ? DS.Colors.accent.opacity(0.18) : Color.clear)
                )
                .overlay(
                    Capsule(style: .continuous)
                        .stroke(isIncluded ? Color.clear : DS.Colors.borderSubtle.opacity(0.8), lineWidth: 0.8)
                )
                .contentShape(Capsule(style: .continuous))
                .fixedSize()
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .help(Self.help(includedCount: includedCount))
        .accessibilityLabel(L10n.t("quickInput.screenContext.accessibilityLabel"))
        .accessibilityValue(Self.help(includedCount: includedCount))
    }

    private var icon: some View {
        ZStack {
            Image(systemName: "display")
                .pickyFont(size: 13, weight: .semibold)
            if !isIncluded {
                // SF Symbols has no display.slash; a surface-colored stroke cuts the glyph under the slash.
                QuickInputSlashShape()
                    .stroke(DS.Colors.surface1, style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
                    .frame(width: 15, height: 13)
                QuickInputSlashShape()
                    .stroke(DS.Colors.textTertiary, style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
                    .frame(width: 15, height: 13)
            }
        }
        .frame(width: 18, height: 18)
        .overlay(alignment: .bottomTrailing) {
            if showsCountBadge {
                Text(verbatim: "\(includedCount)")
                    .pickyFont(size: 9, weight: .bold, design: .rounded)
                    .foregroundColor(DS.Colors.textOnAccent)
                    .frame(minWidth: 13, minHeight: 13)
                    .background(Circle().fill(DS.Colors.accent))
                    .overlay(Circle().stroke(DS.Colors.surface1, lineWidth: 1.5))
                    .offset(x: 6, y: 5) // Hangs off the icon's bottom-right corner.
            }
        }
        .accessibilityHidden(true)
    }

    static func help(includedCount: Int) -> String {
        switch includedCount {
        case 0: L10n.t("quickInput.screenContext.help.excluded")
        case 1: L10n.t("overlay.captureBorder.contextLabel")
        default: L10n.t("quickInput.screenContext.help.includedCount", includedCount)
        }
    }
}

private struct QuickInputSlashShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        return path
    }
}

private struct QuickInputHistorySection: View {
    @ObservedObject var viewModel: QuickInputPanelViewModel
    let tasks: PickyMainTaskStore
    let items: [PickyMainConversationTimelineItem]
    let mainAgentName: String
    @Environment(\.accessibilityReduceTransparency) private var accessibilityReduceTransparency

    private var showsNewSessionAction: Bool {
        QuickInputHistoryPolicy.shouldShowNewSessionAction(
            backgroundMode: viewModel.historyBackgroundMode,
            reduceTransparency: accessibilityReduceTransparency
        )
    }

    var body: some View {
        VStack(alignment: .trailing, spacing: QuickInputPanelLayout.historyActionSpacing) {
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                Button {
                    Task { @MainActor in
                        await viewModel.startNewSession()
                    }
                } label: {
                    HStack(spacing: 5) {
                        if viewModel.isStartingNewSession {
                            ProgressView()
                                .controlSize(.small)
                                .frame(width: 11, height: 11)
                        } else {
                            Image(systemName: "arrow.counterclockwise")
                                .pickyFont(size: 9.5, weight: .semibold)
                        }
                        Text("messages.newSession")
                            .font(PickyHUDTypography.statusMedium)
                    }
                    .padding(.horizontal, 9)
                    .frame(height: QuickInputPanelLayout.historyActionRowHeight)
                }
                .buttonStyle(QuickInputHistoryActionButtonStyle())
                .disabled(!showsNewSessionAction || viewModel.isStartingNewSession)
                .accessibilityLabel("messages.newSession")
                .accessibilityValue(
                    viewModel.isStartingNewSession
                        ? L10n.t("messages.newSession.starting")
                        : ""
                )
            }
            .frame(height: QuickInputPanelLayout.historyActionRowHeight)
            .opacity(showsNewSessionAction ? 1 : 0)
            .allowsHitTesting(showsNewSessionAction)
            .accessibilityHidden(!showsNewSessionAction)
            .animation(
                .easeInOut(duration: QuickInputPanelLayout.historyBackgroundTransitionDuration),
                value: showsNewSessionAction
            )

            QuickInputHistoryCard(viewModel: viewModel, tasks: tasks, items: items, mainAgentName: mainAgentName)
                .frame(maxWidth: .infinity)
        }
    }
}

private struct QuickInputHistoryActionButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(isEnabled ? DS.Colors.textSecondary : DS.Colors.textTertiary)
            .background(
                Capsule(style: .continuous)
                    .fill(backgroundColor(isPressed: configuration.isPressed))
                    .overlay(
                        Capsule(style: .continuous)
                            .stroke(DS.Colors.borderSubtle.opacity(0.55), lineWidth: 0.8)
                    )
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .onHover { isHovered = $0 }
    }

    private func backgroundColor(isPressed: Bool) -> Color {
        if isPressed { return DS.Colors.surface4 }
        if isHovered { return DS.Colors.surface3 }
        return DS.Colors.surface1.opacity(QuickInputPanelLayout.historySolidSurfaceOpacity)
    }
}

private struct QuickInputHistoryCard: View {
    @ObservedObject var viewModel: QuickInputPanelViewModel
    let tasks: PickyMainTaskStore
    let items: [PickyMainConversationTimelineItem]
    let mainAgentName: String
    @Environment(\.accessibilityReduceTransparency) private var accessibilityReduceTransparency
    @State private var trailingTurnHeight: CGFloat = 0
    /// Starts true so the initial scroll-to-last-turn presentation immediately
    /// shows the top fade when prior messages exist; the scroll offset
    /// preference clears it once the user reaches the transcript's actual top.
    @State private var hasContentAboveViewport = true
    @State private var hasContentBelowViewport = false

    private let scrollCoordinateSpaceName = "quickInputHistoryScroll"

    private var anchorItemID: String? { QuickInputHistoryPolicy.anchorItemID(in: items) }
    private var hasEarlierItems: Bool { QuickInputHistoryPolicy.hasEarlierItems(in: items) }
    /// The dissolve mask already vanishes the card's top while lightweight,
    /// so the explicit top fade only applies to the solid presentation.
    private var showsTopFade: Bool {
        effectiveBackgroundMode == .solid && hasEarlierItems && hasContentAboveViewport
    }
    private var effectiveBackgroundMode: QuickInputHistoryBackgroundMode {
        QuickInputHistoryPolicy.effectiveBackgroundMode(
            viewModel.historyBackgroundMode,
            reduceTransparency: accessibilityReduceTransparency
        )
    }
    private var topFadeSurfaceOpacity: Double {
        QuickInputPanelLayout.historySolidSurfaceOpacity
    }

    /// One vertical alpha mask over the whole card (background, border, and
    /// text together) so the lightweight card dissolves toward its top edge.
    /// The solid variant keeps identical stop counts so the transition
    /// interpolates smoothly.
    private var cardDissolveMask: LinearGradient {
        let isLightweight = effectiveBackgroundMode == .lightweight
        return LinearGradient(
            stops: [
                .init(color: .black.opacity(isLightweight ? 0 : 1), location: 0),
                .init(
                    color: .black.opacity(isLightweight ? 0 : 1),
                    location: QuickInputPanelLayout.historyDissolveHiddenLocation
                ),
                .init(
                    color: .black.opacity(isLightweight ? QuickInputPanelLayout.historyDissolveMidOpacity : 1),
                    location: QuickInputPanelLayout.historyDissolveMidLocation
                ),
                .init(color: .black, location: QuickInputPanelLayout.historyDissolveCrispLocation),
                .init(color: .black, location: 1)
            ],
            startPoint: .top,
            endPoint: .bottom
        )
    }
    private var bottomFadeSurfaceOpacity: Double {
        effectiveBackgroundMode == .solid
            ? QuickInputPanelLayout.historySolidSurfaceOpacity
            : QuickInputPanelLayout.historyLightweightBottomFadeOpacity
    }

    private var anchorIndex: Int {
        guard let anchorItemID,
              let index = items.firstIndex(where: { $0.id == anchorItemID }) else {
            return items.startIndex
        }
        return index
    }

    private var earlierItems: [PickyMainConversationTimelineItem] {
        Array(items[..<anchorIndex])
    }

    private var currentTurnItems: [PickyMainConversationTimelineItem] {
        guard !items.isEmpty else { return [] }
        return Array(items[anchorIndex...])
    }

    private var maximumScrollHeight: CGFloat {
        QuickInputHistoryPolicy.scrollHeightLimit(
            cardHeightLimit: viewModel.historyCardHeightLimit
        ) ?? 0
    }

    private var scrollHeight: CGFloat {
        guard trailingTurnHeight > 0 else { return maximumScrollHeight }
        return min(trailingTurnHeight, maximumScrollHeight)
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    GeometryReader { geometry in
                        Color.clear.preference(
                            key: QuickInputHistoryScrollOffsetKey.self,
                            value: geometry.frame(in: .named(scrollCoordinateSpaceName)).minY
                        )
                    }
                    .frame(height: 0)

                    // The transcript is capped at 100 messages. Keep all rows
                    // materialized so the initial scroll-to-last-turn target
                    // exists before the proxy resolves it.
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(earlierItems) { item in
                            entry(item)
                        }

                        VStack(alignment: .leading, spacing: 14) {
                            ForEach(currentTurnItems) { item in
                                entry(item)
                            }
                        }
                        .background(
                            GeometryReader { proxy in
                                Color.clear.preference(
                                    key: QuickInputHistoryTrailingTurnHeightKey.self,
                                    value: proxy.size.height
                                )
                            }
                        )
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14)
                .background(
                    GeometryReader { geometry in
                        Color.clear.preference(
                            key: QuickInputHistoryContentBottomKey.self,
                            value: geometry.frame(in: .named(scrollCoordinateSpaceName)).maxY
                        )
                    }
                )
            }
            .coordinateSpace(name: scrollCoordinateSpaceName)
            .frame(height: scrollHeight)
            // Fades sit outside the vertical padding so they start at the
            // card's actual edge — starting them at the viewport edge paints a
            // visible seam 10pt below the rounded top.
            .padding(.vertical, QuickInputPanelLayout.historyVerticalPadding)
            .overlay(alignment: .top) {
                if showsTopFade {
                    LinearGradient(
                        colors: [
                            DS.Colors.surface1.opacity(topFadeSurfaceOpacity),
                            DS.Colors.surface1.opacity(0)
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: min(
                        QuickInputPanelLayout.historyTopFadeHeight + QuickInputPanelLayout.historyVerticalPadding,
                        scrollHeight + QuickInputPanelLayout.historyVerticalPadding
                    ))
                    .allowsHitTesting(false)
                }
            }
            .overlay(alignment: .bottom) {
                if hasContentBelowViewport {
                    LinearGradient(
                        colors: [
                            DS.Colors.surface1.opacity(0),
                            DS.Colors.surface1.opacity(bottomFadeSurfaceOpacity)
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: min(
                        QuickInputPanelLayout.historyBottomFadeHeight + QuickInputPanelLayout.historyVerticalPadding,
                        scrollHeight + QuickInputPanelLayout.historyVerticalPadding
                    ))
                    .allowsHitTesting(false)
                }
            }
            .accessibilityLabel(L10n.t("quickInput.recentConversation"))
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous))
            .background(QuickInputHistoryCardBackground(mode: effectiveBackgroundMode))
            // Negative padding lets the mask cover the solid card's shadow
            // spill instead of clipping it at the card bounds.
            .mask(cardDissolveMask.padding(-QuickInputPanelLayout.shadowOutset))
            // Animate only toward solid. The reset back to lightweight happens
            // while re-presenting the retained panel, and animating it there
            // plays a distracting solid→translucent transition on open.
            .animation(
                effectiveBackgroundMode == .solid
                    ? .easeInOut(duration: QuickInputPanelLayout.historyBackgroundTransitionDuration)
                    : nil,
                value: effectiveBackgroundMode
            )
            .onAppear { scrollToAnchor(proxy) }
            .onChange(of: viewModel.presentationID) { _ in
                hasContentAboveViewport = true
                hasContentBelowViewport = false
                scrollToAnchor(proxy)
            }
            .onChange(of: items.last?.id) { _ in
                hasContentAboveViewport = true
                hasContentBelowViewport = false
                scrollToAnchor(proxy)
            }
            // A question that starts waiting, or one that was just answered, moves the start.
            .onChange(of: anchorItemID) { _ in
                scrollToAnchor(proxy)
            }
            .onPreferenceChange(QuickInputHistoryScrollOffsetKey.self) { offset in
                updateContentAboveViewport(offset)
            }
            .onPreferenceChange(QuickInputHistoryContentBottomKey.self) { bottom in
                updateContentBelowViewport(bottom)
            }
            .onPreferenceChange(QuickInputHistoryTrailingTurnHeightKey.self) { height in
                guard abs(trailingTurnHeight - height) > 0.5 else { return }
                trailingTurnHeight = height
                viewModel.onFittingSizeChanged()
            }
        }
    }

    @ViewBuilder
    private func entry(_ item: PickyMainConversationTimelineItem) -> some View {
        switch item {
        case .message(let message):
            PickyMainAgentTranscriptRow(message: message, mainAgentName: mainAgentName)
        case .task(let row):
            QuickInputMainTaskRow(row: row)
        case .decision(let row) where row.isRecord:
            QuickInputMainDelegationRecord(row: row, opener: viewModel.pickleOpener) { viewModel.openPickle($0) }
        case .decision(let row):
            QuickInputMainDelegationBlock(row: row, store: tasks)
        }
    }

    private func updateContentAboveViewport(_ offset: CGFloat) {
        let nextValue = hasEarlierItems && offset < -0.5
        guard hasContentAboveViewport != nextValue else { return }

        var transaction = Transaction()
        transaction.animation = nil
        withTransaction(transaction) {
            hasContentAboveViewport = nextValue
        }
    }

    private func updateContentBelowViewport(_ contentBottom: CGFloat) {
        let nextValue = QuickInputHistoryPolicy.hasContentBelowViewport(
            contentBottom: contentBottom,
            viewportHeight: scrollHeight
        )
        guard hasContentBelowViewport != nextValue else { return }

        var transaction = Transaction()
        transaction.animation = nil
        withTransaction(transaction) {
            hasContentBelowViewport = nextValue
        }
    }

    private func scrollToAnchor(_ proxy: ScrollViewProxy) {
        guard let anchorItemID else { return }
        // Let the revised transcript finish laying out before resolving the
        // anchor. This keeps a freshly appended turn at its prompt rather than
        // at the previous content height.
        DispatchQueue.main.async {
            proxy.scrollTo(anchorItemID, anchor: .top)
        }
    }
}

private struct QuickInputHistoryCardBackground: View {
    let mode: QuickInputHistoryBackgroundMode

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
    }

    var body: some View {
        ZStack {
            lightweightSurface
                .opacity(mode == .lightweight ? 1 : 0)
            solidSurface
                .opacity(mode == .solid ? 1 : 0)
        }
        // Keep the transition scoped to chrome so a scroll never animates the
        // card's height, rows, or viewport fades. Solid-only direction: the
        // reset to lightweight must be instant (see the dissolve mask note).
        .animation(
            mode == .solid
                ? .easeInOut(duration: QuickInputPanelLayout.historyBackgroundTransitionDuration)
                : nil,
            value: mode
        )
    }

    /// A plain translucent surface — the card-wide dissolve mask supplies the
    /// vertical fade, so no per-layer gradients or blur are needed here.
    private var lightweightSurface: some View {
        shape
            .fill(DS.Colors.surface1.opacity(QuickInputPanelLayout.historyLightweightSurfaceOpacity))
            .overlay(
                shape.stroke(DS.Colors.borderSubtle.opacity(0.35), lineWidth: 0.8)
            )
    }

    private var solidSurface: some View {
        shape
            .fill(DS.Colors.surface1.opacity(QuickInputPanelLayout.historySolidSurfaceOpacity))
            .overlay(
                shape.stroke(DS.Colors.borderSubtle.opacity(0.55), lineWidth: 0.8)
            )
            .shadow(
                color: Color.black.opacity(QuickInputPanelLayout.mainShadowOpacity),
                radius: QuickInputPanelLayout.mainShadowRadius,
                x: 0,
                y: QuickInputPanelLayout.mainShadowYOffset
            )
            .shadow(
                color: Color.black.opacity(QuickInputPanelLayout.tightShadowOpacity),
                radius: QuickInputPanelLayout.tightShadowRadius,
                x: 0,
                y: QuickInputPanelLayout.tightShadowYOffset
            )
    }
}

private struct QuickInputHistoryScrollOffsetKey: PreferenceKey {
    static var defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

private struct QuickInputHistoryContentBottomKey: PreferenceKey {
    static var defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

private struct QuickInputHistoryTrailingTurnHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

