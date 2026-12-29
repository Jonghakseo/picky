//
//  PickyMainQuestionPanelManager.swift
//  Picky
//
//  Floating main-agent askUserQuestion panel lifecycle.
//

import AppKit
import SwiftUI

enum PickyMainQuestionPanelPolicy {
    static let cancellationValue: JSONValue = .object(["cancelled": .bool(true)])

    static func shouldPresent(request: PickyExtensionUiRequest?) -> Bool {
        request != nil
    }

    static func shouldClearPendingQuestion(after answerError: PickyErrorEvent?) -> Bool {
        answerError == nil
    }

    static func shouldReopenAfterAnswerFailure(
        requestID: String,
        activeRequestID: String?,
        error: Error?
    ) -> Bool {
        error != nil && requestID == activeRequestID
    }

    /// Esc dismisses the panel only when it is not needed to discard native IME composition.
    static func shouldCancelOnEscape(firstResponderHasMarkedText: Bool) -> Bool {
        !firstResponderHasMarkedText
    }
}

struct PickyMainQuestionPanelAnswerError: LocalizedError {
    let message: String

    var errorDescription: String? { message }
}

private final class PickyMainQuestionKeyablePanel: PickySecureSurfacePanel, PickyScreenRecordingOverlayWindow {
    var onEscape: (() -> Void)?
    var onOptionNumber: ((Int) -> Void)?
    var onReturn: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown,
           event.keyCode == 53,
           PickyMainQuestionPanelPolicy.shouldCancelOnEscape(
               firstResponderHasMarkedText: (firstResponder as? NSTextView)?.hasMarkedText() == true
           ) {
            onEscape?()
            return
        }
        if event.type == .keyDown {
            let editingText = firstResponder is NSTextView
            if let number = PickyQuestionKeyPolicy.optionNumber(
                characters: event.charactersIgnoringModifiers,
                hasShortcutModifier: !event.modifierFlags.intersection([.command, .control, .option]).isEmpty,
                isEditingText: editingText
            ), let onOptionNumber {
                onOptionNumber(number)
                return
            }
            if event.keyCode == 36 || event.keyCode == 76,
               PickyQuestionKeyPolicy.handlesReturn(
                   hasModifier: !event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty,
                   isEditingText: editingText
               ),
               let onReturn {
                onReturn()
                return
            }
        }
        super.sendEvent(event)
    }
}

enum PickyMainQuestionPanelLayout {
    static let contentWidth: CGFloat = 360
    static let shadowOutset: CGFloat = 10
    static let panelWidth: CGFloat = contentWidth + shadowOutset * 2
    /// First-frame height before SwiftUI reports the measured content height.
    static let estimatedPanelHeight: CGFloat = 220
    /// Leaves room for the grabber, header and footer within 0.7 of an 800pt screen.
    static let maximumScrollableContentHeight: CGFloat = 420
    static let maximumScreenHeightFraction: CGFloat = 0.7
    /// Full-width grab strip above the header; the capsule is centered in it.
    static let dragStripHeight: CGFloat = 20

    /// The form scrolls only past the cap; below it the panel shows every row.
    static func scrollViewHeight(contentHeight: CGFloat) -> CGFloat {
        min(max(contentHeight, 1), maximumScrollableContentHeight)
    }

    /// Centers the panel's visible card on the screen. The shadow outset is
    /// symmetric, so centering the window frame centers the card too.
    static func centeredFrame(size: CGSize, in visibleFrame: CGRect) -> CGRect {
        CGRect(
            x: visibleFrame.midX - size.width / 2,
            y: visibleFrame.midY - size.height / 2,
            width: size.width,
            height: size.height
        ).integral
    }

    static func cappedHeight(fittingHeight: CGFloat, visibleScreenHeight: CGFloat?) -> CGFloat {
        guard let visibleScreenHeight else { return fittingHeight }
        return min(fittingHeight, visibleScreenHeight * maximumScreenHeightFraction)
    }
}

@MainActor
final class PickyMainQuestionPanelManager {
    private let viewModel = PickyMainQuestionPanelViewModel()
    private let appearanceStore: PickyAppearanceStore
    private let fontScaleStore: PickyAppFontScaleStore
    private let mainAgentIdentity: PickyMainAgentIdentityStore
    private let windowing: PickyPanelWindowing
    private var panel: PickyMainQuestionKeyablePanel?
    /// Set once the user drags the panel, so a later answer-failure reopen keeps
    /// their chosen spot instead of snapping back to the cursor. Reset per request.
    private var hasUserMovedPanel = false
    private var lastContentHeight: CGFloat?
    private var isProgrammaticMove = false
    private var panelMoveObserver: NSObjectProtocol?

    /// Returns nil when agentd accepted the answer, otherwise keeps the panel
    /// open and logs the transport failure for diagnosis.
    var onAnswer: (String, JSONValue) async -> Error? = { _, _ in nil }

    /// The frame of the screen whose question the panel holds, or nil while it holds none. Pointer-side chrome
    /// (the activity chips) leaves that screen to the panel: it is drawn one window level above the panel, so
    /// beside the pointer it covered the options and buttons the user was aiming at. The value stays while an
    /// answer is being sent, when the panel is ordered out but the question is not settled yet, so the
    /// "waiting for your answer" chip does not flash back for that moment.
    var onPresentedScreenFrameChange: ((CGRect?) -> Void)?
    private var presentedScreenFrame: CGRect?

    /// The agent's pending question, kept while an app-local question (below) is in front of it.
    private var agentRequest: PickyExtensionUiRequest?
    /// App-local questions: asked by the app itself (device control approval), answered by a closure,
    /// never sent to agentd. They wait in order and show before the agent's question.
    private var localQuestions: [(request: PickyExtensionUiRequest, answer: (JSONValue) -> Void)] = []

    /// True while this panel visibly owns keyboard input (and therefore ESC as
    /// its cancel key). A hidden panel that lingers as key window does not count.
    var visiblyOwnsKeyWindow: Bool { panel?.isKeyWindow == true && panel?.isVisible == true }

    init(
        appearanceStore: PickyAppearanceStore? = nil,
        fontScaleStore: PickyAppFontScaleStore? = nil,
        mainAgentIdentity: PickyMainAgentIdentityStore? = nil,
        windowing: PickyPanelWindowing? = nil
    ) {
        self.windowing = windowing ?? .takingKeyboard
        self.appearanceStore = appearanceStore ?? PickyAppearanceStore()
        self.fontScaleStore = fontScaleStore ?? PickyAppFontScaleStore()
        // The fallback is read-only and in-memory; it never opens the user's settings.
        self.mainAgentIdentity = mainAgentIdentity ?? .readOnlyFallbackForLeafViews()
        viewModel.onAnswer = { [weak self] requestID, value in
            self?.sendAnswer(requestID: requestID, value: value)
        }
        viewModel.onContentHeightChange = { [weak self] height in
            self?.resizePanel(toContentHeight: height)
        }
    }

    deinit {
        if let panelMoveObserver {
            NotificationCenter.default.removeObserver(panelMoveObserver)
        }
    }

    func update(request: PickyExtensionUiRequest?) {
        agentRequest = request
        presentNext()
    }

    /// Asks an app-local question in the same panel. `answer` receives the form's answer value, or
    /// `PickyMainQuestionPanelPolicy.cancellationValue` when the user closes it. It is called once.
    func presentLocal(request: PickyExtensionUiRequest, answer: @escaping (JSONValue) -> Void) {
        localQuestions.append((request, answer))
        presentNext()
    }

    /// Removes an app-local question that nobody can answer any more (its run ended).
    func withdrawLocal(requestID: String) {
        localQuestions.removeAll { $0.request.id == requestID }
        if viewModel.request?.id == requestID { viewModel.clear() }
        presentNext()
    }

    private func presentNext() {
        let next = localQuestions.first?.request ?? agentRequest
        guard PickyMainQuestionPanelPolicy.shouldPresent(request: next), let next else {
            dismiss()
            return
        }
        show(request: next)
    }

    private func show(request: PickyExtensionUiRequest) {
        let isNewRequest = viewModel.request?.id != request.id
        let replacesPanel = PickyOverlayScreenRecordingPolicy.shouldReplaceHiddenPanel(panel)
        if replacesPanel {
            panel?.contentView = nil
            panel = nil
        }
        if panel == nil { createPanel() }
        viewModel.configure(request: request)
        if isNewRequest || replacesPanel {
            hasUserMovedPanel = false
            positionPanelCentered(on: NSEvent.mouseLocation)
        }
        orderPanelFront()
        reportPresentedScreen()
    }

    private func orderPanelFront() {
        guard let panel else { return }
        // A rebuilt panel is moved to where the old one was, which is not the user dragging it.
        isProgrammaticMove = true
        let rebuilt = windowing.show(panel, rebuild: { self.makePanel() })
        isProgrammaticMove = false
        windowing.log("question panel shown | \(windowing.describe(self.panel)) rebuilt=\(rebuilt)")
    }

    func dismiss() {
        viewModel.clear()
        panel?.orderOut(nil)
        reportPresentedScreen()
    }

    private func reportPresentedScreen() {
        let frame = viewModel.request == nil ? nil : panel?.screen?.frame
        guard frame != presentedScreenFrame else { return }
        presentedScreenFrame = frame
        onPresentedScreenFrameChange?(frame)
    }

    private func sendAnswer(requestID: String, value: JSONValue) {
        guard !viewModel.isSending else { return }
        if let index = localQuestions.firstIndex(where: { $0.request.id == requestID }) {
            let answer = localQuestions.remove(at: index).answer
            viewModel.clear()
            panel?.orderOut(nil)
            answer(value)
            presentNext()
            return
        }
        viewModel.isSending = true
        viewModel.errorMessage = nil
        panel?.orderOut(nil)

        Task { @MainActor [weak self] in
            guard let self else { return }
            let error = await self.onAnswer(requestID, value)
            guard PickyMainQuestionPanelPolicy.shouldReopenAfterAnswerFailure(
                requestID: requestID,
                activeRequestID: self.viewModel.request?.id,
                error: error
            ) else {
                return
            }

            let message = error?.localizedDescription ?? L10n.t("hud.question.sendFailed")
            print("⚠️ Failed to answer main extension UI request \(requestID): \(message)")
            self.viewModel.isSending = false
            self.viewModel.errorMessage = message
            if !self.hasUserMovedPanel {
                self.positionPanelCentered(on: NSEvent.mouseLocation)
            }
            self.orderPanelFront()
        }
    }

    private func createPanel() {
        let questionView = PickyMainQuestionPanelView(viewModel: viewModel, mainAgentIdentity: mainAgentIdentity)
            .environmentObject(appearanceStore)
            .modifier(PickyPreferredColorSchemeModifier(store: appearanceStore))
        let rootView = PickyAppFontScaleRoot(store: fontScaleStore) { questionView }
        let hostingView = NSHostingView(rootView: LocalizedHostingRoot { rootView })
        hostingView.frame = NSRect(
            x: 0,
            y: 0,
            width: PickyMainQuestionPanelLayout.panelWidth,
            height: PickyMainQuestionPanelLayout.estimatedPanelHeight
        )
        makePanel().contentView = hostingView
    }

    /// An empty panel, which becomes the manager's panel.
    private func makePanel() -> PickyMainQuestionKeyablePanel {
        let questionPanel = PickyMainQuestionKeyablePanel(
            contentRect: NSRect(
                x: 0,
                y: 0,
                width: PickyMainQuestionPanelLayout.panelWidth,
                height: PickyMainQuestionPanelLayout.estimatedPanelHeight
            ),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        questionPanel.isFloatingPanel = true
        questionPanel.level = NSWindow.Level(rawValue: NSWindow.Level.pickyCursorOverlay.rawValue - 1)
        questionPanel.isOpaque = false
        questionPanel.backgroundColor = .clear
        questionPanel.hasShadow = false
        questionPanel.hidesOnDeactivate = false
        questionPanel.isExcludedFromWindowsMenu = true
        questionPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        questionPanel.isMovableByWindowBackground = true
        questionPanel.titleVisibility = .hidden
        questionPanel.titlebarAppearsTransparent = true
        questionPanel.sharingType = PickyOverlayScreenRecordingPolicy.currentSharingType
        questionPanel.onEscape = { [weak viewModel] in viewModel?.cancel() }
        questionPanel.onOptionNumber = { [weak viewModel] number in viewModel?.applyNumberKey(number) }
        questionPanel.onReturn = { [weak viewModel] in viewModel?.performPrimary() }
        if let panelMoveObserver { NotificationCenter.default.removeObserver(panelMoveObserver) }
        panelMoveObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didMoveNotification,
            object: questionPanel,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                // A drag, or a centering on another display, can put the panel on a different screen.
                self.reportPresentedScreen()
                guard !self.isProgrammaticMove else { return }
                self.hasUserMovedPanel = true
            }
        }
        panel = questionPanel
        return questionPanel
    }

    #if DEBUG
    var viewModelForTesting: PickyMainQuestionPanelViewModel { viewModel }
    var panelForTesting: NSPanel? { panel }
    #endif

    /// SwiftUI measures the form after `configure`, so the first placement uses
    /// the last known height and this call corrects it. The panel stays centered
    /// until the user drags it; after that the top edge stays put.
    private func resizePanel(toContentHeight contentHeight: CGFloat) {
        // A cleared panel measures as bare padding; keep the last real form height.
        guard let panel, contentHeight > 0, viewModel.request != nil else { return }
        lastContentHeight = contentHeight
        let screen = panel.screen ?? NSScreen.main
        let height = PickyMainQuestionPanelLayout.cappedHeight(
            fittingHeight: contentHeight,
            visibleScreenHeight: screen?.visibleFrame.height
        )
        var frame = panel.frame
        guard abs(frame.height - height) > 0.5 else { return }
        if !hasUserMovedPanel, let visibleFrame = screen?.visibleFrame {
            frame = PickyMainQuestionPanelLayout.centeredFrame(
                size: CGSize(width: frame.width, height: height),
                in: visibleFrame
            )
        } else {
            frame.origin.y = frame.maxY - height
            frame.size.height = height
            if let visibleFrame = screen?.visibleFrame, frame.minY < visibleFrame.minY {
                frame.origin.y = visibleFrame.minY
            }
        }
        isProgrammaticMove = true
        panel.setFrame(frame, display: true)
        isProgrammaticMove = false
    }

    /// Opens on the screen the user is working on (the one under the cursor),
    /// centered rather than beside the cursor, since a question needs attention.
    private func positionPanelCentered(on cursorLocation: CGPoint) {
        guard let panel else { return }
        let screen = NSScreen.screens.first(where: { $0.frame.contains(cursorLocation) }) ?? NSScreen.main
        let panelSize = CGSize(
            width: PickyMainQuestionPanelLayout.panelWidth,
            height: PickyMainQuestionPanelLayout.cappedHeight(
                fittingHeight: lastContentHeight ?? PickyMainQuestionPanelLayout.estimatedPanelHeight,
                visibleScreenHeight: screen?.visibleFrame.height
            )
        )
        let frame = screen.map { PickyMainQuestionPanelLayout.centeredFrame(size: panelSize, in: $0.visibleFrame) }
            ?? CGRect(origin: panel.frame.origin, size: panelSize)

        isProgrammaticMove = true
        panel.setFrame(frame, display: true)
        isProgrammaticMove = false
    }
}
