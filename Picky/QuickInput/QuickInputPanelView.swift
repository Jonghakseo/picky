//
//  QuickInputPanelView.swift
//  Picky
//
//  Compact composer card that floats next to the cursor when the user
//  double-taps Control. The draft on top; under it the Pickle the draft goes
//  to (nothing for the main agent, the usual recipient), whether the screen is
//  sent with it, the Escape key that closes, and send.
//  Until 2026-12 it was a one-line capsule whose only word about the recipient
//  was the placeholder, which a typed letter replaced.
//  A draft longer than the card wraps and the card grows upward, so the whole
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
    /// The draft's row with one line of body text, and the row of controls under it.
    static let draftRowHeight: CGFloat = 30
    static let footerRowHeight: CGFloat = 22
    /// Centers the 22pt send button in the card's 20pt corner.
    static let footerBottomInset: CGFloat = 6
    static let footerTrailingInset: CGFloat = 7
    /// The card with a draft of one line. The panel is placed by it, so the
    /// card's top is where the pointer was whatever the draft grows to.
    static let composerHeight: CGFloat = draftRowHeight + footerRowHeight + footerBottomInset
    /// A draft wraps onto this many lines at most; past them the field scrolls.
    static let maxDraftLines = 5
    /// The capsule's radius from before the card: a card of one line still reads as round.
    static let pillCornerRadius: CGFloat = 20
    /// The draft's text column, shared with the history card's transcript column.
    static let contentInset: CGFloat = 14
    /// The least space kept above the draft's lines, and the space under them.
    static let minimumDraftTopInset: CGFloat = 6
    static let draftBottomInset: CGFloat = 5

    /// The space above the draft's lines: what puts one line of body text in
    /// `draftRowHeight`. It stays the same when the draft wraps, so the line
    /// being typed does not move and the controls stay under it.
    static func draftTopInset(fontScale: CGFloat) -> CGFloat {
        let lineHeight = lineMeasure.defaultLineHeight(for: PickyHUDTypography.bodyNSFont(fontScale: fontScale))
        return max(minimumDraftTopInset, draftRowHeight - draftBottomInset - lineHeight)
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
    /// Component-level optical fade: shallow enough to leave the anchored
    /// prompt legible while still indicating earlier transcript above it.
    static let historyTopFadeHeight: CGFloat = 18
    static let historySolidSurfaceOpacity: Double = 0.96
    /// Until the user scrolls, the card is a translucent surface whose whole
    /// body (background, border, and message text together) dissolves toward
    /// the top through one vertical mask, so it reads shorter than it is.
    static let historyLightweightSurfaceOpacity: Double = 0.55
    /// Dissolve mask stops, measured from the top of the card: the top 20%
    /// band is fully invisible, ~30% visible mid-fade, crisp bottom 30%.
    static let historyDissolveHiddenLocation: CGFloat = 0.2
    static let historyDissolveMidLocation: CGFloat = 0.45
    static let historyDissolveMidOpacity: Double = 0.3
    static let historyDissolveCrispLocation: CGFloat = 0.7
    static let historyVerticalPadding: CGFloat = 10
    static let historyBackgroundTransitionDuration: Double = 0.15
    /// The composer card and the solid history card draw `PickyFloatingChromeSurface`'s shadows.
    static let mainShadowOpacity = PickyFloatingChromeSurface.mainShadowOpacity
    static let mainShadowRadius = PickyFloatingChromeSurface.mainShadowRadius
    static let mainShadowYOffset = PickyFloatingChromeSurface.mainShadowYOffset
    static let tightShadowOpacity = PickyFloatingChromeSurface.tightShadowOpacity
    static let tightShadowRadius = PickyFloatingChromeSurface.tightShadowRadius
    static let tightShadowYOffset = PickyFloatingChromeSurface.tightShadowYOffset
    static var shadowOutset: CGFloat { PickyFloatingChromeSurface.shadowOutset }
    static let panelWidth: CGFloat = pillWidth + shadowOutset * 2
    static let estimatedPanelHeight: CGFloat = composerHeight + shadowOutset * 2
}

@MainActor
final class QuickInputPanelViewModel: ObservableObject {
    @Published var draftText: String = ""
    /// The main-agent message the next send replies to (a transcript row's Reply). A Pickle recipient does not take it.
    @Published var replyTo: PickyReplyReference?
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
    /// Continues or resends a failed main turn. Apart from `onSubmit`, so the draft and its reply quote stay in the composer.
    var onRecoverMainTurn: PickyMainFailureSend?
    var onStartNewSession: @MainActor () async -> String? = { nil }
    var onClose: () -> Void = {}
    var onToggleScreenContext: () -> Void = {}
    /// Opens the Pickle an answered question created. Nil where nothing can open one.
    var pickleOpener: PickyPickleOpener?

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
    @State private var isFieldFocused = false
    @State private var focusesField = false
    @Environment(\.pickyAppFontScale) private var fontScale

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

            composerCard
        }
        .frame(width: pillWidth, alignment: .leading)
        .padding(shadowOutset)
        .frame(width: QuickInputPanelLayout.panelWidth, alignment: .leading)
        // The content sits on the panel's bottom edge, where the panel is
        // anchored, and may be shorter than the panel. Around content of a
        // fixed height AppKit shortens the panel by itself when a draft loses a
        // line, keeping the top edge, and the pill floats up.
        .frame(maxHeight: .infinity, alignment: .bottom)
        // The panel stays alive after dismissal, so every presentation asks for the cursor again.
        .onAppear { focusesField = true }
        .onChange(of: viewModel.presentationID) { _, _ in focusesField = true }
    }

    /// Two rows: the draft, and under it the Pickle it goes to, the screen toggle, Escape, and send. A draft
    /// too long for one line wraps and the card grows upward, like a chat composer: the panel's bottom
    /// edge is where it was invoked, so the line being typed and the controls stay where they are and
    /// the earlier lines move up. A failed send says so inside the card, above the controls.
    private var composerCard: some View {
        let prompt = viewModel.recipient.prompt(mainAgentName: identity.displayName)
        return VStack(alignment: .leading, spacing: 0) {
            if let reply = viewModel.replyTo, viewModel.recipient == .main {
                PickyComposerReplyChipView(reply: reply) { viewModel.replyTo = nil }
                    .padding(.horizontal, QuickInputPanelLayout.contentInset)
                    .padding(.top, DS.Spacing.space2)
            }
            PickyGrowingTextEditor(
                text: $viewModel.draftText, placeholder: prompt,
                lines: 1...QuickInputPanelLayout.maxDraftLines, fontSize: PickyHUDTypography.bodyNSFont(fontScale: 1).pointSize,
                fontWeight: .medium, textColor: DS.Colors.textPrimary, placeholderColor: Color(nsColor: .placeholderTextColor),
                accessibilityLabel: prompt, isFocused: $isFieldFocused,
                focusRequest: $focusesField, onSubmit: { viewModel.submit() }, onCancel: { viewModel.close() })
                .padding(.horizontal, QuickInputPanelLayout.contentInset)
                .padding(.top, QuickInputPanelLayout.draftTopInset(fontScale: fontScale))
                .padding(.bottom, QuickInputPanelLayout.draftBottomInset)
                .frame(maxWidth: .infinity, minHeight: QuickInputPanelLayout.draftRowHeight, alignment: .bottomLeading)

            if let errorMessage = viewModel.errorMessage {
                errorLine(errorMessage)
            }

            HStack(spacing: DS.Spacing.space2) {
                // A long Pickle name takes the room the spacer would, and is cut only when the row is full.
                pickleRecipientLabel
                    .layoutPriority(1)
                if let screenCount = viewModel.screenContextIncludedCount {
                    QuickInputScreenContextButton(
                        includedCount: screenCount,
                        toggle: { viewModel.toggleScreenContext() }
                    )
                }
                Spacer(minLength: DS.Spacing.space1)
                closeButton
                sendButton
            }
            .frame(height: QuickInputPanelLayout.footerRowHeight)
            .padding(.leading, QuickInputPanelLayout.contentInset)
            .padding(.trailing, QuickInputPanelLayout.footerTrailingInset)
            .padding(.bottom, QuickInputPanelLayout.footerBottomInset)
        }
        .pickyFloatingChromeSurface(
            RoundedRectangle(cornerRadius: QuickInputPanelLayout.pillCornerRadius, style: .continuous)
        )
    }

    /// The Pickle the draft goes to. It stays after the first typed letter, which the placeholder does
    /// not. The main agent is where a draft goes unless the user armed a Pickle, so it has no label:
    /// the card says a recipient only when it is not the usual one.
    @ViewBuilder private var pickleRecipientLabel: some View {
        if case .pickle(_, let label) = viewModel.recipient {
            HStack(spacing: DS.Spacing.space1) {
                PickyThemeGlyph(slot: .pickle, tint: DS.Colors.accentText)
                    .frame(width: 10, height: 10)
                Text(verbatim: label)
            }
            .font(PickyHUDTypography.metaMedium)
            .foregroundStyle(DS.Colors.textSecondary)
            .lineLimit(1)
            .truncationMode(.tail)
            .accessibilityElement(children: .combine)
        }
    }

    private func errorLine(_ message: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(DS.Colors.destructive)
                .accessibilityHidden(true)
            Text(message)
                .foregroundColor(DS.Colors.destructiveText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(PickyHUDTypography.status)
        .padding(.horizontal, QuickInputPanelLayout.contentInset)
        .padding(.bottom, QuickInputPanelLayout.footerBottomInset)
    }

    private var sendButton: some View {
        Button(action: { viewModel.submit() }) {
            Group {
                if viewModel.isSending {
                    ProgressView()
                        .controlSize(.small)
                        .scaleEffect(0.8)
                } else {
                    Image(systemName: "arrow.up")
                        .pickyFont(size: 10.5, weight: .bold)
                }
            }
            .frame(width: QuickInputPanelLayout.footerRowHeight, height: QuickInputPanelLayout.footerRowHeight)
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

    /// The Escape key drawn as a key: it says which key closes, and a click on it closes too.
    private var closeButton: some View {
        Button(action: { viewModel.close() }) {
            Text(L10n.t("overlay.mainCancel.escapeKey"))
                .font(PickyHUDTypography.minimumMonospacedMedium)
                .foregroundColor(DS.Colors.textSecondary)
                // A full row cuts the Pickle's name, never the key's.
                .fixedSize()
                .padding(.horizontal, DS.Spacing.space1)
                .frame(height: 16)
                .overlay(
                    RoundedRectangle(cornerRadius: 4, style: .continuous) // design-token-exception: 16pt keycap; the 6pt compact radius reads as a pill at this height
                        .strokeBorder(DS.Colors.borderStrong, lineWidth: 0.8)
                )
                .frame(minWidth: 28, minHeight: QuickInputPanelLayout.footerRowHeight)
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

/// The screen toggle under the draft. Its words say whether the next request takes the screen with
/// it, and a click flips that. Until 2026-12 it was an icon alone, and a slash was the only sign of "off".
struct QuickInputScreenContextButton: View {
    let includedCount: Int
    let toggle: () -> Void

    private var isIncluded: Bool { includedCount > 0 }

    var body: some View {
        Button {
            toggle()
        } label: {
            HStack(spacing: 3) {
                icon
                Text(Self.label(includedCount: includedCount))
                    .font(PickyHUDTypography.metaMedium)
                    .lineLimit(1)
            }
            .foregroundColor(isIncluded ? DS.Colors.accentText : DS.Colors.textSecondary)
            .padding(.horizontal, 6) // design-token-exception: 18pt mini pill; the 8pt step reads as a full-size chip
            .frame(height: 18)
            .background(
                Capsule(style: .continuous)
                    .fill(isIncluded ? DS.Colors.accentSubtle : Color.clear)
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(isIncluded ? Color.clear : DS.Colors.borderStrong, lineWidth: 0.8)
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

    /// The glyph is as large as the text size makes it, and the slash is drawn over whatever that is.
    private var icon: some View {
        Image(systemName: "display")
            .pickyFont(size: 9.5, weight: .semibold)
            .overlay {
                if !isIncluded {
                    // SF Symbols has no display.slash; a surface-colored stroke cuts the glyph under the slash.
                    ZStack {
                        QuickInputSlashShape()
                            .stroke(DS.Colors.surface1, style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
                        QuickInputSlashShape()
                            .stroke(DS.Colors.textSecondary, style: StrokeStyle(lineWidth: 1.2, lineCap: .round))
                    }
                }
            }
            .accessibilityHidden(true)
    }

    /// The words on the toggle.
    static func label(includedCount: Int) -> String {
        switch includedCount {
        case 0: L10n.t("quickInput.screenContext.label.excluded")
        case 1: L10n.t("quickInput.screenContext.label.included")
        default: L10n.t("quickInput.screenContext.label.includedCount", includedCount)
        }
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
    /// Starts true so the initial scroll-to-last-turn presentation immediately
    /// shows the top fade when prior messages exist; the scroll offset
    /// preference clears it once the user reaches the transcript's actual top.
    @State private var hasContentAboveViewport = true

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
    /// The card has one height whatever the transcript holds. It does not
    /// follow the height of its last turn. A turn shorter than the card
    /// leaves the rest of the card empty.
    private var scrollHeight: CGFloat {
        QuickInputHistoryPolicy.scrollHeightLimit(
            cardHeightLimit: viewModel.historyCardHeightLimit
        ) ?? 0
    }

    var body: some View {
        ScrollViewReader { proxy in
            let history = ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    GeometryReader { geometry in
                        Color.clear.preference(
                            key: QuickInputHistoryContentAboveKey.self,
                            value: hasEarlierItems
                                && geometry.frame(in: .named(scrollCoordinateSpaceName)).minY < -0.5
                        )
                    }
                    .frame(height: 0)

                    // The transcript is capped at 100 messages. Keep all rows
                    // materialized so the initial scroll-to-last-turn target
                    // exists before the proxy resolves it.
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(items) { item in
                            entry(item)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, QuickInputPanelLayout.contentInset)
            }
            .coordinateSpace(name: scrollCoordinateSpaceName)
            .frame(height: scrollHeight)
            // The fade sits outside the vertical padding so it starts at the
            // card's actual edge. Starting it at the viewport edge paints a
            // visible seam 10pt below the rounded top. Only the top has one.
            // Content that continues below is cut at the card's bottom edge.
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
            scrollToAnchorOnChange(history, proxy: proxy)
                .onPreferenceChange(QuickInputHistoryContentAboveKey.self) { isAbove in
                    guard let isAbove, hasContentAboveViewport != isAbove else { return }
                    withoutAnimation { hasContentAboveViewport = isAbove }
                }
        }
    }

    // The three `onChange(of:perform:)` below are deprecated but stay: the new form reads the new view state, so the
    // history would scroll to the new anchor instead of the previous one (docs/swift-concurrency.md).
    @diagnose(DeprecatedDeclaration, as: ignored)
    private func scrollToAnchorOnChange(_ content: some View, proxy: ScrollViewProxy) -> some View {
        content
            .onChange(of: viewModel.presentationID) { _ in
                scrollToAnchor(proxy)
            }
            .onChange(of: items.last?.id) { _ in
                scrollToAnchor(proxy)
            }
            // A question that starts waiting, or one that was just answered, moves the start.
            .onChange(of: anchorItemID) { _ in
                scrollToAnchor(proxy)
            }
    }

    @ViewBuilder
    private func entry(_ item: PickyMainConversationTimelineItem) -> some View {
        switch item {
        case .message(let message):
            PickyMainAgentTranscriptRow(
                message: message,
                mainAgentName: mainAgentName,
                onReply: { viewModel.replyTo = $0 },
                onSend: message.id == viewModel.recentMessages.last?.id ? viewModel.onRecoverMainTurn : nil,
                lastRequest: viewModel.recentMessages.failedRequest
            )
        case .task(let row):
            QuickInputMainTaskRow(row: row)
        case .decision(let row) where row.isRecord:
            QuickInputMainDelegationRecord(row: row, opener: viewModel.pickleOpener) { viewModel.openPickle($0) }
        case .decision(let row):
            QuickInputMainDelegationBlock(row: row, store: tasks)
        }
    }

    private func withoutAnimation(_ change: () -> Void) {
        var transaction = Transaction()
        transaction.animation = nil
        withTransaction(transaction, change)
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
        // card's rows or its top fade. Solid-only direction: the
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

/// Transcript content lies above the scroll viewport. The key has one
/// reporter; the views beside it take part with the default, and
/// `value = nextValue()` would let that default replace what was reported.
private struct QuickInputHistoryContentAboveKey: PreferenceKey {
    static var defaultValue: Bool?

    static func reduce(value: inout Bool?, nextValue: () -> Bool?) {
        value = nextValue() ?? value
    }
}

