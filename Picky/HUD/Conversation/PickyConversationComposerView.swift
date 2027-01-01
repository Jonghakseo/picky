//
//  PickyConversationComposerView.swift
//  Picky
//
//  Composer for the conversation-style Pickle card.
//

import AppKit
import Combine
import SwiftUI
import UniformTypeIdentifiers

struct PickyConversationComposerView: View {
    /// Composer reads only metadata, message journal, and queue state needed
    /// for its own controls; it never receives a materialized SessionCard.
    let metaStore: PickySessionMetaStore
    let conversationStore: PickyConversationStore
    let queueStore: PickySessionQueueStore
    let commands: any PickySessionCommands
    private var session: PickyConversationComposerProjection {
        PickyConversationComposerProjection(
            metaStore: metaStore,
            conversationStore: conversationStore,
            queueStore: queueStore
        )
    }
    @Binding private var droppedFilePaths: [String]
    let isFileDropTargeted: Bool
    let focusRequestID: Int
    /// Set by the HUD when the user just opened this Pickle's card. The
    /// composer takes focus once, then reports back so a later remount
    /// (layout change, utility panel) does not pull focus again.
    let focusOnOpen: Bool
    var onFocusOnOpenHandled: () -> Void
    let stopRequestID: Int // bumped by the HUD when Esc outside the editor should stop
    let focusStackHeightTier: PickyConversationFocusStackHeightTier
    let isUtilityPanelOpen: Bool
    let isCommandShortcutHintVisible: Bool
    let isOptionModifierPressed: Bool
    var onToggleUtilityPanel: () -> Void
    var onRequestRewind: () -> Void
    var onTransientHeightChange: (CGFloat) -> Void
    /// A message left the composer, sent now or scheduled.
    var onMessageSent: () -> Void
    /// Ceiling for the floating scheduled panel, roughly 40% of the card.
    let scheduledPanelMaxHeight: CGFloat
    @State private var draft: String = ""
    @State private var attachments: [PickyComposerAttachment] = []
    /// The message the next send replies to; the session-owned copy lives in `commands.composerReply(for:)`.
    @State private var replyTo: PickyReplyReference?
    @State private var selectedAutocompleteIndex: Int = 0
    @State private var isAutocompleteDismissed: Bool = false
    @State private var autocompleteCapabilities: PickyAutocompleteCapabilitiesSnapshot?
    @State private var autocompleteSuggestions: PickyAutocompleteSuggestionsSnapshot?
    @State private var autocompleteCapabilitiesRequestID: String?
    @State private var autocompleteQueryRequestID: String?
    @State private var autocompleteApplyRequestID: String?
    /// TextKit reports text, selection, and IME marked-text changes separately.
    /// This is the one coalesced value allowed to restart the query task.
    @State private var autocompleteInput = PickyComposerAutocompleteInput.empty
    @State private var composerSelectionOverride: NSRange?
    @State private var appliedComposerDraftRequestID: String?
    @State private var keyDownMonitor: Any?
    @State private var measuredEditorContentHeight: CGFloat = PickyComposerEditorHeightPolicy.minimumHeight
    @State private var isFocused: Bool = false
    /// The editor is first responder of the key panel: typing lands in this composer right now.
    @State private var ownsKeyboard: Bool = false
    @State private var historyPosition: PickyComposerHistoryPosition?
    @State private var isRestoringQueue = false
    @StateObject private var scheduled = PickyComposerScheduledModel()
    @State private var localStopError: String?
    @State private var sendError: String?
    /// Set with `sendError` when the refusal can be fixed from the composer.
    @State private var sendRecovery: PickyComposerRecovery?
    /// Mirror of the session-owned send lock; see `beginComposerSubmission`.
    @State private var isSubmissionInFlight = false
    /// Follow-ups this composer sent during a turn, shown in the scheduled panel
    /// until agentd's queue (or journal) carries them.
    @State private var optimisticFollowUps: [PickyComposerOptimisticMessage] = []
    private var sharedStopError: Binding<String?>?
    var stopErrorInShelf = false
    private var stopError: String? { get { sharedStopError?.wrappedValue ?? localStopError }
        nonmutating set { if let sharedStopError { sharedStopError.wrappedValue = newValue } else { localStopError = newValue } }
    }
    @State private var isStopping = false
    @State private var stopChoiceRequest: PickyStopChoiceRequest?
    @StateObject private var runtimeControls = PickyComposerRuntimeControlsModel()
    /// Nil outside the live HUD; the mic button and voice status are hidden then.
    @Environment(\.pickyComposerDictation) private var composerDictation
    @Environment(\.pickyCronScheduleStore) private var cronScheduleStore
    /// Last dictation result appended, so a re-delivered event is ignored.
    @State private var appliedDictationTranscriptID: UUID?
    @State private var isAttachmentPickerPresented = false

    init(
        metaStore: PickySessionMetaStore,
        conversationStore: PickyConversationStore,
        queueStore: PickySessionQueueStore,
        viewModel: any PickySessionCommands,
        droppedFilePaths: Binding<[String]> = .constant([]),
        isFileDropTargeted: Bool = false,
        focusRequestID: Int = 0,
        focusOnOpen: Bool = false,
        onFocusOnOpenHandled: @escaping () -> Void = { },
        stopRequestID: Int = 0,
        focusStackHeightTier: PickyConversationFocusStackHeightTier = .regular,
        isUtilityPanelOpen: Bool = false,
        isCommandShortcutHintVisible: Bool = false,
        isOptionModifierPressed: Bool = false,
        sharedStopError: Binding<String?>? = nil,
        stopErrorInShelf: Bool = false,
        scheduledPanelMaxHeight: CGFloat = Self.defaultScheduledPanelMaxHeight,
        onToggleUtilityPanel: @escaping () -> Void = { },
        onRequestRewind: @escaping () -> Void = { },
        onTransientHeightChange: @escaping (CGFloat) -> Void = { _ in },
        onMessageSent: @escaping () -> Void = { }
    ) {
        self.scheduledPanelMaxHeight = scheduledPanelMaxHeight
        self.metaStore = metaStore
        self.conversationStore = conversationStore
        self.queueStore = queueStore
        self.commands = viewModel
        self._droppedFilePaths = droppedFilePaths
        self.isFileDropTargeted = isFileDropTargeted
        self.focusRequestID = focusRequestID
        self.focusOnOpen = focusOnOpen
        self.onFocusOnOpenHandled = onFocusOnOpenHandled
        self.stopRequestID = stopRequestID
        self.focusStackHeightTier = focusStackHeightTier
        self.isUtilityPanelOpen = isUtilityPanelOpen
        self.isCommandShortcutHintVisible = isCommandShortcutHintVisible
        self.isOptionModifierPressed = isOptionModifierPressed
        self.sharedStopError = sharedStopError
        self.stopErrorInShelf = stopErrorInShelf
        self.onToggleUtilityPanel = onToggleUtilityPanel
        self.onRequestRewind = onRequestRewind
        self.onTransientHeightChange = onTransientHeightChange
        self.onMessageSent = onMessageSent
    }

    /// Compatibility entry point for focused policy tests and previews.
    init(
        session: PickyConversationSessionCard,
        viewModel: any PickySessionCommands,
        droppedFilePaths: Binding<[String]> = .constant([]),
        isFileDropTargeted: Bool = false,
        focusRequestID: Int = 0,
        focusStackHeightTier: PickyConversationFocusStackHeightTier = .regular,
        isUtilityPanelOpen: Bool = false,
        isCommandShortcutHintVisible: Bool = false,
        isOptionModifierPressed: Bool = false,
        scheduledPanelMaxHeight: CGFloat = Self.defaultScheduledPanelMaxHeight,
        onToggleUtilityPanel: @escaping () -> Void = { },
        onRequestRewind: @escaping () -> Void = { },
        onTransientHeightChange: @escaping (CGFloat) -> Void = { _ in }
    ) {
        let metaStore = PickySessionMetaStore()
        metaStore.replace(PickySessionMetadata(card: session))
        let conversationStore = PickyConversationStore()
        conversationStore.replaceMessages(session.messages)
        let queueStore = PickySessionQueueStore()
        queueStore.replace(
            steers: session.queuedSteers,
            followUps: session.queuedFollowUps,
            scheduled: session.scheduledMessages,
            held: session.heldInputs,
            steeringMode: session.steeringMode,
            followUpMode: session.followUpMode
        )
        self.init(
            metaStore: metaStore,
            conversationStore: conversationStore,
            queueStore: queueStore,
            viewModel: viewModel,
            droppedFilePaths: droppedFilePaths,
            isFileDropTargeted: isFileDropTargeted,
            focusRequestID: focusRequestID,
            focusStackHeightTier: focusStackHeightTier,
            isUtilityPanelOpen: isUtilityPanelOpen,
            isCommandShortcutHintVisible: isCommandShortcutHintVisible,
            isOptionModifierPressed: isOptionModifierPressed,
            scheduledPanelMaxHeight: scheduledPanelMaxHeight,
            onToggleUtilityPanel: onToggleUtilityPanel,
            onRequestRewind: onRequestRewind,
            onTransientHeightChange: onTransientHeightChange
        )
    }

    var body: some View {
        let _ = PickyPerf.event("composer_body")
        let scheduledNow = scheduledPresentation
        VStack(alignment: .leading, spacing: DS.Spacing.xs) {
            scheduledSection(scheduledNow)
            if scheduled.editing != nil {
                PickyScheduledMessageEditBarView(onCancel: cancelScheduledEdit)
            }
            if let scheduledError = scheduled.composerVisibleError(isSurfaceVisible: scheduledNow.isVisible) {
                Label(scheduledError, systemImage: "exclamationmark.triangle")
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.destructiveText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // A refused message comes back into the editor; this says why it did not go out.
            if sendRecovery == .missingWorkingDirectory, PickyMissingWorkingDirectoryNotice.canRender(metaStore) {
                PickyMissingWorkingDirectoryNotice(metaStore: metaStore, commands: commands) {
                    sendRecovery = nil
                    sendError = nil
                }
            } else if let notice = sendError ?? (stopErrorInShelf ? nil : stopError.map { L10n.t("hud.asyncTasks.stopError", $0) }) {
                Label(notice, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(DS.Colors.destructiveText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            screenContextAttachmentChip
            if let composerDictation {
                PickyComposerVoiceStatusRow(controller: composerDictation, sessionID: session.id)
            }
            // The custom layout reports only the composer's size, so opening
            // suggestions never reflows the card. It measures the popup itself
            // and places its bottom edge 4pt above the composer's top edge.
            PickyComposerAutocompleteOverlayLayout {
                composerSurface
                if autocompleteIsVisible {
                    autocompletePanel
                }
            }
            // The popup grows upward over the rows above the composer, so it has
            // to sit above the scheduled summary line (zIndex 2) as well.
            .zIndex(3)
        }
        .onAppear {
            commands.ensureSlashCommandsLoaded(sessionID: session.id)
            requestAutocompleteCapabilities()
            installKeyDownMonitorIfNeeded()
            restorePersistedDraftIfNeeded()
            restorePersistedAttachmentsIfNeeded()
            applyComposerDraftRequestIfNeeded(commands.composerDraftRequest(for: session.id))
            replyTo = commands.composerReply(for: session.id)
            synchronizeAutocompleteInput(text: draft)
            runtimeControls.loadOptions(commands: commands, sessionID: session.id)
            focusOnOpenIfRequested()
            scheduled.attach(commands: commands, sessionID: session.id)
            // A Pickle stopped from the HUD or the card menu opens with its held messages listed.
            scheduled.reconcile(with: scheduledPresentation, in: scheduledEditComposer)
        }
        .onReceive(composerDictationTranscripts) { transcript in
            appendDictatedTranscript(transcript)
        }
        .onDisappear {
            composerDictation?.cancel(sessionID: session.id)
            commands.updateComposerDraft(draft, sessionID: session.id)
            persistAttachments()
            scheduled.detach()
            removeKeyDownMonitor()
            runtimeControls.cancelLoad()
            onTransientHeightChange(0)
        }
        .onReceive(commands.composerDraftRequestPublisher(for: session.id)) { request in
            applyComposerDraftRequestIfNeeded(request)
        }
        .onReceive(commands.composerReplyPublisher(for: session.id)) { reply in
            guard reply != replyTo else { return }
            replyTo = reply
            if reply != nil { focusComposerIfPossible() }
        }
        .onReceive(commands.composerScheduledEditPublisher(for: session.id)) { scheduled.sync($0, in: scheduledEditComposer) }
        .onChange(of: autocompleteInput.isComposing) { _, isComposing in
            guard !isComposing else { return }
            applyComposerDraftRequestIfNeeded(commands.composerDraftRequest(for: session.id))
        }
        .onReceive(commands.composerSubmissionInFlightPublisher(for: session.id)) { inFlight in
            isSubmissionInFlight = inFlight
        }
        .onReceive(commands.optimisticComposerMessagesPublisher(for: session.id)) { messages in
            let followUps = messages.filter { $0.placement == .scheduledFollowUp }
            if followUps != optimisticFollowUps { optimisticFollowUps = followUps }
        }
        .onChange(of: focusRequestID) { _, _ in
            focusComposerIfPossible()
        }
        // Switching cards can reuse this composer, so the request may arrive
        // as a change rather than at appear.
        .onChange(of: focusOnOpen) { _, _ in focusOnOpenIfRequested() }
        .onChange(of: isFocused) { _, focused in
            if focused { commands.warmSession(sessionID: session.id) }
        }
        .onChange(of: stopRequestID) { _, _ in stopIfPossible() }
        .onChange(of: scheduledNow) { _, presentation in
            scheduled.reconcile(with: presentation, in: scheduledEditComposer)
        }
        .onChange(of: droppedFilePaths) { _, paths in
            guard !paths.isEmpty else { return }
            appendAttachmentPaths(paths)
            droppedFilePaths = []
        }
        .onChange(of: session.id) { _, _ in
            // A refusal, and above all its recovery buttons, belongs to the Pickle it came from.
            sendError = nil
            sendRecovery = nil
            attachments = commands.persistedComposerAttachmentPaths(for: session.id)
                .map { PickyComposerAttachment(path: $0) }
            scheduled.reset()
            scheduled.attach(commands: commands, sessionID: session.id)
            scheduled.reconcile(with: scheduledPresentation, in: scheduledEditComposer)
            measuredEditorContentHeight = PickyComposerEditorHeightPolicy.minimumHeight
            onTransientHeightChange(0)
            historyPosition = nil
            resetAutocompleteState()
            synchronizeAutocompleteInput(text: draft)
            requestAutocompleteCapabilities()
            runtimeControls.reset()
            runtimeControls.loadOptions(commands: commands, sessionID: session.id)
        }
        .onChange(of: attachments) { _, _ in
            persistAttachments()
        }
        .onReceive(commands.autocompleteEvents) { event in
            applyAutocompleteEvent(event)
        }
        .pickyStopChoiceAlert($stopChoiceRequest) { sessionID, scope in
            guard sessionID == session.id else { return }
            stop(scope: scope)
        }
        .fileImporter(
            isPresented: $isAttachmentPickerPresented,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true
        ) { result in
            guard case let .success(urls) = result else { return }
            appendAttachmentPaths(urls.map(\.path))
        }
        .task(id: AutocompleteQueryKey(
            sessionID: session.id,
            input: autocompleteInput,
            generation: autocompleteCapabilities?.generation,
            triggerCharacters: autocompleteCapabilities?.triggerCharacters ?? [],
            isDismissed: isAutocompleteDismissed
        )) {
            let input = autocompleteInput
            guard let capabilities = autocompleteCapabilities,
                  capabilities.generation > 0,
                  !input.isComposing,
                  !isAutocompleteDismissed,
                  PickyComposerAutocompletePolicy.shouldQuery(
                    text: input.text,
                    cursorLocation: input.cursorLocation,
                    triggerCharacters: capabilities.triggerCharacters
                  )
            else { return }
            PickyPerf.event("composer_autocomplete_query_task_started")
            do {
                try await Task.sleep(nanoseconds: Self.autocompleteDebounceNanoseconds)
            } catch {
                return
            }
            guard !Task.isCancelled,
                  let position = PickyComposerAutocompletePolicy.cursorPosition(
                    in: input.text,
                    utf16Offset: input.cursorLocation
                  )
            else { return }
            PickyPerf.event("composer_autocomplete_query_sent")
            autocompleteQueryRequestID = commands.queryAutocomplete(
                sessionID: session.id,
                generation: capabilities.generation,
                lines: position.lines,
                cursorLine: position.line,
                cursorCol: position.column,
                draftRevision: input.revision,
                draftFingerprint: input.fingerprint,
                force: false
            )
        }
    }

    private struct AutocompleteQueryKey: Equatable {
        let sessionID: String
        let input: PickyComposerAutocompleteInput
        let generation: Int?
        let triggerCharacters: [String]
        let isDismissed: Bool
    }

    /// Both pending surfaces live here: queued follow-ups and delayed-action
    /// timed messages. The expanded list floats so the transcript keeps its
    /// height and scroll position.
    var scheduledPresentation: PickyScheduledMessagesPresentation {
        .composer(
            session,
            optimisticFollowUps: optimisticFollowUps,
            cronSchedules: cronScheduleStore?.schedules(piSessionFilePath: session.piSessionFilePath) ?? []
        )
    }

    private func scheduledSection(_ presentation: PickyScheduledMessagesPresentation) -> some View {
        PickyComposerScheduledSurface(
            presentation: presentation,
            model: scheduled,
            composer: scheduledEditComposer,
            maxHeight: resolvedScheduledPanelMaxHeight,
            onOpenCalendar: cronScheduleStore?.openCalendarInHub
        )
    }

    private var resolvedScheduledPanelMaxHeight: CGFloat {
        focusStackHeightTier == .constrained
            ? min(scheduledPanelMaxHeight, Self.constrainedScheduledPanelMaxHeight)
            : scheduledPanelMaxHeight
    }

    private var scheduledEditComposer: PickyScheduledEditComposer {
        PickyScheduledEditComposer(
            commands: commands,
            sessionID: session.id,
            content: PickyComposerContent(text: draft, attachmentPaths: attachments.map(\.path)),
            apply: applyEditedContent
        )
    }

    /// Entering, leaving, or saving an edit all replace the editor's text and chips.
    private func applyEditedContent(_ content: PickyComposerContent) {
        draft = content.text
        attachments = content.attachmentPaths.map { PickyComposerAttachment(path: $0) }
        synchronizeAutocompleteInput(text: content.text)
        isFocused = true
    }

    private func cancelScheduledEdit() {
        scheduled.cancelEdit(in: scheduledEditComposer)
    }

    static let defaultScheduledPanelMaxHeight: CGFloat = 240
    private static let constrainedScheduledPanelMaxHeight: CGFloat = 150

    private var runtimePresentation: PickyComposerRuntimePresentation {
        PickyComposerRuntimePresentation(assistantRun: session.currentAssistantRun)
    }

    private var runtimeControlsBar: some View {
        PickyConversationRuntimeControlsView(
            presentation: runtimePresentation,
            actionError: runtimeControls.actionError,
            sessionID: session.id,
            isModelPickerPresented: $runtimeControls.isModelPickerPresented,
            runtimeOptions: runtimeControls.runtimeOptions,
            modelPickerLoadState: runtimeControls.loadState,
            isModelActionInFlight: runtimeControls.isModelActionInFlight,
            isThinkingActionInFlight: runtimeControls.isThinkingActionInFlight,
            isGlobalScopeActionInFlight: runtimeControls.isGlobalScopeActionInFlight,
            pickleRuntimeDefaults: runtimeControls.pickleRuntimeDefaults,
            scopeStaging: runtimeControls.scopeStaging,
            globalScopeApplySuccess: runtimeControls.globalScopeApplySuccess,
            onOpenModelPicker: { runtimeControls.openModelPicker(commands: commands, sessionID: session.id) },
            onRetryRuntimeOptions: { runtimeControls.loadOptions(commands: commands, sessionID: session.id) },
            onSelectModel: { runtimeControls.selectModel($0, commands: commands, sessionID: session.id) },
            onSelectThinkingLevel: { runtimeControls.selectThinkingLevel($0, commands: commands, sessionID: session.id) },
            onSetNewPickleDefaultModel: { runtimeControls.setNewPickleDefaultModel($0, commands: commands, sessionID: session.id) },
            onSetNewPickleDefaultThinking: { runtimeControls.setNewPickleDefaultThinking($0, commands: commands, sessionID: session.id) },
            onBeginGlobalScopeEditing: { runtimeControls.beginGlobalScopeEditing() },
            onSetAllModelsEnabled: { runtimeControls.setAllModelsEnabled($0, firstAvailablePattern: $1) },
            onSetStagedScopePattern: { runtimeControls.setStagedScopePattern($0, selected: $1) },
            onReloadGlobalScope: { runtimeControls.reloadGlobalScope(commands: commands, sessionID: session.id) },
            onApplyGlobalScope: { runtimeControls.applyStagedGlobalScope(commands: commands, sessionID: session.id) },
            fastMode: PickyComposerFastModeControlState(
                enabled: session.fastMode,
                supported: session.fastModeSupported,
                isUpdating: runtimeControls.isFastModeActionInFlight
            ),
            onToggleFastMode: { runtimeControls.setFastMode(!session.fastMode, commands: commands, sessionID: session.id) },
            completionNotifications: PickyComposerCompletionNotificationState(
                notifyMain: session.notifyMainOnCompletion == true,
                notifyMacOS: session.notifyMacOSOnCompletion == true,
                marksUnread: session.muteCompletionUnread != true
            ),
            onToggleNotifyMain: toggleMainPickyCompletion,
            onToggleNotifyMacOS: toggleMacOSCompletionNotification,
            onToggleMarksUnread: toggleCompletionUnreadMark
        )
    }

    private var composerSurface: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            if let replyTo {
                PickyComposerReplyChipView(reply: replyTo) { commands.setComposerReply(nil, sessionID: session.id) }
            }
            composerEditor
            attachmentChipsRow
            actionBar
        }
        .padding(.leading, DS.Spacing.space3)
        .padding(.trailing, DS.Spacing.space2)
        .padding(.top, DS.Spacing.space3)
        .padding(.bottom, DS.Spacing.sm)
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
        .background(composerBackground)
    }

    private var actionBar: some View {
        HStack(alignment: .center, spacing: DS.Spacing.xs) {
            leadingActions
            Spacer(minLength: DS.Spacing.sm)
            trailingActions
        }
        .frame(height: PickyComposerToolbarMetrics.controlSize)
    }

    /// Left: tools that put something into the message (attach, panel, voice).
    /// Their positions never depend on the model name's width. The bash badge
    /// comes last so it does not shift the icons when it appears.
    private var leadingActions: some View {
        HStack(spacing: DS.Spacing.space1) {
            attachmentButton
            PickyComposerUtilityPanelButton(isOpen: isUtilityPanelOpen,
                isShortcutHintVisible: isCommandShortcutHintVisible, action: onToggleUtilityPanel)
            if let composerDictation {
                PickyComposerMicButton(
                    controller: composerDictation,
                    sessionID: session.id,
                    isShortcutHintVisible: isCommandShortcutHintVisible
                )
            }
            if effectiveBashMode != .none {
                PickyComposerBashModeBadge(mode: effectiveBashMode)
            }
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private var attachmentButton: some View {
        Button {
            isAttachmentPickerPresented = true
        } label: {
            // While a file is dragged over the card, the attach button doubles
            // as the drop indicator.
            toolbarIcon(
                systemName: isFileDropTargeted ? "doc.badge.plus" : "paperclip",
                color: isFileDropTargeted ? DS.Colors.accentText : DS.Colors.textSecondary
            )
        }
        .buttonStyle(PickyComposerToolbarGhostButtonStyle(isActive: isFileDropTargeted))
        .help(L10n.t(isFileDropTargeted ? "hud.composer.drop.help" : "hud.composer.attachment.help"))
        .accessibilityLabel(L10n.t(isFileDropTargeted ? "hud.composer.drop.accessibilityLabel" : "hud.composer.attachment.accessibilityLabel"))
    }

    private func toolbarIcon(systemName: String, color: Color) -> some View {
        PickyComposerToolbarIcon(systemName: systemName, color: color)
    }

    private func toggleMainPickyCompletion() {
        let enabled = !(session.notifyMainOnCompletion == true)
        Task { try? await commands.setNotifyMainOnCompletion(sessionID: session.id, enabled: enabled) }
    }

    private func toggleMacOSCompletionNotification() {
        let enabled = !(session.notifyMacOSOnCompletion == true)
        Task { try? await commands.setNotifyMacOSOnCompletion(sessionID: session.id, enabled: enabled) }
    }

    private func toggleCompletionUnreadMark() {
        let muted = !(session.muteCompletionUnread == true)
        Task { try? await commands.setMuteCompletionUnread(sessionID: session.id, muted: muted) }
    }

    private var composerEditor: some View {
        ZStack(alignment: .topLeading) {
            if draft.isEmpty {
                Text(placeholder)
                    .font(PickyHUDTypography.bodyCompact)
                    .foregroundColor(DS.Colors.Composer.placeholder)
                    .padding(.top, Self.editorTextInsetHeight)
                    .allowsHitTesting(false)
            }
            PickyIMETextView(
                text: $draft,
                isFocused: $isFocused,
                // Compaction is a runtime submit barrier, not an editor lock: keep draft
                // typing/editing and persistence alive so in-progress text is not lost.
                isEditable: true,
                font: composerNSFont,
                textColor: NSColor(DS.Colors.Composer.text),
                textContainerInsetHeight: Self.editorTextInsetHeight,
                selectionOverride: $composerSelectionOverride,
                temporaryHighlightRange: autocompleteHighlightRange,
                temporaryHighlightColor: NSColor(DS.Colors.accentText),
                onMeasuredContentHeight: handleMeasuredEditorContentHeight,
                onInputChange: applyAutocompleteInput,
                routesMarkedTextReturnToReturnHandler: true,
                onReturn: handleComposerReturnKey,
                onUpArrow: handleComposerUpArrowKey,
                onDownArrow: handleComposerDownArrowKey,
                onTab: handleComposerTabKey,
                onEscape: handleComposerEscapeKey,
                onControlP: { shiftPressed in runtimeControls.cycleModel(direction: shiftPressed ? .backward : .forward, commands: commands, sessionID: session.id) },
                onCommandD: composerDictation.map { controller in
                    { controller.toggle(sessionID: session.id) }
                },
                pasteFallback: pasteFallback,
                activatesAppOnInput: true,
                ownsKeyboard: $ownsKeyboard
            )
            .frame(height: editorHeight)
            .onChange(of: draft) { _, newValue in
                commands.updateComposerDraft(newValue, sessionID: session.id)
                if !newValue.isEmpty { commands.warmSession(sessionID: session.id) }
                reportTransientHeightChange(forDraft: newValue)
            }
        }
    }

    @ViewBuilder
    private var screenContextAttachmentChip: some View {
        if isScreenContextArmed {
            HStack(spacing: 6) {
                Image(systemName: "camera.viewfinder")
                    .pickyFont(size: 10, weight: .semibold)
                Text("hud.composer.steerTarget")
                    .font(PickyHUDTypography.status)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Button {
                    commands.clearScreenContextTarget(sessionID: session.id)
                } label: {
                    Image(systemName: "xmark")
                        .pickyFont(size: 8.5, weight: .bold)
                        .frame(width: 14, height: 14)
                }
                .buttonStyle(.plain)
                .help(L10n.t("hud.composer.screenContext.cancel"))
                .accessibilityLabel(L10n.t("hud.composer.screenContext.cancel"))
            }
            .foregroundColor(DS.Colors.accentText)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(Capsule().fill(DS.Colors.accentSubtle.opacity(0.34)))
            .overlay(Capsule().stroke(DS.Colors.accentText.opacity(0.28), lineWidth: 0.7))
            .transition(.opacity.combined(with: .move(edge: .bottom)))
        }
    }

    private var isScreenContextArmed: Bool {
        commands.screenContextTargetSessionID == session.id
    }

    // MARK: - Autocomplete

    /// Pi's composed provider is the single source for slash, path, and extension
    /// completions. Keeping one surface preserves wrapper fallback and custom
    /// applyCompletion semantics instead of racing three independent providers.
    @ViewBuilder
    private var autocompletePanel: some View {
        if let snapshot = autocompleteSuggestions, !snapshot.items.isEmpty {
            PickyComposerAutocompletePanelView(
                snapshot: snapshot,
                selectedIndex: PickySlashCommandAutocompletePolicy.clampedSelectionIndex(
                    selectedAutocompleteIndex,
                    suggestionCount: snapshot.items.count
                ),
                slashCommands: commands.slashCommandsIncludingRewindTreeCommand(
                    commands.slashCommandsBySessionID[session.id] ?? [],
                    sessionID: session.id
                ),
                onAccept: { acceptAutocomplete($0, snapshot: snapshot) }
            )
        }
    }

    private var autocompleteIsVisible: Bool {
        !autocompleteInput.isComposing
            && !isAutocompleteDismissed
            && autocompleteSuggestions?.items.isEmpty == false
    }

    private var autocompleteHighlightRange: NSRange? {
        guard !autocompleteInput.isComposing else { return nil }
        return PickyComposerAutocompletePolicy.highlightRange(
            prefix: autocompleteSuggestions?.prefix,
            cursorLocation: autocompleteInput.cursorLocation ?? autocompleteInput.text.utf16.count,
            text: autocompleteInput.text
        )
    }

    private func moveAutocompleteSelection(_ direction: PickySlashCommandNavigationDirection) -> Bool {
        guard autocompleteIsVisible, let items = autocompleteSuggestions?.items, !items.isEmpty else { return false }
        selectedAutocompleteIndex = PickySlashCommandAutocompletePolicy.movedSelectionIndex(
            current: selectedAutocompleteIndex,
            suggestionCount: items.count,
            direction: direction
        )
        return true
    }

    @discardableResult
    private func acceptSelectedAutocomplete() -> Bool {
        guard autocompleteApplyRequestID == nil,
              autocompleteIsVisible,
              let snapshot = autocompleteSuggestions,
              !snapshot.items.isEmpty
        else { return autocompleteApplyRequestID != nil }
        let selectedIndex = PickySlashCommandAutocompletePolicy.clampedSelectionIndex(
            selectedAutocompleteIndex,
            suggestionCount: snapshot.items.count
        )
        acceptAutocomplete(snapshot.items[selectedIndex], snapshot: snapshot)
        return true
    }

    private func acceptAutocomplete(_ item: PickyAutocompleteItem, snapshot: PickyAutocompleteSuggestionsSnapshot) {
        guard autocompleteApplyRequestID == nil,
              let prefix = snapshot.prefix,
              let position = PickyComposerAutocompletePolicy.cursorPosition(
                in: autocompleteInput.text,
                utf16Offset: autocompleteInput.cursorLocation
              )
        else { return }
        autocompleteApplyRequestID = commands.applyAutocomplete(
            sessionID: session.id,
            generation: snapshot.generation,
            lines: position.lines,
            cursorLine: position.line,
            cursorCol: position.column,
            draftRevision: autocompleteInput.revision,
            draftFingerprint: autocompleteInput.fingerprint,
            item: item,
            prefix: prefix
        )
    }

    @discardableResult
    private func dismissAutocomplete() -> Bool {
        guard autocompleteIsVisible else { return false }
        isAutocompleteDismissed = true
        autocompleteSuggestions = nil
        autocompleteQueryRequestID = nil
        return true
    }

    private func requestAutocompleteCapabilities() {
        autocompleteCapabilitiesRequestID = commands.requestAutocompleteCapabilities(sessionID: session.id)
    }

    private func applyAutocompleteInput(_ input: PickyIMETextInput) {
        let nextInput = autocompleteInput.updating(
            text: input.text,
            cursorLocation: input.selection.location,
            isComposing: input.hasMarkedText,
            fingerprint: UUID().uuidString
        )
        guard nextInput != autocompleteInput else { return }

        autocompleteInput = nextInput
        selectedAutocompleteIndex = 0
        isAutocompleteDismissed = false
        autocompleteSuggestions = nil
        autocompleteQueryRequestID = nil
        autocompleteApplyRequestID = nil
        PickyPerf.event("composer_autocomplete_input_changed")
    }

    private func synchronizeAutocompleteInput(text: String, cursorLocation: Int? = nil) {
        applyAutocompleteInput(PickyIMETextInput(
            text: text,
            selection: NSRange(location: cursorLocation ?? text.utf16.count, length: 0),
            hasMarkedText: false
        ))
    }

    private func resetAutocompleteState() {
        autocompleteCapabilities = nil
        autocompleteSuggestions = nil
        autocompleteCapabilitiesRequestID = nil
        autocompleteQueryRequestID = nil
        autocompleteApplyRequestID = nil
        selectedAutocompleteIndex = 0
        isAutocompleteDismissed = false
        autocompleteInput = .empty
    }

    private func applyAutocompleteEvent(_ event: PickyAutocompleteClientEvent) {
        switch event {
        case .reconnected:
            resetAutocompleteState()
            requestAutocompleteCapabilities()
        case .resourcesReloaded(let sessionID):
            guard sessionID == session.id else { return }
            resetAutocompleteState()
            requestAutocompleteCapabilities()
        case .pluginsReloaded:
            commands.ensureSlashCommandsLoaded(sessionID: session.id)
        case .generationStale(let commandID):
            // The Pi session was rebound (`/new`, for one) since the capabilities arrived. The typed text stays,
            // so the new generation re-keys the query task and the current input is asked again at once.
            guard commandID == autocompleteQueryRequestID || commandID == autocompleteApplyRequestID else { return }
            autocompleteQueryRequestID = nil
            autocompleteApplyRequestID = nil
            autocompleteSuggestions = nil
            requestAutocompleteCapabilities()
        case .capabilities(let snapshot):
            guard snapshot.sessionId == session.id,
                  snapshot.requestId == autocompleteCapabilitiesRequestID else { return }
            autocompleteCapabilities = snapshot
            autocompleteCapabilitiesRequestID = nil
            autocompleteSuggestions = nil
            autocompleteQueryRequestID = nil
        case .suggestions(let snapshot):
            guard snapshot.sessionId == session.id,
                  snapshot.requestId == autocompleteQueryRequestID,
                  snapshot.generation == autocompleteCapabilities?.generation,
                  snapshot.draftRevision == autocompleteInput.revision,
                  snapshot.draftFingerprint == autocompleteInput.fingerprint,
                  let position = PickyComposerAutocompletePolicy.cursorPosition(
                    in: autocompleteInput.text,
                    utf16Offset: autocompleteInput.cursorLocation
                  ),
                  position.line == snapshot.cursorLine,
                  position.column == snapshot.cursorCol,
                  !autocompleteInput.isComposing
            else { return }
            autocompleteQueryRequestID = nil
            autocompleteSuggestions = snapshot.items.isEmpty ? nil : snapshot
            selectedAutocompleteIndex = 0
        case .completion(let completion):
            guard completion.sessionId == session.id,
                  completion.requestId == autocompleteApplyRequestID,
                  completion.generation == autocompleteCapabilities?.generation,
                  completion.draftRevision == autocompleteInput.revision,
                  completion.draftFingerprint == autocompleteInput.fingerprint,
                  let cursorOffset = PickyComposerAutocompletePolicy.utf16Offset(
                    lines: completion.lines,
                    line: completion.cursorLine,
                    column: completion.cursorCol
                  ),
                  !autocompleteInput.isComposing
            else { return }
            autocompleteApplyRequestID = nil
            autocompleteSuggestions = nil
            selectedAutocompleteIndex = 0
            let completedText = PickyComposerAutocompletePolicy.text(from: completion.lines)
            draft = completedText
            synchronizeAutocompleteInput(text: completedText, cursorLocation: cursorOffset)
            composerSelectionOverride = NSRange(location: cursorOffset, length: 0)
            isFocused = true
        }
    }

    private func handleReplySubmitKey() {
        if acceptSelectedAutocomplete() { return }
        submitDefault()
    }

    private func handleComposerReturnKey(_ modifiers: NSEvent.ModifierFlags) -> Bool {
        switch PickyComposerPolicy.returnKeyAction(for: EventModifiers(nsEventFlags: modifiers)) {
        case .insertNewline:
            return false
        case .submitDefault:
            handleReplySubmitKey()
            return true
        case .submitOptionReturn:
            submitOptionReturn()
            return true
        }
    }

    private func handleComposerUpArrowKey(_ modifiers: NSEvent.ModifierFlags) -> Bool {
        switch PickyComposerPolicy.upArrowKeyAction(for: EventModifiers(nsEventFlags: modifiers)) {
        case .restoreQueue:
            return restoreQueuedMessages()
        case .navigateAutocomplete:
            return moveAutocompleteSelection(.up)
        case .recallPreviousMessage:
            if moveAutocompleteSelection(.up) { return true }
            return stepThroughSubmittedMessages(.older)
        }
    }

    private func handleComposerDownArrowKey(_ modifiers: NSEvent.ModifierFlags) -> Bool {
        switch PickyComposerPolicy.downArrowKeyAction(for: EventModifiers(nsEventFlags: modifiers)) {
        case .navigateAutocomplete:
            return moveAutocompleteSelection(.down)
        case .recallNextMessage:
            if moveAutocompleteSelection(.down) { return true }
            return stepThroughSubmittedMessages(.newer)
        }
    }

    private func handleComposerTabKey(_ modifiers: NSEvent.ModifierFlags) -> Bool {
        if modifiers.contains(.shift) {
            runtimeControls.cycleThinkingLevel(commands: commands, sessionID: session.id)
            return true
        }
        if acceptSelectedAutocomplete() { return true }
        return requestForcedAutocomplete()
    }

    /// Tab is the only entry point for path completion, matching Pi's editor.
    /// Pi sends forced requests without its natural-trigger debounce, so this
    /// queries directly instead of going through the debounced query task.
    private func requestForcedAutocomplete() -> Bool {
        guard let capabilities = autocompleteCapabilities,
              capabilities.generation > 0,
              autocompleteApplyRequestID == nil,
              !autocompleteInput.isComposing,
              let position = PickyComposerAutocompletePolicy.cursorPosition(
                in: autocompleteInput.text,
                utf16Offset: autocompleteInput.cursorLocation
              )
        else { return false }
        isAutocompleteDismissed = false
        autocompleteQueryRequestID = commands.queryAutocomplete(
            sessionID: session.id,
            generation: capabilities.generation,
            lines: position.lines,
            cursorLine: position.line,
            cursorCol: position.column,
            draftRevision: autocompleteInput.revision,
            draftFingerprint: autocompleteInput.fingerprint,
            force: true
        )
        return true
    }

    private func handleComposerEscapeKey() -> Bool {
        if dismissAutocomplete() { return true }
        if scheduled.editing != nil {
            cancelScheduledEdit()
            return true
        }
        if isScreenContextArmed {
            commands.clearScreenContextTarget(sessionID: session.id)
            return true
        }
        // Never fall through to the panel's cancelOperation, which closes the card.
        stopIfPossible()
        return true
    }

    /// Finished transcripts for this composer's Pickle. Other Pickles' results
    /// are filtered out here so they never touch this draft.
    private var composerDictationTranscripts: AnyPublisher<PickyComposerDictationTranscript, Never> {
        guard let composerDictation else { return Empty().eraseToAnyPublisher() }
        let sessionID = session.id
        return composerDictation.transcripts
            .filter { $0.sessionID == sessionID }
            .eraseToAnyPublisher()
    }

    /// Dictation never sends: the transcript is appended to the draft so the
    /// user can review and edit it first.
    private func appendDictatedTranscript(_ transcript: PickyComposerDictationTranscript) {
        guard appliedDictationTranscriptID != transcript.id else { return }
        appliedDictationTranscriptID = transcript.id
        let updated = PickyComposerDictationDraftPolicy.draft(draft, appending: transcript.text)
        guard updated != draft else { return }
        draft = updated
        composerSelectionOverride = NSRange(location: (updated as NSString).length, length: 0)
        synchronizeAutocompleteInput(text: updated)
        focusComposerIfPossible()
    }

    private var editorHeight: CGFloat {
        PickyComposerEditorHeightPolicy.height(forMeasuredContentHeight: measuredEditorContentHeight, draft: draft)
    }

    private func handleMeasuredEditorContentHeight(_ contentHeight: CGFloat) {
        measuredEditorContentHeight = contentHeight
        let height = PickyComposerEditorHeightPolicy.height(forMeasuredContentHeight: contentHeight, draft: draft)
        onTransientHeightChange(PickyComposerEditorHeightPolicy.transientGrowth(forEditorHeight: height))
    }

    private func reportTransientHeightChange(forDraft draft: String) {
        let resolvedEditorHeight = PickyComposerEditorHeightPolicy.height(forMeasuredContentHeight: measuredEditorContentHeight, draft: draft)
        onTransientHeightChange(PickyComposerEditorHeightPolicy.transientGrowth(forEditorHeight: resolvedEditorHeight))
    }

    private var composerNSFont: NSFont {
        effectiveBashMode != .none
            ? .monospacedSystemFont(ofSize: PickyHUDTypography.Size.bodyCompact, weight: .regular)
            : .systemFont(ofSize: PickyHUDTypography.Size.bodyCompact, weight: .regular)
    }

    private static let editorTextInsetHeight: CGFloat = 2

    /// Right: how the message is sent. This Pickle's settings chip sits next
    /// to send/stop and yields width first (the model name shrinks) so the
    /// primary actions are never clipped.
    private var trailingActions: some View {
        HStack(spacing: DS.Spacing.space1) {
            runtimeControlsBar
                .padding(.trailing, DS.Spacing.space1)
                .layoutPriority(-1)
            HStack(spacing: DS.Spacing.space2) {
                sendButton
                if isStopButtonVisible {
                    stopButton
                }
            }
            .fixedSize(horizontal: true, vertical: false)
        }
    }

    private var sendButton: some View {
        let presentation = submitPresentation
        return PickyComposerSplitSendButton(
            iconName: presentation.iconName,
            accessibilityLabel: presentation.accessibilityLabel,
            helpText: sendHelpText,
            isEnabled: !isSendDisabled,
            tint: sendColor,
            isMenuOpen: scheduled.isSendTimingMenuPresented,
            isMenuEnabled: isSendTimingMenuEnabled,
            onSend: submitActiveKind,
            onToggleMenu: {
                guard isSendTimingMenuEnabled else { return }
                scheduled.openSendTimingMenu(
                    canSendAfterCurrentReply: optionReturnSubmitKind == .followUp,
                    carriesScreenContext: carriesScreenContext,
                    commands: commands
                )
            }
        )
        .pickyInstantPopover(isPresented: $scheduled.isSendTimingMenuPresented, arrowEdge: .top) {
            PickyComposerSendTimingMenuHost(
                scheduled: scheduled,
                commands: commands,
                canSendAfterCurrentReply: optionReturnSubmitKind == .followUp,
                carriesScreenContext: carriesScreenContext,
                onSelect: selectSendTiming
            )
        }
    }

    private var isSendTimingMenuEnabled: Bool {
        PickySendTimingPolicy.isMenuEnabled(
            isSendEnabled: !isSendDisabled,
            isEditingScheduledMessage: scheduled.editing != nil
        )
    }

    /// A timed send stores plain text and cannot carry the armed screen capture,
    /// so that keeps the timed rows disabled. Attachment chips do not: every send
    /// already hands them over as file paths appended to the text.
    private var carriesScreenContext: Bool {
        isScreenContextArmed
    }

    private func selectSendTiming(_ timing: PickySendTiming) {
        if timing == .custom {
            scheduled.openCustomSendTime()
            return
        }
        scheduled.isSendTimingMenuPresented = false
        switch timing {
        case .afterCurrentReply:
            submit(.followUp)
        case .delay, .at:
            if let delayMs = timing.delayMilliseconds() {
                submitScheduled(delayMs: delayMs)
            }
        case .custom:
            break
        }
    }

    private var stopButton: some View {
        Button(action: stopIfPossible) {
            toolbarIcon(systemName: "stop.fill", color: DS.Colors.destructiveText)
        }
        .buttonStyle(PickyComposerToolbarGhostButtonStyle())
        .help(L10n.t("hud.composer.stop.help"))
        .accessibilityLabel(L10n.t("hud.composer.stop.accessibilityLabel"))
    }

    var isStopButtonVisible: Bool {
        switch session.status {
        case .running:
            return true
        case .waiting_for_input:
            // A fresh manual Pickle parks on `waiting_for_input` with no
            // messages yet; there is nothing to stop until the user submits.
            return session.messageContext.hasAnyMessage
        default:
            return false
        }
    }

    var activeSubmitKind: PickyConversationComposerSubmitKind? {
        if isOptionModifierPressed, let optionReturnSubmitKind {
            return optionReturnSubmitKind
        }
        return defaultSubmitKind
    }

    private var submitPresentation: PickyComposerSubmitPresentation {
        PickyComposerSubmitPresentation(kind: activeSubmitKind, bashMode: effectiveBashMode)
    }

    private var isSendDisabled: Bool {
        // A scheduled-row edit is a local save, not a send, so the send lock does not apply.
        activeSubmitKind == nil
            || (isSubmissionInFlight && scheduled.editing == nil)
            || (!hasDraftText && attachments.isEmpty)
    }

    private var hasDraftText: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var composerBackground: some View {
        PickyComposerBackground(
            borderState: PickyComposerPolicy.composerBorderState(
                isDropTargeted: isFileDropTargeted,
                bashMode: effectiveBashMode,
                isRunning: session.status == .running,
                isFocused: ownsKeyboard
            ),
            ownsKeyboard: ownsKeyboard,
            isFileDropTargeted: isFileDropTargeted,
            bashAccentColor: bashAccentColor
        )
    }

    /// `.visible`/`.private` is only reported when there are no attachments;
    /// attachments are appended to the message body as plain paths and would
    /// be passed as bash arguments otherwise, which is never what the user
    /// wants. The two states are kept separate from the raw parser so tests
    /// can verify the prefix detection independently from attachment policy.
    var effectiveBashMode: PickyComposerBashMode {
        guard attachments.isEmpty else { return .none }
        return PickyComposerPolicy.bashMode(in: draft)
    }

    private var bashAccentColor: Color {
        PickyComposerLabelPolicy.bashAccentColor(for: effectiveBashMode)
    }

    /// A screenshot or image copied to the clipboard becomes an attachment chip,
    /// the same as dropping it on the card. A pasted `picky://` link alone becomes
    /// a reference chip in the same row; any other text pastes as usual.
    private var pasteFallback: PickyIMEPasteFallback {
        PickyIMEPasteFallback(
            canPaste: { PickyComposerPastedImage.canAttach(from: $0) },
            paste: { pasteboard in
                guard let path = PickyComposerPastedImage.saveAttachment(from: pasteboard) else { return false }
                appendAttachmentPaths([path])
                return true
            },
            pasteText: { text in
                guard let link = PickyComposerReference.chipLink(forPasted: text, draft: draft) else { return false }
                if !attachments.contains(where: { $0.path == link }) { appendAttachmentPaths([link]) }
                return true
            }
        )
    }

    private func appendAttachmentPaths(_ paths: [String]) {
        let cleaned = paths
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !cleaned.isEmpty else { return }
        attachments.append(contentsOf: cleaned.map { PickyComposerAttachment(path: $0) })
        isFocused = true
    }

    private var attachmentChipsRow: some View {
        PickyComposerAttachmentsRow(attachments: $attachments)
    }

    private func restorePersistedDraftIfNeeded() {
        guard draft.isEmpty else { return }
        let persistedDraft = commands.persistedComposerDraft(for: session.id)
        guard !persistedDraft.isEmpty else { return }
        draft = persistedDraft
        reportTransientHeightChange(forDraft: persistedDraft)
        synchronizeAutocompleteInput(text: persistedDraft)
    }

    private func restorePersistedAttachmentsIfNeeded() {
        guard attachments.isEmpty else { return }
        let persistedPaths = commands.persistedComposerAttachmentPaths(for: session.id)
        guard !persistedPaths.isEmpty else { return }
        attachments = persistedPaths.map { PickyComposerAttachment(path: $0) }
    }

    private func persistAttachments() {
        commands.updateComposerAttachmentPaths(attachments.map(\.path), sessionID: session.id)
    }

    private func applyComposerDraftRequestIfNeeded(_ request: PickyComposerDraftRequest?) {
        guard let request, appliedComposerDraftRequestID != request.id else { return }
        // Replacing the text mid-composition would drop the marked Hangul and let the
        // committed text overwrite the request. It stays pending until composition ends.
        guard !autocompleteInput.isComposing else { return }
        if let text = request.text {
            draft = text
            synchronizeAutocompleteInput(text: text)
            commands.updateComposerDraft(text, sessionID: session.id)
        }
        if let paths = request.attachmentPaths {
            let existing = Dictionary(attachments.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
            attachments = paths.map { existing[$0] ?? PickyComposerAttachment(path: $0) }
        }
        if let notice = request.notice {
            sendError = notice
            sendRecovery = request.recovery
        }
        selectedAutocompleteIndex = 0
        autocompleteSuggestions = nil
        autocompleteQueryRequestID = nil
        autocompleteApplyRequestID = nil
        isAutocompleteDismissed = true
        appliedComposerDraftRequestID = request.id
        focusComposerIfPossible()
        commands.consumeComposerDraftRequest(sessionID: session.id, requestID: request.id)
    }

    private func focusComposerIfPossible() {
        isFocused = true
    }

    private func focusOnOpenIfRequested() {
        guard focusOnOpen else { return }
        focusComposerIfPossible()
        onFocusOnOpenHandled()
    }

    var placeholderText: String { placeholder }
    var defaultSubmitKind: PickyConversationComposerSubmitKind? { .defaultKind(for: session.submitStatus) }
    var optionReturnSubmitKind: PickyConversationComposerSubmitKind? { .optionReturnKind(for: session.submitStatus) }

    private var placeholder: String {
        PickyComposerLabelPolicy.placeholder(
            isCompacting: session.isCompacting,
            isFileDropTargeted: isFileDropTargeted,
            status: session.submitStatus
        )
    }

    var sendHelpText: String {
        PickyComposerLabelPolicy.sendHelpText(
            isCompacting: session.isCompacting,
            hasDefaultSubmitKind: defaultSubmitKind != nil,
            hasDraftText: hasDraftText,
            bashMode: effectiveBashMode,
            activeSubmitKind: activeSubmitKind
        )
    }

    private var sendColor: Color {
        if effectiveBashMode != .none { return bashAccentColor }
        // Send is an action, so it uses Action Blue for both follow-up and steer.
        // The submit kind is a function of session status (already conveyed by the
        // header status dot / running border) and the tooltip, so the button color
        // does not need to re-encode it with a status color.
        return DS.Colors.accentText
    }

    private func submitActiveKind() {
        route(activeSubmitKind)
    }

    private func submitDefault() {
        route(defaultSubmitKind)
    }

    private func submitOptionReturn() {
        route(optionReturnSubmitKind)
    }

    private func route(_ submitKind: PickyConversationComposerSubmitKind?) {
        switch PickyComposerSubmitRoute.route(
            editingScheduledRowID: scheduled.editing?.id,
            editingScheduledRowKind: scheduled.editing?.kind,
            submitKind: submitKind
        ) {
        case .send(let kind):
            submit(kind)
        case .saveScheduledEdit:
            scheduled.submitEdit(in: scheduledEditComposer)
        }
    }

    /// Attachment chips ride along as file paths appended to the text, the same
    /// way an immediate send delivers them; delayed-action stores that text as is.
    private func submitScheduled(delayMs: Int) {
        let text = PickyComposerPolicy.submissionText(draft: draft, attachmentPaths: attachments.map(\.path))
        guard !text.isEmpty, let submission = takeDraftOptimistically() else { return }
        sendError = nil
        sendRecovery = nil
        onMessageSent()
        Task {
            defer { commands.endComposerSubmission(sessionID: submission.sessionID) }
            do {
                // The delayed-action extension keeps text only, so a reply goes in as a quotation above the words.
                let scheduledText = submission.replyTo?.quoting(text) ?? text
                try await commands.queueCommands.scheduleMessage(sessionID: submission.sessionID, text: scheduledText, delayMs: delayMs)
            } catch {
                restore(submission, notice: nil)
                scheduled.reportCommandFailure(error)
            }
        }
    }

    /// What one send took out of the composer, kept until the daemon's verdict.
    private struct OptimisticSubmission {
        let sessionID: String
        let draft: String
        let attachmentPaths: [String]
        let replyTo: PickyReplyReference?
    }

    /// The draft leaves the composer the moment the user sends, before the daemon
    /// answers. A slow answer used to leave the text in place with Send still live,
    /// so each extra Return resent it and the duplicates arrived together later.
    /// The session-owned lock keeps Send off until the verdict, even if this
    /// composer is rebuilt meanwhile. Returns nil while a send is still waiting.
    private func takeDraftOptimistically() -> OptimisticSubmission? {
        let sessionID = session.id
        guard commands.beginComposerSubmission(sessionID: sessionID) else { return nil }
        isSubmissionInFlight = true
        let submission = OptimisticSubmission(
            sessionID: sessionID,
            draft: draft,
            attachmentPaths: attachments.map(\.path),
            replyTo: replyTo
        )
        if replyTo != nil { commands.setComposerReply(nil, sessionID: sessionID) }
        draft = ""
        synchronizeAutocompleteInput(text: "")
        attachments = []
        commands.clearComposerDraft(sessionID: sessionID)
        return submission
    }

    /// A confirmed failure puts the message back through the session's draft
    /// request, so the composer showing that Pickle now, or the next one mounted,
    /// gets it ahead of anything typed since. This Task may outlive the view, so
    /// it touches only session-owned state.
    private func restore(_ submission: OptimisticSubmission, notice: String?, recovery: PickyComposerRecovery? = nil) {
        if let reply = submission.replyTo, commands.composerReply(for: submission.sessionID) == nil {
            commands.setComposerReply(reply, sessionID: submission.sessionID)
        }
        commands.restoreFailedComposerSubmission(
            draft: submission.draft,
            attachmentPaths: submission.attachmentPaths,
            notice: notice,
            recovery: recovery,
            sessionID: submission.sessionID
        )
    }

    private func submit(_ kind: PickyConversationComposerSubmitKind?) {
        let submittedSessionID = session.id
        let attachmentPaths = attachments.map(\.path)
        let text = PickyComposerPolicy.submissionText(draft: draft, attachmentPaths: attachmentPaths)
        if attachmentPaths.isEmpty && draft.trimmingCharacters(in: .whitespacesAndNewlines) == "/tree" {
            onRequestRewind()
            draft = ""
            synchronizeAutocompleteInput(text: "")
            commands.clearComposerDraft(sessionID: submittedSessionID)
            return
        }
        guard !text.isEmpty, let kind, let submission = takeDraftOptimistically() else { return }
        sendError = nil
        sendRecovery = nil
        onMessageSent()
        let sender = commands.composerSender
        // Slash commands and `!bash` get their own receipt in the thread from agentd.
        let optimisticID = PickyComposerAcknowledgementPolicy.acknowledgesOnlyAfterRunning(text)
            ? nil
            : commands.showOptimisticComposerMessage(
                text: text,
                sessionID: submission.sessionID,
                placement: .forSend(kind: kind, status: session.submitStatus, hasAnyMessage: session.messageContext.hasAnyMessage)
            )
        Task {
            defer { commands.endComposerSubmission(sessionID: submission.sessionID) }
            do {
                try await sender.send(kind: kind, text: text, sessionID: submission.sessionID, replyTo: submission.replyTo)
                if let optimisticID { commands.acceptOptimisticComposerMessage(id: optimisticID, sessionID: submission.sessionID) }
            } catch {
                if let optimisticID { commands.dropOptimisticComposerMessage(id: optimisticID, sessionID: submission.sessionID) }
                restore(submission, notice: PickyComposerSendFailurePolicy.message(for: error),
                        recovery: PickyComposerSendFailurePolicy.recovery(for: error))
            }
        }
    }

    @discardableResult
    private func stepThroughSubmittedMessages(_ direction: PickyComposerHistoryDirection) -> Bool {
        guard let step = PickyComposerHistoryNavigationPolicy.step(
            direction,
            in: session.messageContext,
            draft: draft,
            caretLocation: autocompleteInput.text == draft ? autocompleteInput.cursorLocation : nil,
            position: historyPosition
        ) else { return false }
        historyPosition = step.position
        draft = step.draft
        synchronizeAutocompleteInput(text: step.draft)
        isFocused = true
        return true
    }

    /// ⌥↑ pulls every queued input back into the draft. It is the only bulk
    /// queue escape hatch left; per-item control lives in the scheduled panel.
    @discardableResult
    private func restoreQueuedMessages() -> Bool {
        guard !isRestoringQueue,
              PickyQueuedInputRestoreAvailability.resolve(
                visibleQueue: session.visibleQueue,
                kind: .all
              ) == .available else { return false }
        isRestoringQueue = true
        scheduled.clearCommandFailure()
        Task {
            defer { isRestoringQueue = false }
            do {
                try await commands.clearQueueRestoringQueuedInputs(sessionID: session.id, kind: .all)
            } catch {
                scheduled.reportCommandFailure(error)
            }
        }
        return true
    }

    private func installKeyDownMonitorIfNeeded() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        guard keyDownMonitor == nil else { return }
        keyDownMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.keyCode == Self.escapeKeyCode,
               let composerDictation,
               composerDictation.phase.isActive,
               composerDictation.phase.sessionID == session.id {
                composerDictation.cancel(sessionID: session.id)
                return nil
            }
            // Control-P and Shift-Tab are handled by the editor itself. This
            // monitor sees every window's keys, and each open card's editor
            // can be its own window's first responder, so handling them here
            // let another card take the shortcut.
            return event
        }
    }

    private func removeKeyDownMonitor() {
        guard let keyDownMonitor else { return }
        NSEvent.removeMonitor(keyDownMonitor)
        self.keyDownMonitor = nil
    }

    private static let escapeKeyCode: UInt16 = 53
    private static let autocompleteDebounceNanoseconds: UInt64 = 80_000_000

    private func stopIfPossible() {
        guard PickyComposerStopPolicy.canStop(session.status), !isStopping else { return }
        let choice = commands.stopChoice(sessionID: session.id)
        guard choice == .immediate else {
            stopChoiceRequest = PickyStopChoiceRequest(sessionID: session.id, choice: choice)
            return
        }
        stop(scope: .all)
    }

    private func stop(scope: PickyAbortScope) {
        guard !isStopping else { return }
        isStopping = true
        stopError = nil
        Task { @MainActor in
            defer { isStopping = false }
            do { try await commands.abortRestoringQueuedInputs(sessionID: session.id, scope: scope) } catch { stopError = PickyComposerStopPolicy.message(for: error, at: session.status) }
        }
    }
}
