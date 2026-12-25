//
//  CompanionPanelSettingsView.swift
//  Picky
//
//  Hub settings cards that own private drafts and autosave status. Hub
//  mounts one route per place it shows, so each route owns only its drafts.
//

import AppKit
import Combine
import SwiftUI

struct CompanionPanelSettingsView: View {
    @ObservedObject var viewModel: PickySettingsViewModel
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyMainAgentName) private var mainAgentName
    let companionManager: CompanionManager
    @ObservedObject var mainConversation: PickyMainAgentConversationStore
    /// Hub owns page and group headings, so embedded routes keep only their
    /// controls and save/error affordances instead of nesting panel navigation.
    let presentation: CompanionPanelSettingsPresentation
    /// The Host's meetings, for the card that picks the meeting transcriber. Absent where the page has no Host connection.
    let meetings: PickyMeetingStore?
    /// Plan limits shown beside each connected account. Absent under unit tests and renders.
    let usageLimits: PickyUsageLimitsStore?
    @State private var mainAgentCwdDraft: String = ""
    @State private var piBinaryPathDraft: String = ""
    @State private var piCodingAgentDirDraft: String = ""
    @State private var pickleCwdDraft: String = ""
    @State private var azureSTTEndpointDraft: String = ""
    @State private var azureSTTAPIKeyDraft: String = ""
    @State private var azureTTSEndpointDraft: String = ""
    @State private var azureTTSAPIKeyDraft: String = ""
    @State private var azureTTSVoiceDraft: String = ""
    @State private var azureLanguageDraft: String = ""
    @State private var openAITTSAPIKeyDraft: String = ""
    @State private var openAITTSVoiceDraft: String = ""
    @State private var openAITTSModelDraft: String = ""
    @State private var openAITTSBaseURLDraft: String = ""
    @State private var openAISTTAPIKeyDraft: String = ""
    @State private var openAISTTModelDraft: String = ""
    @State private var openAISTTLanguageDraft: String = ""
    @State private var openAISTTBaseURLDraft: String = ""
    // ElevenLabs provider drafts.
    @State private var elevenLabsTTSAPIKeyDraft: String = ""
    @State private var elevenLabsTTSVoiceIDDraft: String = ""
    @State private var elevenLabsTTSModelDraft: String = ""
    @State private var elevenLabsTTSOutputFormatDraft: String = ""
    @State private var elevenLabsTTSBaseURLDraft: String = ""
    @State private var elevenLabsSTTAPIKeyDraft: String = ""
    @State private var elevenLabsSTTModelDraft: String = ""
    @State private var elevenLabsSTTLanguageDraft: String = ""
    @State private var groqSTTAPIKeyDraft: String = ""
    @State private var sttVocabularyDraft: String = ""
    @StateObject private var oauthLoginController: PickyPiOAuthLoginController
    @StateObject private var edgeTTSVoiceCatalog = EdgeTTSVoiceCatalog()
    @State private var saveStatuses = CompanionPanelSettingsSaveStatuses()
    @State private var saveStatusResets: [CompanionPanelSettingsSection: AnyCancellable] = [:]
    /// Monotonically identifies user edits made after a voice save was
    /// admitted. Its completion must not overwrite those newer private drafts.
    @State private var voiceDraftRevision = 0
    @Binding var route: CompanionPanelSettingsRoute

    init(
        viewModel: PickySettingsViewModel,
        companionManager: CompanionManager,
        mainConversation: PickyMainAgentConversationStore,
        route: Binding<CompanionPanelSettingsRoute>,
        presentation: CompanionPanelSettingsPresentation = .embedded,
        meetings: PickyMeetingStore? = nil,
        usageLimits: PickyUsageLimitsStore? = nil
    ) {
        self.viewModel = viewModel
        self.companionManager = companionManager
        self.mainConversation = mainConversation
        self.presentation = presentation
        self.meetings = meetings
        self.usageLimits = usageLimits
        _route = route
        _oauthLoginController = StateObject(
            wrappedValue: PickyPiOAuthLoginController(
                runner: companionManager.makePiOAuthLoginRunner(),
                onAccountsChanged: { [weak companionManager, weak usageLimits] in
                    companionManager?.refreshMainAgentModelOptions()
                    // The limits shown beside each account follow the account list and the one in use.
                    usageLimits?.refresh()
                }
            )
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            content

            if route != .index, let error = viewModel.validationError {
                Text(error)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }

            // Text and credential drafts keep a local Save action.
            if let section = route.section, saveStatuses[section] != .idle {
                HStack {
                    Spacer(minLength: 0)
                    statusIndicator(for: section)
                }
            }
        }
        .onAppear { initializeOwnedState(for: route) }
        .onChange(of: route) { _, newRoute in initializeOwnedState(for: newRoute) }
        .onChange(of: viewModel.settings.notifications) { _, _ in
            guard owns(.notifications) else { return }
            saveImmediately(for: .overlayAndNotifications)
        }
        .onChange(of: viewModel.settings.cursor) { _, _ in
            guard owns(.cursor) else { return }
            saveImmediately(for: .overlayAndNotifications)
        }
        .onChange(of: viewModel.settings.overlayBubbles) { _, _ in
            guard owns(.overlayBubbles) else { return }
            saveImmediately(for: .overlayAndNotifications)
        }
        .onChange(of: viewModel.settings.showOverlayInScreenRecordings) { _, _ in
            guard owns(.overlayInScreenRecordings) else { return }
            saveImmediately(for: .overlayAndNotifications)
        }
        .onChange(of: viewModel.settings.ttsEnabled) { _, _ in
            guard owns(.ttsEnabled) else { return }
            // Only the voice owner may fold its private drafts into settings.
            commitVoiceField()
        }
        .onChange(of: viewModel.settings.ttsSkipWhileMuted) { _, _ in
            guard owns(.ttsEnabled) else { return }
            commitVoiceField()
        }
        .onChange(of: viewModel.settings.disabledBuiltinTools) { _, _ in
            guard owns(.disabledBuiltinTools) else { return }
            saveImmediately(for: .builtinTools)
        }
    }

    // design-token-exception: 320pt popup measure accommodates model/provider names without spanning a Hub card
    private var embeddedMenuMaximumWidth: CGFloat { PickyHubTheme.Control.maximumFieldWidth }
    private var supportingTextColor: Color { PickyHubTheme.Colors.textSecondary }

    private func owns(_ observedSetting: CompanionPanelSettingsObservedSetting) -> Bool {
        CompanionPanelSettingsOwnership.owns(
            observedSetting,
            on: route,
            presentation: presentation
        )
    }

    private func initializeOwnedState(for route: CompanionPanelSettingsRoute) {
        for owner in CompanionPanelSettingsOwnership.draftOwners(for: route) {
            switch owner {
            case .mainAgent:
                mainAgentCwdDraft = viewModel.settings.mainAgentCwd
            case .piRuntime:
                piBinaryPathDraft = viewModel.settings.piBinaryPath
                piCodingAgentDirDraft = viewModel.settings.piCodingAgentDir
            case .oauth:
                oauthLoginController.refreshAll()
            case .pickle:
                pickleCwdDraft = viewModel.settings.defaultCwd
            case .voice:
                syncVoiceDrafts()
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch route {
        case .index, .general: EmptyView()
        case .oauth: oauthCard
        case .mainAgent: mainAgentContent(.agent)
        case .screenCapture: mainAgentContent(.screenCapture)
        case .dispatch: mainAgentContent(.dispatch)
        case .piRuntime: mainAgentContent(.runtime)
        case .pickle: pickleFolderRow
        case .overlayAndNotifications: overlayCards
        case .voice: voiceCards
        case .shortcuts:
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                shortcutsCard
                PickyShortcutPauseSettingsCard(pause: .shared)
            }
        case .builtinTools: builtinToolRows
        }
    }

    // MARK: - Pickle

    /// Hub places this row in one card with the pinned and recent folders.
    private var pickleFolderRow: some View {
        PickyHubSettingsRow(
            title: "settings.field.defaultCwd",
            detail: "settings.field.defaultCwd.detail",
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            cwdField(
                placeholder: "~/",
                text: $pickleCwdDraft,
                onChange: { newValue in
                    updateDraftStatus(for: .pickle, isDirty: newValue != viewModel.settings.defaultCwd)
                },
                onSubmit: commitPickleCwdField,
                onChoose: choosePickleDirectory
            )
        }
    }

    // MARK: - Cursor, bubbles, alerts

    private var overlayCards: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubSettingsCard("settings.overlayAndNotifications.subgroup.cursor") {
                toggleRow(
                    "settings.cursorBubbles.toggle.showCursor",
                    detail: "settings.cursor.showDetail",
                    isOn: $viewModel.settings.cursor.showPiCursor
                )
                toggleRow(
                    "settings.cursorBubbles.toggle.smoothFollow",
                    isOn: $viewModel.settings.cursor.enableFollowSpringAnimation,
                    isEnabled: viewModel.settings.cursor.showPiCursor
                )
                toggleRow(
                    "settings.cursorBubbles.toggle.idleAnimations",
                    isOn: $viewModel.settings.cursor.enableIdleAnimations,
                    isEnabled: viewModel.settings.cursor.showPiCursor,
                    showsDivider: false
                )
            }

            PickyHubSettingsCard("settings.overlayAndNotifications.subgroup.bubbles") {
                toggleRow(
                    "settings.cursorBubbles.toggle.userSTT",
                    isOn: $viewModel.settings.overlayBubbles.showUserSpeechRecognitionBubble
                )
                toggleRow(
                    "settings.cursorBubbles.toggle.pickyReply",
                    isOn: $viewModel.settings.overlayBubbles.showPickyResponseBubble
                )
                responseBubbleTextSizeRow
            }

            PickyHubSettingsCard("settings.overlayAndNotifications.subgroup.recording") {
                toggleRow(
                    "settings.overlay.toggle.showInScreenRecordings",
                    detail: "settings.overlay.toggle.showInScreenRecordings.detail",
                    isOn: $viewModel.settings.showOverlayInScreenRecordings,
                    showsDivider: false
                )
            }

            if presentation.includesOverlayNotificationControls {
                PickyHubSettingsCard("settings.overlayAndNotifications.subgroup.alerts") {
                    toggleRow(
                        "settings.notification.toggle.newPicklesMain",
                        isOn: $viewModel.settings.notifications.notifyMainOnCompletionForNewPickles
                    )
                    toggleRow(
                        "settings.notification.toggle.newPicklesMacOS",
                        detail: "settings.notification.toggle.newPickles.note",
                        isOn: $viewModel.settings.notifications.notifyMacOSOnCompletionForNewPickles
                    )
                    toggleRow("settings.notification.toggle.onFailure", isOn: $viewModel.settings.notifications.notifyOnFailed)
                    toggleRow(
                        "settings.notification.toggle.onInputRequest",
                        isOn: $viewModel.settings.notifications.notifyOnWaitingForInput,
                        showsDivider: false
                    )
                }
            }
        }
    }

    // MARK: - Main agent

    private func mainAgentContent(_ part: PickyMainAgentSettingsPart) -> some View {
        PickyMainAgentSettingsContent(
            part: part,
            mainAgentIdentity: companionManager.mainAgentIdentity,
            modelOptions: mainConversation.modelOptions,
            isLoadingModelOptions: mainConversation.isLoadingModelOptions,
            automaticTaskModels: mainConversation.automaticTaskModels,
            mainAgentCwdDraft: $mainAgentCwdDraft,
            piBinaryPathDraft: $piBinaryPathDraft,
            piCodingAgentDirDraft: $piCodingAgentDirDraft,
            settings: $viewModel.settings,
            onMainAgentCwdChanged: { newValue in
                updateDraftStatus(for: .mainAgent, isDirty: newValue != viewModel.settings.mainAgentCwd)
            },
            onPiBinaryPathChanged: { newValue in
                updateDraftStatus(for: .piRuntime, isDirty: isRuntimeDraftDirty(piBinaryPath: newValue))
            },
            onPiCodingAgentDirChanged: { newValue in
                updateDraftStatus(for: .piRuntime, isDirty: isRuntimeDraftDirty(piCodingAgentDir: newValue))
            },
            commitMainAgentCwdField: commitMainAgentCwdField,
            commitRuntimeFields: commitRuntimeFields,
            chooseMainAgentDirectory: chooseMainAgentDirectory,
            choosePiBinaryFile: choosePiBinaryFile,
            choosePiCodingAgentDirectory: choosePiCodingAgentDirectory,
            save: { saveImmediately(for: route.section ?? .mainAgent) },
            refreshModelOptions: { companionManager.refreshMainAgentModelOptions() },
            directoryField: { placeholder, text, onChange, onSubmit, onChoose in
                AnyView(cwdField(
                    placeholder: placeholder,
                    text: text,
                    onChange: onChange,
                    onSubmit: onSubmit,
                    onChoose: onChoose
                ))
            }
        ) {
            openAgentsFileButton
        }
    }

    // MARK: - Shortcuts

    private var shortcutsCard: some View {
        PickyHubSettingsCard("settings.section.shortcuts.title") {
            ShortcutSettingsRow(
                title: L10n.t("settings.shortcuts.pushToTalk.title"),
                subtitle: L10n.t("settings.shortcuts.pushToTalk.subtitle"),
                allowance: .pushToTalk,
                currentSpec: viewModel.settings.pushToTalkShortcut
            ) { newSpec in
                saveShortcut(newSpec, role: .pushToTalk)
            }

            ShortcutSettingsRow(
                title: L10n.t("settings.shortcuts.quickInput.title"),
                subtitle: L10n.t("settings.shortcuts.quickInput.subtitle"),
                allowance: .quickInput,
                currentSpec: viewModel.settings.quickInputShortcut
            ) { newSpec in
                saveShortcut(newSpec, role: .quickInput)
            }

            ShortcutSettingsRow(
                title: L10n.t("settings.shortcuts.focusPickle.title"),
                subtitle: L10n.t("settings.shortcuts.focusPickle.subtitle"),
                allowance: .focusPickle,
                currentSpec: viewModel.settings.focusPickleShortcut
            ) { newSpec in
                saveShortcut(newSpec, role: .focusPickle)
            }

            PickyHubSettingsRow(title: "settings.shortcuts.reset.title", showsDivider: false) {
                PickyHubButton(
                    title: "settings.shortcuts.reset.action",
                    role: .secondary,
                    systemImage: "arrow.counterclockwise",
                    action: resetShortcutsToDefaults
                )
            }
        }
    }

    // MARK: - Accounts

    private var oauthCard: some View {
        PickyHubSettingsCard("settings.oauth.title", summary: "settings.oauth.body") {
            ForEach(PickyPiOAuthLoginProvider.allCases) { provider in
                oauthProviderRow(provider)
            }

            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
                Text(l10n: "settings.oauth.fallback")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(supportingTextColor)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                Spacer(minLength: PickyHubTheme.Spacing.related)
                PickyHubButton(
                    title: "settings.oauth.refresh",
                    role: .secondary,
                    systemImage: "arrow.clockwise",
                    action: { oauthLoginController.refreshAll() }
                )
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        }
    }

    @ViewBuilder
    private func oauthProviderRow(_ provider: PickyPiOAuthLoginProvider) -> some View {
        if let usageLimits {
            PickyUsageLimitsReader(store: usageLimits) { snapshot, mode in
                oauthProviderRow(provider, usage: snapshot, usageMode: mode)
            }
        } else {
            oauthProviderRow(provider, usage: nil, usageMode: .remaining)
        }
    }

    private func oauthProviderRow(
        _ provider: PickyPiOAuthLoginProvider,
        usage: PickyUsageLimitsSnapshot?,
        usageMode: PickyUsageLimitDisplayMode
    ) -> some View {
        let confirmation = PickyOAuthSignOutConfirmation(
            target: oauthLoginController.pendingSignOut,
            accounts: oauthLoginController.accounts(for: provider)
        )
        return PickySettingsOAuthProviderRow(controller: oauthLoginController, provider: provider, usage: usage, usageMode: usageMode)
            .alert(
                confirmation.title,
                isPresented: Binding(
                    get: { oauthLoginController.pendingSignOutProvider == provider },
                    set: { isPresented in
                        if !isPresented { oauthLoginController.cancelSignOutConfirmation() }
                    }
                )
            ) {
                Button(L10n.t("settings.oauth.cancel"), role: .cancel) {
                    oauthLoginController.cancelSignOutConfirmation()
                }
                Button(L10n.t("settings.oauth.disconnect"), role: .destructive) {
                    oauthLoginController.confirmSignOut(provider: provider)
                }
            } message: {
                Text(verbatim: confirmation.message)
            }
    }

    // MARK: - Built-in tools

    /// Hub shows these rows inside the Pi runtime card's tools disclosure.
    private var builtinToolRows: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSettingsCardNote(text: PickyL10nKey("settings.section.builtinTools.note", argument: mainAgentName))
            let tools = PickyBuiltinTool.allCases
            ForEach(Array(tools.enumerated()), id: \.element) { index, tool in
                builtinToolRow(tool: tool, showsDivider: index != tools.count - 1)
            }
        }
    }

    private func builtinToolRow(tool: PickyBuiltinTool, showsDivider: Bool) -> some View {
        let binding = Binding<Bool>(
            get: { !viewModel.settings.disabledBuiltinTools.contains(tool) },
            set: { enabled in
                if enabled {
                    viewModel.settings.disabledBuiltinTools.remove(tool)
                } else {
                    viewModel.settings.disabledBuiltinTools.insert(tool)
                }
            }
        )
        let title = Text(L10n.t(tool.displayNameKey))
            + Text(verbatim: "  \(tool.rawValue)")
                .font(.system(size: PickyHubTheme.Typography.caption * fontScale, weight: .regular, design: .monospaced)) // design-token-exception: Text concatenation needs Text.font; scale applied by hand.
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
        return PickyHubSettingsRow(
            titleText: title,
            detailText: Text(L10n.t(tool.descriptionKey)),
            showsDivider: showsDivider
        ) {
            Toggle(L10n.t(tool.displayNameKey), isOn: binding)
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
        }
    }

    // MARK: - Voice

    private var voiceCards: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubSettingsCard("settings.voice.card.stt") {
                let noteKey = PickySTTProviderNote.key(for: viewModel.settings.sttProvider)
                providerRow(
                    title: "settings.voice.provider.stt",
                    detail: noteKey.map { PickyL10nKey($0) },
                    capability: .transcription,
                    selection: $viewModel.settings.sttProvider,
                    showsDivider: true
                )
                PickyHubSettingsRowContent(showsDivider: false) {
                    sttProviderFields
                }
            }

            if let meetings {
                PickyHubMeetingTranscriberSettingsCard(store: meetings)
                    .id(PickyHubSettingsLeaf.meetingTranscriber.scrollTargetID)
                PickyHubMeetingAutomationSettingsCard(store: meetings)
                    .id(PickyHubSettingsLeaf.meetingHelpers.scrollTargetID)
            }

            PickyHubSettingsCard("settings.voice.card.tts") {
                toggleRow(
                    "settings.voice.tts.toggle",
                    detail: "settings.tts.disabledNote",
                    isOn: $viewModel.settings.ttsEnabled
                )
                providerRow(
                    title: "settings.voice.provider.tts",
                    detail: viewModel.settings.ttsEnabled && viewModel.settings.ttsProvider == .local
                        ? "settings.voice.tts.localDetail" : nil,
                    capability: .speechPlayback,
                    selection: $viewModel.settings.ttsProvider,
                    isEnabled: viewModel.settings.ttsEnabled,
                    showsDivider: showsTTSProviderFields,
                    accessory: viewModel.settings.ttsEnabled && viewModel.settings.ttsProvider == .local
                        ? AnyView(openMacOSSpeechSettingsButton) : nil
                )
                if showsTTSProviderFields {
                    PickyHubSettingsRowContent(showsDivider: showsSkipWhileMutedToggle) {
                        ttsProviderFields
                    }
                }
                if showsSkipWhileMutedToggle {
                    toggleRow(
                        "settings.voice.tts.skipWhileMuted",
                        detail: "settings.voice.tts.skipWhileMuted.detail",
                        isOn: $viewModel.settings.ttsSkipWhileMuted,
                        showsDivider: false
                    )
                }
            }
        }
    }

    /// Only the paid providers check for mute; Edge and macOS Speech are free.
    private var showsSkipWhileMutedToggle: Bool {
        viewModel.settings.ttsEnabled && [.azure, .openai, .elevenLabs].contains(viewModel.settings.ttsProvider)
    }

    private var showsTTSProviderFields: Bool {
        viewModel.settings.ttsEnabled && [.edge, .azure, .openai, .elevenLabs].contains(viewModel.settings.ttsProvider)
    }

    @ViewBuilder
    private var sttProviderFields: some View {
        if viewModel.settings.sttProvider == .local {
            PickyAppleSpeechSettingsFields {
                viewModel.settings.sttProvider = .groq
            }
        }

        if viewModel.settings.sttProvider == .groq {
            PickyGroqSTTSettingsFields(
                apiKey: $groqSTTAPIKeyDraft,
                modelName: Binding(
                    get: { GroqTranscriptionDefaults.modelName(from: viewModel.settings) },
                    set: { viewModel.settings.groqSTTModel = $0 }
                ),
                language: $viewModel.settings.groqSTTLanguage,
                style: voiceFieldStyle,
                onDraftChange: voiceDraftDidChange,
                onCommit: commitVoiceField
            )
        }

        if viewModel.settings.sttProvider == .azure {
            azureTextField(
                label: "settings.voice.azure.stt.url",
                placeholder: "{endpoint}/openai/deployments/{deploymentName}/audio/transcriptions?api-version={apiVersion}",
                text: $azureSTTEndpointDraft
            )
            azureSecureField(
                label: "settings.voice.azure.stt.apiKey",
                placeholder: L10n.t("settings.voice.azure.stt.apiKey.placeholder"),
                text: $azureSTTAPIKeyDraft
            )
            azureTextField(
                label: "settings.voice.azure.stt.language",
                placeholder: L10n.t("settings.voice.placeholder.languageAuto"),
                text: $azureLanguageDraft
            )
        }

        if viewModel.settings.sttProvider == .openai {
            PickySTTKeySection(
                provider: .openai,
                label: "settings.voice.openai.stt.apiKey",
                placeholder: "sk-…",
                apiKey: $openAISTTAPIKeyDraft,
                style: voiceFieldStyle,
                checkRequest: {
                    let model = openAISTTModelDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                    return (OpenAIAudioConfiguration(
                        apiKey: openAISTTAPIKeyDraft,
                        baseURL: OpenAIAudioConfiguration.parseBaseURLOverride(openAISTTBaseURLDraft) ?? OpenAIAudioConfiguration.defaultBaseURL
                    ), model.isEmpty ? OpenAITranscriptionProvider.defaultModelName : model)
                },
                onDraftChange: voiceDraftDidChange,
                onCommit: commitVoiceField
            )
            voiceTextField(
                label: "settings.voice.openai.stt.model",
                placeholder: L10n.t("settings.voice.openai.stt.model.placeholder"),
                text: $openAISTTModelDraft
            )
            voiceTextField(
                label: "settings.voice.openai.stt.language",
                placeholder: L10n.t("settings.voice.placeholder.languageAuto"),
                text: $openAISTTLanguageDraft
            )
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                voiceTextField(
                    label: "settings.voice.openai.stt.baseUrl",
                    placeholder: L10n.t("settings.voice.openai.stt.baseUrl.placeholder"),
                    text: $openAISTTBaseURLDraft
                )

                Text(l10n: "settings.voice.openaiBaseUrlNote")
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(supportingTextColor)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
        }

        if viewModel.settings.sttProvider == .elevenLabs {
            voiceSecureField(
                label: "settings.voice.elevenlabs.stt.apiKey",
                placeholder: L10n.t("settings.voice.elevenlabs.stt.apiKey.placeholder"),
                text: $elevenLabsSTTAPIKeyDraft
            )
            voiceTextField(
                label: "settings.voice.elevenlabs.stt.model",
                placeholder: L10n.t("settings.voice.elevenlabs.stt.model.placeholder"),
                text: $elevenLabsSTTModelDraft
            )
            voiceTextField(
                label: "settings.voice.elevenlabs.stt.language",
                placeholder: L10n.t("settings.voice.placeholder.languageAutoElevenLabs"),
                text: $elevenLabsSTTLanguageDraft
            )
        }

        if [.groq, .openai, .azure].contains(viewModel.settings.sttProvider) {
            PickySTTVocabularySection(
                terms: $sttVocabularyDraft,
                includesContextTerms: $viewModel.settings.sttIncludesContextTerms,
                style: voiceFieldStyle,
                onDraftChange: voiceDraftDidChange,
                onCommit: commitVoiceField
            )
        }
    }

    @ViewBuilder
    private var ttsProviderFields: some View {
        if viewModel.settings.ttsEnabled, viewModel.settings.ttsProvider == .edge {
            PickyEdgeTTSSettingsView(
                catalog: edgeTTSVoiceCatalog,
                voice: $viewModel.settings.edgeTTSVoice,
                style: voiceFieldStyle,
                onCommit: commitVoiceField
            )
            .task { edgeTTSVoiceCatalog.refresh() }
        }

        if viewModel.settings.ttsEnabled, viewModel.settings.ttsProvider == .azure {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                azureTextField(
                    label: "settings.voice.azure.tts.url",
                    placeholder: "{endpoint}/openai/deployments/{deploymentName}/audio/speech?api-version={apiVersion}",
                    text: $azureTTSEndpointDraft
                )

                Text(l10n: "settings.azure.ttsUrlNote")
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(supportingTextColor)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
            azureSecureField(
                label: "settings.voice.azure.tts.apiKey",
                placeholder: L10n.t("settings.voice.azure.tts.apiKey.placeholder"),
                text: $azureTTSAPIKeyDraft
            )
            azureTextField(
                label: "settings.voice.azure.tts.voice",
                placeholder: L10n.t("settings.voice.azure.tts.voice.placeholder"),
                text: $azureTTSVoiceDraft
            )
        }

        if viewModel.settings.ttsEnabled, viewModel.settings.ttsProvider == .openai {
            voiceSecureField(
                label: "settings.voice.openai.tts.apiKey",
                placeholder: L10n.t("settings.voice.openai.tts.apiKey.placeholder"),
                text: $openAITTSAPIKeyDraft
            )
            voiceTextField(
                label: "settings.voice.openai.tts.voice",
                placeholder: "alloy, ash, ballad, coral, echo, fable, onyx, nova, sage, shimmer, verse, marin, cedar",
                text: $openAITTSVoiceDraft
            )
            voiceTextField(
                label: "settings.voice.openai.tts.model",
                placeholder: L10n.t("settings.voice.openai.tts.model.placeholder"),
                text: $openAITTSModelDraft
            )
            voiceTextField(
                label: "settings.voice.openai.tts.baseUrl",
                placeholder: L10n.t("settings.voice.openai.tts.baseUrl.placeholder"),
                text: $openAITTSBaseURLDraft
            )
        }

        if viewModel.settings.ttsEnabled, viewModel.settings.ttsProvider == .elevenLabs {
            voiceSecureField(
                label: "settings.voice.elevenlabs.tts.apiKey",
                placeholder: L10n.t("settings.voice.elevenlabs.tts.apiKey.placeholder"),
                text: $elevenLabsTTSAPIKeyDraft
            )
            voiceTextField(
                label: "settings.voice.elevenlabs.tts.voiceId",
                placeholder: L10n.t("settings.voice.elevenlabs.tts.voiceId.placeholder"),
                text: $elevenLabsTTSVoiceIDDraft
            )
            voiceTextField(
                label: "settings.voice.elevenlabs.tts.model",
                placeholder: L10n.t("settings.voice.elevenlabs.tts.model.placeholder"),
                text: $elevenLabsTTSModelDraft
            )
            voiceTextField(
                label: "settings.voice.elevenlabs.tts.outputFormat",
                placeholder: L10n.t("settings.voice.elevenlabs.tts.outputFormat.placeholder"),
                text: $elevenLabsTTSOutputFormatDraft
            )
            voiceTextField(
                label: "settings.voice.elevenlabs.tts.baseUrl",
                placeholder: L10n.t("settings.voice.elevenlabs.tts.baseUrl.placeholder"),
                text: $elevenLabsTTSBaseURLDraft
            )
        }
    }

    /// Inline autosave indicator. The `.dirty` state is a Save action so it is
    /// not confused with the passive `Saved` label.
    @ViewBuilder
    private func statusIndicator(for section: CompanionPanelSettingsSection) -> some View {
        switch saveStatuses[section] {
        case .idle:
            EmptyView()
        case .saved:
            HStack(spacing: 4) {
                Image(systemName: "checkmark.circle.fill")
                    .font(PickyHUDTypography.minimumSemibold)
                    .foregroundColor(PickyHubTheme.Colors.success)
                Text(l10n: "common.saved")
                    .font(PickyHUDTypography.minimumMedium)
                    .foregroundColor(PickyHubTheme.Colors.success)
            }
        case .dirty:
            PickyHubButton(
                title: "common.save",
                role: .primary,
                systemImage: "square.and.arrow.down",
                action: { commitEdits(in: section) }
            )
        }
    }

    private func azureTextField(label: PickyL10nKey, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            fieldLabel(label)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.supportingMonospacedMedium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickySettingsFieldChrome(usesHubChrome: true)
                .onChange(of: text.wrappedValue) { _, _ in
                    voiceDraftDidChange()
                }
                .onSubmit { commitVoiceField() }
        }
    }

    private func azureSecureField(label: PickyL10nKey, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            fieldLabel(label)
            SecureField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.supportingMonospacedMedium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickySettingsFieldChrome(usesHubChrome: true)
                .onChange(of: text.wrappedValue) { _, _ in
                    voiceDraftDidChange()
                }
                .onSubmit { commitVoiceField() }
        }
    }

    private var voiceFieldStyle: PickyVoiceFieldStyle {
        PickyVoiceFieldStyle(
            labelFont: PickyHUDTypography.labelSemibold,
            labelColor: PickyHubTheme.Colors.textPrimary,
            supportingColor: supportingTextColor,
            menuMaxWidth: embeddedMenuMaximumWidth,
            usesHubChrome: true
        )
    }

    private func voiceTextField(label: PickyL10nKey, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            fieldLabel(label)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.supportingMonospacedMedium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickySettingsFieldChrome(usesHubChrome: true)
                .onChange(of: text.wrappedValue) { _, _ in
                    voiceDraftDidChange()
                }
                .onSubmit { commitVoiceField() }
        }
    }

    private func voiceSecureField(label: PickyL10nKey, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            fieldLabel(label)
            SecureField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.supportingMonospacedMedium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickySettingsFieldChrome(usesHubChrome: true)
                .onChange(of: text.wrappedValue) { _, _ in
                    voiceDraftDidChange()
                }
                .onSubmit { commitVoiceField() }
        }
    }

    private func voiceDraftDidChange() {
        voiceDraftRevision &+= 1
        updateDraftStatus(for: .voice, isDirty: isVoiceDraftDirty())
    }

    private func fieldLabel(_ text: PickyL10nKey) -> some View {
        Text(l10n: text)
            .font(PickyHUDTypography.labelSemibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
    }

    /// Text size of the cursor reply bubble, with the real bubble drawn below so a
    /// change is visible without waiting for the next reply.
    private var responseBubbleTextSizeRow: some View {
        let isEnabled = viewModel.settings.overlayBubbles.showPickyResponseBubble
        let textSize = viewModel.settings.overlayBubbles.responseTextSize
        return VStack(alignment: .leading, spacing: 0) {
            PickyHubSettingsRow(
                title: "settings.cursorBubbles.textSize",
                detail: "settings.cursorBubbles.textSize.detail",
                showsDivider: false
            ) {
                PickyHubMenuPicker(
                    title: L10n.t("settings.cursorBubbles.textSize"),
                    selection: $viewModel.settings.overlayBubbles.responseTextSize,
                    options: PickyCursorBubbleTextSize.allCases.map { .init(value: $0, title: L10n.t($0.titleKey)) }
                )
                .pickyHubSettingsMenuWidth()
                .disabled(!isEnabled)
            }
            PickyResponseBubblePreview(
                identity: companionManager.mainAgentIdentity,
                layout: PickyCursorResponseBubbleLayout(
                    sourceText: L10n.t("settings.cursorBubbles.textSize.preview"),
                    textSize: textSize
                )
            )
            .padding(.vertical, PickyHubTheme.Spacing.field)
            .padding(.horizontal, PickyHubTheme.Spacing.field)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                    .fill(Color.primary.opacity(0.05))
            )
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.bottom, PickyHubTheme.Spacing.rowVertical)
            .accessibilityHidden(true)
        }
        .opacity(isEnabled ? 1 : PickyHubTheme.Control.disabledOpacity)
    }

    private func toggleRow(
        _ title: PickyL10nKey,
        detail: PickyL10nKey? = nil,
        isOn: Binding<Bool>,
        isEnabled: Bool = true,
        showsDivider: Bool = true
    ) -> some View {
        PickyHubSettingsRow(title: title, detail: detail, showsDivider: showsDivider) {
            Toggle(title.resolved, isOn: isOn)
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
                .disabled(!isEnabled)
        }
        .opacity(isEnabled ? 1 : PickyHubTheme.Control.disabledOpacity)
    }

    private func cwdField(
        placeholder: String,
        text: Binding<String>,
        onChange: @escaping (String) -> Void,
        onSubmit: @escaping () -> Void,
        onChoose: @escaping () -> Void
    ) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.supportingMonospacedMedium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickySettingsFieldChrome(usesHubChrome: true)
                .onChange(of: text.wrappedValue) { _, newValue in onChange(newValue) }
                .onSubmit { onSubmit() }
            PickyHubButton(title: "common.choose", role: .secondary, action: onChoose)
        }
    }

    /// Opens the Spoken Content pane in System Settings so users can pick the
    /// macOS system voice used by the local TTS provider.
    private var openMacOSSpeechSettingsButton: some View {
        PickyHubButton(title: "settings.voice.tts.chooseVoice", role: .secondary, systemImage: "speaker.wave.2") {
            // Sonoma+ Settings URL for Accessibility > Spoken Content.
            guard let url = URL(string: "x-apple.systempreferences:com.apple.Accessibility-Settings.extension?Speech") else { return }
            NSWorkspace.shared.open(url)
        }
        .help(L10n.t("settings.macSpeechLink.help"))
    }

    /// Opens the AGENTS.md file inside the main-agent cwd. If the file is
    /// missing we seed the workspace default markdown via
    /// `PickyWorkspaceSeeder.seed(workspacePath:)` so the user always lands on
    /// a real file (the seeder is idempotent and never overwrites existing
    /// content).
    private var openAgentsFileButton: some View {
        PickyHubButton(title: "settings.action.openAgentsFile", role: .secondary, systemImage: "doc.text") {
            let cwd = viewModel.settings.mainAgentCwd
            guard !cwd.isEmpty else { return }
            PickyWorkspaceSeeder.seed(workspacePath: cwd)
            let url = URL(fileURLWithPath: cwd, isDirectory: true)
                .appendingPathComponent(PickyWorkspaceSeeder.agentsMarkdownFilename, isDirectory: false)
            NSWorkspace.shared.open(url)
        }
    }

    private func providerRow(
        title: String,
        detail: PickyL10nKey?,
        capability: PickyVoiceProviderCapability,
        selection: Binding<PickyVoiceProviderSelection>,
        isEnabled: Bool = true,
        showsDivider: Bool,
        accessory: AnyView? = nil
    ) -> some View {
        PickyHubSettingsRow(
            title: PickyL10nKey(title),
            detail: detail,
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth + PickyHubTheme.Spacing.field * 4,
            showsDivider: showsDivider
        ) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if let accessory { accessory.fixedSize() }
                PickyHubMenuPicker(
                    title: L10n.t(title),
                    selection: selection,
                    options: PickyVoiceProviderSelection.cases(for: capability).map {
                        .init(value: $0, title: $0.displayName(for: capability))
                    }
                )
                .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
                .disabled(!isEnabled)
                .opacity(isEnabled ? 1 : PickyHubTheme.Control.disabledOpacity)
                // Picker changes must also persist any in-flight voice text drafts;
                // saveImmediately alone would re-sync drafts from settings and erase
                // them. Both provider rows belong to the voice route.
                .onChange(of: selection.wrappedValue) { _, _ in commitVoiceField() }
            }
        }
    }

    /// Submit handler shared by text field Return keys and the section-local "Save"
    /// button shown in `.dirty` mode. Only folds the edited section draft back into
    /// the view-model so unrelated dirty sections keep their unsaved text intact.
    private func commitEdits(in section: CompanionPanelSettingsSection) {
        switch section {
        case .general, .overlayAndNotifications, .shortcuts, .builtinTools, .screenCapture, .dispatch:
            saveImmediately(for: section)
        case .mainAgent:
            commitMainAgentCwdField()
        case .piRuntime:
            commitRuntimeFields()
        case .pickle:
            commitPickleCwdField()
        case .voice:
            commitVoiceField()
        case .oauth:
            break
        }
    }

    /// Persists the new shortcut spec via the view-model. The view-model
    /// refuses the change when it would collide with the other shortcut so
    /// the runtime never has two paths fighting over the same keypress.
    private func saveShortcut(
        _ newSpec: PickyShortcutSpec,
        role: PickyShortcutRole
    ) {
        guard viewModel.updateShortcut(newSpec, role: role) else {
            saveStatuses.markDirty(.shortcuts)
            return
        }
        saveSectionDurably(.shortcuts)
    }

    private func resetShortcutsToDefaults() {
        guard viewModel.resetShortcutsToDefaults() else {
            saveStatuses.markDirty(.shortcuts)
            return
        }
        saveSectionDurably(.shortcuts)
    }

    private func saveSectionDurably(_ section: CompanionPanelSettingsSection) {
        viewModel.save { didSave in
            if didSave {
                self.saveStatuses.markSaved(section)
                self.scheduleSaveStatusReset(for: section)
            } else {
                self.saveStatuses.markDirty(section)
            }
        }
    }

    private func isRuntimeDraftDirty(piBinaryPath: String? = nil, piCodingAgentDir: String? = nil) -> Bool {
        (piBinaryPath ?? piBinaryPathDraft) != viewModel.settings.piBinaryPath
            || (piCodingAgentDir ?? piCodingAgentDirDraft) != viewModel.settings.piCodingAgentDir
    }

    private func commitMainAgentCwdField() {
        viewModel.settings.mainAgentCwd = mainAgentCwdDraft
        saveImmediately(for: .mainAgent)
    }

    private func commitRuntimeFields() {
        viewModel.settings.piBinaryPath = piBinaryPathDraft
        viewModel.settings.piCodingAgentDir = piCodingAgentDirDraft
        saveImmediately(for: .piRuntime)
    }

    private func commitPickleCwdField() {
        viewModel.settings.defaultCwd = pickleCwdDraft
        saveImmediately(for: .pickle)
    }

    private func commitVoiceField() {
        viewModel.settings.azureOpenAIEndpoint = azureSTTEndpointDraft
        viewModel.settings.azureOpenAITTSEndpoint = azureTTSEndpointDraft
        viewModel.settings.azureOpenAITTSVoice = azureTTSVoiceDraft
        viewModel.settings.azureSTTPreferredLanguage = azureLanguageDraft
        viewModel.settings.openAITTSVoice = openAITTSVoiceDraft
        viewModel.settings.openAITTSModel = openAITTSModelDraft
        viewModel.settings.openAITTSBaseURL = openAITTSBaseURLDraft
        viewModel.settings.openAISTTModel = openAISTTModelDraft
        viewModel.settings.openAISTTPreferredLanguage = openAISTTLanguageDraft
        viewModel.settings.openAISTTBaseURL = openAISTTBaseURLDraft
        viewModel.settings.elevenLabsTTSVoiceID = elevenLabsTTSVoiceIDDraft
        viewModel.settings.elevenLabsTTSModel = elevenLabsTTSModelDraft
        viewModel.settings.elevenLabsTTSOutputFormat = elevenLabsTTSOutputFormatDraft
        viewModel.settings.elevenLabsTTSBaseURL = elevenLabsTTSBaseURLDraft
        viewModel.settings.elevenLabsSTTModel = elevenLabsSTTModelDraft
        viewModel.settings.elevenLabsSTTLanguage = elevenLabsSTTLanguageDraft
        viewModel.settings.sttVocabulary = sttVocabularyDraft
        // Keys reach the Keychain before the save below, whose notification rebuilds the
        // voice stack. A key the Keychain refused keeps its text and the Save button.
        let keyDrafts: [(String, PickySecretAccount)] = [
            (azureSTTAPIKeyDraft, .azureOpenAIAPIKey), (azureTTSAPIKeyDraft, .azureOpenAITTSAPIKey),
            (openAITTSAPIKeyDraft, .openAITTSAPIKey), (openAISTTAPIKeyDraft, .openAISTTAPIKey),
            (elevenLabsTTSAPIKeyDraft, .elevenLabsTTSAPIKey), (elevenLabsSTTAPIKeyDraft, .elevenLabsSTTAPIKey),
            (groqSTTAPIKeyDraft, .groqSTTAPIKey),
        ]
        let refusedKey = keyDrafts.map { PickyVoiceSecrets.saveIfChanged($0, for: $1, store: PickySecretStore.shared) }.contains(false)
        saveImmediately(for: .voice, keepingDrafts: refusedKey)
    }

    private func voiceKey(_ account: PickySecretAccount) -> String {
        PickySecretStore.shared.secret(for: account) ?? ""
    }

    private func chooseMainAgentDirectory() {
        chooseDirectory(initialPath: mainAgentCwdDraft) { url in
            mainAgentCwdDraft = url.path
            commitMainAgentCwdField()
        }
    }

    private func choosePiCodingAgentDirectory() {
        chooseDirectory(initialPath: piCodingAgentDirDraft) { url in
            piCodingAgentDirDraft = url.path
            commitRuntimeFields()
        }
    }

    private func choosePiBinaryFile() {
        chooseFile(initialPath: piBinaryPathDraft.isEmpty ? piCodingAgentDirDraft : piBinaryPathDraft) { url in
            piBinaryPathDraft = url.path
            commitRuntimeFields()
        }
    }

    private func choosePickleDirectory() {
        chooseDirectory(initialPath: pickleCwdDraft) { url in
            pickleCwdDraft = url.path
            commitPickleCwdField()
        }
    }

    private func chooseDirectory(initialPath: String, commit: (URL) -> Void) {
        choosePath(initialPath: initialPath, canChooseFiles: false, canChooseDirectories: true, commit: commit)
    }

    private func chooseFile(initialPath: String, commit: (URL) -> Void) {
        choosePath(initialPath: initialPath, canChooseFiles: true, canChooseDirectories: false, commit: commit)
    }

    private func choosePath(initialPath: String, canChooseFiles: Bool, canChooseDirectories: Bool, commit: (URL) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = canChooseFiles
        panel.canChooseDirectories = canChooseDirectories
        panel.allowsMultipleSelection = false
        let expanded = NSString(string: initialPath).expandingTildeInPath
        if !expanded.isEmpty {
            panel.directoryURL = URL(fileURLWithPath: expanded, isDirectory: canChooseDirectories)
        }
        guard PickyHUDPanelLevels.runModal(panel) == .OK, let url = panel.url else { return }
        commit(url)
    }

    /// Persist whatever is currently in `viewModel.settings`, then briefly flash the
    /// saved indicator for the section that changed. On validation failure only that
    /// section falls back to dirty; the validation message itself renders at the
    /// bottom of the form. `keepingDrafts` leaves the section dirty with its drafts
    /// after the save, for a part of it that was not stored.
    private func saveImmediately(for section: CompanionPanelSettingsSection, keepingDrafts: Bool = false) {
        // Each route folds back only the drafts it owns; Hub mounts the main
        // agent card and the Pi runtime rows separately.
        if section == .mainAgent, mainAgentCwdDraft != viewModel.settings.mainAgentCwd {
            viewModel.settings.mainAgentCwd = mainAgentCwdDraft
        }
        if section == .piRuntime {
            if piBinaryPathDraft != viewModel.settings.piBinaryPath {
                viewModel.settings.piBinaryPath = piBinaryPathDraft
            }
            if piCodingAgentDirDraft != viewModel.settings.piCodingAgentDir {
                viewModel.settings.piCodingAgentDir = piCodingAgentDirDraft
            }
        }
        let shouldPreserveDirtyPickleDraft = section == .pickle && pickleCwdDraft != viewModel.settings.defaultCwd
        let voiceDraftRevisionAtSave = section == .voice ? voiceDraftRevision : nil
        viewModel.save { didSave in
            if didSave {
                let hasNewerVoiceDraft = voiceDraftRevisionAtSave.map {
                    !CompanionVoiceDraftSyncPolicy.shouldSynchronize(
                        completedRevision: $0,
                        currentRevision: self.voiceDraftRevision
                    )
                } ?? false
                if shouldPreserveDirtyPickleDraft || hasNewerVoiceDraft || keepingDrafts {
                    self.saveStatuses.markDirty(section)
                } else {
                    self.syncDraft(for: section)
                    self.saveStatuses.markSaved(section)
                    self.scheduleSaveStatusReset(for: section)
                }
            } else {
                self.saveStatuses.markDirty(section)
                self.saveStatusResets[section]?.cancel()
                self.saveStatusResets[section] = nil
            }
        }
    }

    private func syncDraft(for section: CompanionPanelSettingsSection) {
        switch section {
        case .mainAgent:
            mainAgentCwdDraft = viewModel.settings.mainAgentCwd
        case .piRuntime:
            piBinaryPathDraft = viewModel.settings.piBinaryPath
            piCodingAgentDirDraft = viewModel.settings.piCodingAgentDir
        case .pickle:
            pickleCwdDraft = viewModel.settings.defaultCwd
        case .general, .oauth, .overlayAndNotifications, .shortcuts, .builtinTools, .screenCapture, .dispatch:
            break
        case .voice:
            syncVoiceDrafts()
        }
    }

    private func syncVoiceDrafts() {
        azureSTTEndpointDraft = viewModel.settings.azureOpenAIEndpoint
        azureSTTAPIKeyDraft = voiceKey(.azureOpenAIAPIKey)
        azureTTSEndpointDraft = viewModel.settings.azureOpenAITTSEndpoint
        azureTTSAPIKeyDraft = voiceKey(.azureOpenAITTSAPIKey)
        azureTTSVoiceDraft = viewModel.settings.azureOpenAITTSVoice
        azureLanguageDraft = viewModel.settings.azureSTTPreferredLanguage
        openAITTSAPIKeyDraft = voiceKey(.openAITTSAPIKey)
        openAITTSVoiceDraft = viewModel.settings.openAITTSVoice
        openAITTSModelDraft = viewModel.settings.openAITTSModel
        openAITTSBaseURLDraft = viewModel.settings.openAITTSBaseURL
        openAISTTAPIKeyDraft = voiceKey(.openAISTTAPIKey)
        openAISTTModelDraft = viewModel.settings.openAISTTModel
        openAISTTLanguageDraft = viewModel.settings.openAISTTPreferredLanguage
        openAISTTBaseURLDraft = viewModel.settings.openAISTTBaseURL
        elevenLabsTTSAPIKeyDraft = voiceKey(.elevenLabsTTSAPIKey)
        elevenLabsTTSVoiceIDDraft = viewModel.settings.elevenLabsTTSVoiceID
        elevenLabsTTSModelDraft = viewModel.settings.elevenLabsTTSModel
        elevenLabsTTSOutputFormatDraft = viewModel.settings.elevenLabsTTSOutputFormat
        elevenLabsTTSBaseURLDraft = viewModel.settings.elevenLabsTTSBaseURL
        elevenLabsSTTAPIKeyDraft = voiceKey(.elevenLabsSTTAPIKey)
        elevenLabsSTTModelDraft = viewModel.settings.elevenLabsSTTModel
        elevenLabsSTTLanguageDraft = viewModel.settings.elevenLabsSTTLanguage
        groqSTTAPIKeyDraft = voiceKey(.groqSTTAPIKey)
        sttVocabularyDraft = viewModel.settings.sttVocabulary
    }

    private func isVoiceDraftDirty() -> Bool {
        azureSTTEndpointDraft != viewModel.settings.azureOpenAIEndpoint
            || azureSTTAPIKeyDraft != voiceKey(.azureOpenAIAPIKey)
            || azureTTSEndpointDraft != viewModel.settings.azureOpenAITTSEndpoint
            || azureTTSAPIKeyDraft != voiceKey(.azureOpenAITTSAPIKey)
            || azureTTSVoiceDraft != viewModel.settings.azureOpenAITTSVoice
            || azureLanguageDraft != viewModel.settings.azureSTTPreferredLanguage
            || openAITTSAPIKeyDraft != voiceKey(.openAITTSAPIKey)
            || openAITTSVoiceDraft != viewModel.settings.openAITTSVoice
            || openAITTSModelDraft != viewModel.settings.openAITTSModel
            || openAITTSBaseURLDraft != viewModel.settings.openAITTSBaseURL
            || openAISTTAPIKeyDraft != voiceKey(.openAISTTAPIKey)
            || openAISTTModelDraft != viewModel.settings.openAISTTModel
            || openAISTTLanguageDraft != viewModel.settings.openAISTTPreferredLanguage
            || openAISTTBaseURLDraft != viewModel.settings.openAISTTBaseURL
            || elevenLabsTTSAPIKeyDraft != voiceKey(.elevenLabsTTSAPIKey)
            || elevenLabsTTSVoiceIDDraft != viewModel.settings.elevenLabsTTSVoiceID
            || elevenLabsTTSModelDraft != viewModel.settings.elevenLabsTTSModel
            || elevenLabsTTSOutputFormatDraft != viewModel.settings.elevenLabsTTSOutputFormat
            || elevenLabsTTSBaseURLDraft != viewModel.settings.elevenLabsTTSBaseURL
            || elevenLabsSTTAPIKeyDraft != voiceKey(.elevenLabsSTTAPIKey)
            || elevenLabsSTTModelDraft != viewModel.settings.elevenLabsSTTModel
            || elevenLabsSTTLanguageDraft != viewModel.settings.elevenLabsSTTLanguage
            || groqSTTAPIKeyDraft != voiceKey(.groqSTTAPIKey)
            || sttVocabularyDraft != viewModel.settings.sttVocabulary
    }

    private func updateDraftStatus(for section: CompanionPanelSettingsSection, isDirty: Bool) {
        if isDirty {
            saveStatuses.markDirty(section)
            saveStatusResets[section]?.cancel()
            saveStatusResets[section] = nil
        } else if saveStatuses[section] == .dirty {
            saveStatuses.clear(section)
        }
    }

    private func scheduleSaveStatusReset(for section: CompanionPanelSettingsSection) {
        saveStatusResets[section]?.cancel()
        saveStatusResets[section] = Just(())
            .delay(for: .seconds(1.6), scheduler: RunLoop.main)
            .sink { _ in
                saveStatuses.clearSaved(section)
                saveStatusResets[section] = nil
            }
    }
}

/// The reply card as the cursor draws it, in the Hub's colors and under the name the user gave the main agent.
/// It observes the name so the preview follows a rename made on the same page.
private struct PickyResponseBubblePreview: View {
    @ObservedObject var identity: PickyMainAgentIdentityStore
    let layout: PickyCursorResponseBubbleLayout

    var body: some View {
        PickyCursorResponseBubbleView(layout: layout, agentName: identity.displayName, palette: .hub)
    }
}
