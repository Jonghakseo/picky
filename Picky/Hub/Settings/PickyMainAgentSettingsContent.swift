import SwiftUI

/// The parts of the former main-agent settings page. Hub mounts each part in
/// the group it belongs to, so each owns only its own drafts.
enum PickyMainAgentSettingsPart: Equatable {
    /// Main agent card (name, folder, AGENTS.md) and the model card.
    case agent
    case screenCapture
    case dispatch
    /// Pi binary and agent directory rows; Hub wraps them in its own card.
    case runtime
}

/// Presentation-only main-agent settings cards. The enclosing settings view
/// retains draft ownership, persistence, and every side-effecting callback.
struct PickyMainAgentSettingsContent<OpenAgentsFile: View>: View {
    let part: PickyMainAgentSettingsPart
    /// Owner of the saved main-agent name. The editor keeps its own draft; this
    /// view never writes a name into the shared settings draft.
    let mainAgentIdentity: PickyMainAgentIdentityStore
    let modelOptions: [PickyMainAgentModelOption]
    let isLoadingModelOptions: Bool
    /// What each Task level runs on automatic; nil until the daemon reports it.
    let automaticTaskModels: PickyMainTaskAutomaticModels?
    let onMainAgentCwdChanged: (String) -> Void
    let onPiBinaryPathChanged: (String) -> Void
    let onPiCodingAgentDirChanged: (String) -> Void
    let commitMainAgentCwdField: () -> Void
    let commitRuntimeFields: () -> Void
    let chooseMainAgentDirectory: () -> Void
    let choosePiBinaryFile: () -> Void
    let choosePiCodingAgentDirectory: () -> Void
    let save: () -> Void
    let refreshModelOptions: () -> Void
    let directoryField: (String, Binding<String>, @escaping (String) -> Void, @escaping () -> Void, @escaping () -> Void) -> AnyView
    let openAgentsFile: OpenAgentsFile

    @Binding var mainAgentCwdDraft: String
    @Binding var piBinaryPathDraft: String
    @Binding var piCodingAgentDirDraft: String
    @Binding var mainAgentModelPattern: String
    @Binding var mainAgentThinkingLevel: PickyMainAgentThinkingLevel
    @Binding var mainAgentFastMode: Bool
    @Binding var taskModelPresets: PickyTaskModelPresetSettings
    @Binding var memoryCleanupModelPattern: String
    @Binding var meetingNotesModelPattern: String
    @Binding var virtualMeetingModelPattern: String
    @Binding var pickleAutoNameEnabled: Bool
    @Binding var pickleAutoNameModelPattern: String
    @Binding var pickleAutoRouteModelPattern: String
    @Binding var pickleAgentModelPattern: String
    @Binding var pickleAgentThinkingLevel: PickyPickleAgentThinkingLevel
    @Binding var screenContextScope: PickyScreenContextScope
    @Binding var attachScreenshotsOnlyWhenInked: Bool
    @Binding var screenshotQuality: PickyScreenshotQuality
    @Binding var armedPickleDispatchMode: PickyArmedPickleDispatchMode

    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    init(
        part: PickyMainAgentSettingsPart,
        mainAgentIdentity: PickyMainAgentIdentityStore,
        modelOptions: [PickyMainAgentModelOption],
        isLoadingModelOptions: Bool,
        automaticTaskModels: PickyMainTaskAutomaticModels?,
        mainAgentCwdDraft: Binding<String>,
        piBinaryPathDraft: Binding<String>,
        piCodingAgentDirDraft: Binding<String>,
        settings: Binding<PickySettings>,
        onMainAgentCwdChanged: @escaping (String) -> Void,
        onPiBinaryPathChanged: @escaping (String) -> Void,
        onPiCodingAgentDirChanged: @escaping (String) -> Void,
        commitMainAgentCwdField: @escaping () -> Void,
        commitRuntimeFields: @escaping () -> Void,
        chooseMainAgentDirectory: @escaping () -> Void,
        choosePiBinaryFile: @escaping () -> Void,
        choosePiCodingAgentDirectory: @escaping () -> Void,
        save: @escaping () -> Void,
        refreshModelOptions: @escaping () -> Void,
        directoryField: @escaping (String, Binding<String>, @escaping (String) -> Void, @escaping () -> Void, @escaping () -> Void) -> AnyView,
        @ViewBuilder openAgentsFile: () -> OpenAgentsFile
    ) {
        self.part = part
        self.mainAgentIdentity = mainAgentIdentity
        self.modelOptions = modelOptions
        self.isLoadingModelOptions = isLoadingModelOptions
        self.automaticTaskModels = automaticTaskModels
        _mainAgentCwdDraft = mainAgentCwdDraft
        _piBinaryPathDraft = piBinaryPathDraft
        _piCodingAgentDirDraft = piCodingAgentDirDraft
        _mainAgentModelPattern = settings.mainAgentModelPattern
        _mainAgentThinkingLevel = settings.mainAgentThinkingLevel
        _mainAgentFastMode = settings.mainAgentFastMode
        _taskModelPresets = settings.taskModelPresets
        _memoryCleanupModelPattern = settings.memoryCleanupModelPattern
        _meetingNotesModelPattern = settings.meetingNotesModelPattern
        _virtualMeetingModelPattern = settings.virtualMeetingModelPattern
        _pickleAutoNameEnabled = settings.pickleAutoNameEnabled
        _pickleAutoNameModelPattern = settings.pickleAutoNameModelPattern
        _pickleAutoRouteModelPattern = settings.pickleAutoRouteModelPattern
        _pickleAgentModelPattern = settings.pickleAgentModelPattern
        _pickleAgentThinkingLevel = settings.pickleAgentThinkingLevel
        _screenContextScope = settings.screenContextScope
        _attachScreenshotsOnlyWhenInked = settings.attachScreenshotsOnlyWhenInked
        _screenshotQuality = settings.screenshotQuality
        _armedPickleDispatchMode = settings.armedPickleDispatchMode
        self.onMainAgentCwdChanged = onMainAgentCwdChanged
        self.onPiBinaryPathChanged = onPiBinaryPathChanged
        self.onPiCodingAgentDirChanged = onPiCodingAgentDirChanged
        self.commitMainAgentCwdField = commitMainAgentCwdField
        self.commitRuntimeFields = commitRuntimeFields
        self.chooseMainAgentDirectory = chooseMainAgentDirectory
        self.choosePiBinaryFile = choosePiBinaryFile
        self.choosePiCodingAgentDirectory = choosePiCodingAgentDirectory
        self.save = save
        self.refreshModelOptions = refreshModelOptions
        self.directoryField = directoryField
        self.openAgentsFile = openAgentsFile()
    }

    var body: some View {
        switch part {
        case .agent:
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                agentCard
                modelCard
            }
        case .screenCapture:
            screenCaptureCard
        case .dispatch:
            dispatchCard
        case .runtime:
            runtimeRows
        }
    }

    // MARK: - Main agent

    private var agentCard: some View {
        PickyHubSettingsCard("settings.mainAgent.card.title") {
            PickyHubSettingsRow(
                title: "mainAgent.name.field",
                detail: "settings.mainAgent.summary.name",
                controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth + PickyHubTheme.Spacing.field * 3
            ) {
                PickyMainAgentNameEditor(identity: mainAgentIdentity, style: .settings)
            }
            PickyHubSettingsRow(
                title: "settings.field.pickyCwd",
                detail: "settings.mainAgent.workspace.detail",
                controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
            ) {
                directoryField(
                    "~/",
                    $mainAgentCwdDraft,
                    onMainAgentCwdChanged,
                    commitMainAgentCwdField,
                    chooseMainAgentDirectory
                )
            }
            PickyHubSettingsRow(
                title: "settings.field.agentsFile",
                detail: "settings.mainAgent.summary.instructions",
                showsDivider: false
            ) {
                openAgentsFile
            }
        }
    }

    // MARK: - Models

    private var modelChoices: PickyModelChoices {
        PickyModelChoices(
            mainModelPattern: mainAgentModelPattern,
            mainThinkingLevel: mainAgentThinkingLevel,
            pickleModelPattern: pickleAgentModelPattern,
            pickleThinkingLevel: pickleAgentThinkingLevel,
            taskModels: taskModelPresets,
            meetingNotesModelPattern: meetingNotesModelPattern
        )
    }

    /// The preset, the main agent, new Pickles, and every Task level in one
    /// card, because the preset sets all of them at once.
    private var modelCard: some View {
        PickyHubSettingsCard("settings.models.card.title", summary: "settings.modelBundle.note") {
            modelBundleRow

            PickyHubSettingsSubheading("settings.models.section.conversation") { modelColumnLabels }
            PickyHubSettingsRow(
                titleText: Text(l10n: "settings.models.mainAgent"),
                detailText: Text(l10n: "settings.models.mainAgent.detail"),
                controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
            ) {
                modelPair(
                    model: modelMenu(
                        title: L10n.t("settings.models.mainAgent"),
                        selection: $mainAgentModelPattern,
                        automaticTitle: L10n.t("settings.field.modelOption.automatic")
                    ),
                    reasoning: PickyHubMenuPicker(
                        title: L10n.t("settings.field.reasoningLevel"),
                        selection: $mainAgentThinkingLevel,
                        options: PickyMainAgentThinkingLevel.allCases.map { .init(value: $0, title: $0.displayName) }
                    ),
                    showsLoading: true
                )
                .onChange(of: mainAgentModelPattern) { _, _ in save() }
                .onChange(of: mainAgentThinkingLevel) { _, _ in save() }
                .task { refreshModelOptions() }
            }
            PickyHubSettingsRow(
                title: "settings.field.mainAgentFastMode",
                detail: PickyL10nKey(isFastModeUnavailable ? "settings.field.mainAgentFastMode.unsupported" : "settings.field.mainAgentFastMode.note")
            ) {
                Toggle(L10n.t("settings.field.mainAgentFastMode"), isOn: $mainAgentFastMode)
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .disabled(isFastModeUnavailable)
                    .onChange(of: mainAgentFastMode) { _, _ in save() }
            }
            PickyHubSettingsRow(
                title: "settings.models.newPickle",
                controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
            ) {
                modelPair(
                    model: modelMenu(
                        title: L10n.t("settings.models.newPickle"),
                        selection: $pickleAgentModelPattern,
                        automaticTitle: L10n.t("settings.field.modelOption.automatic")
                    ),
                    reasoning: PickyHubMenuPicker(
                        title: L10n.t("settings.field.reasoningLevel"),
                        selection: $pickleAgentThinkingLevel,
                        options: PickyPickleAgentThinkingLevel.allCases.map { .init(value: $0, title: $0.displayName) }
                    )
                )
                .onChange(of: pickleAgentModelPattern) { _, _ in save() }
                .onChange(of: pickleAgentThinkingLevel) { _, _ in save() }
            }

            PickyHubSettingsSubheading("settings.taskModels.title", summary: "settings.taskModels.summary") { modelColumnLabels }
                .id(PickyHubSettingsLeaf.taskModels.scrollTargetID)
            Group {
                ForEach(PickyTaskModelPresetSettings.tiers, id: \.self) { tier in
                    taskModelRow(tier)
                }
            }
            .onChange(of: taskModelPresets) { _, _ in save() }

            PickyHubSettingsSubheading("settings.models.section.background")
            memoryCleanupModelRow
            meetingNotesModelRow
            virtualMeetingModelRow
            pickleNamesRow
            autoDeliveryModelRow

            PickyHubSettingsDetails(details: [
                "settings.taskModels.details.level",
                "settings.taskModels.details.subagents",
                "settings.taskModels.details.automatic",
                "settings.taskModels.details.apply",
                "settings.field.pickleModel.helpText"
            ])
        }
    }

    /// Memory cleanup's model. Unset (and the preset) follows the Task balanced level, which the
    /// option names; Pi's own default model is never used for it.
    private var memoryCleanupModelRow: some View {
        let chosenBalanced = taskModelPresets[.balanced].modelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        let balancedPattern = chosenBalanced.isEmpty ? automaticTaskModels?[.balanced]?.pattern : chosenBalanced
        let presetTitle = balancedPattern.map { L10n.t("settings.models.memoryCleanup.taskBalancedValue", $0) }
            ?? L10n.t("settings.models.memoryCleanup.taskBalanced")
        return PickyHubSettingsRow(
            titleText: Text(l10n: "settings.models.memoryCleanup"),
            detailText: Text(l10n: "settings.models.memoryCleanup.detail"),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            modelMenu(title: L10n.t("settings.models.memoryCleanup"), selection: $memoryCleanupModelPattern, automaticTitle: presetTitle)
                .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
                .onChange(of: memoryCleanupModelPattern) { _, _ in save() }
        }
    }

    /// Meeting notes' model. Unset follows the Task fast level, which the option names; its
    /// reasoning level is always the fast level's. Pi's own default model is never used for it.
    private var meetingNotesModelRow: some View {
        let chosenFast = taskModelPresets[.fast].modelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        let fastPattern = chosenFast.isEmpty ? automaticTaskModels?[.fast]?.pattern : chosenFast
        let presetTitle = fastPattern.map { L10n.t("settings.models.meetingNotes.taskFastValue", $0) }
            ?? L10n.t("settings.models.meetingNotes.taskFast")
        return PickyHubSettingsRow(
            titleText: Text(l10n: "settings.models.meetingNotes"),
            detailText: Text(l10n: "settings.models.meetingNotes.detail"),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            modelMenu(title: L10n.t("settings.models.meetingNotes"), selection: $meetingNotesModelPattern, automaticTitle: presetTitle)
                .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
                .onChange(of: meetingNotesModelPattern) { _, _ in save() }
        }
    }

    /// The model a virtual meeting's other side answers with. Unset follows the Task fast level, which the option names; the
    /// conversation never waits for a slower model unless the user picks one. Not part of a model bundle.
    private var virtualMeetingModelRow: some View {
        let chosenFast = taskModelPresets[.fast].modelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        let fastPattern = chosenFast.isEmpty ? automaticTaskModels?[.fast]?.pattern : chosenFast
        let presetTitle = fastPattern.map { L10n.t("settings.models.virtualMeeting.taskFastValue", $0) }
            ?? L10n.t("settings.models.virtualMeeting.taskFast")
        return PickyHubSettingsRow(
            titleText: Text(l10n: "settings.models.virtualMeeting"),
            detailText: Text(l10n: "settings.models.virtualMeeting.detail"),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            modelMenu(title: L10n.t("settings.models.virtualMeeting"), selection: $virtualMeetingModelPattern, automaticTitle: presetTitle)
                .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
                .onChange(of: virtualMeetingModelPattern) { _, _ in save() }
        }
    }

    /// Naming new Pickles: a switch, and the model that names them. Unset follows the Task fast
    /// level, which the option names; the name never waits for reasoning. A name the user gives
    /// always wins over this one.
    private var pickleNamesRow: some View {
        let chosenFast = taskModelPresets[.fast].modelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        let fastPattern = chosenFast.isEmpty ? automaticTaskModels?[.fast]?.pattern : chosenFast
        let presetTitle = fastPattern.map { L10n.t("settings.models.pickleNames.taskFastValue", $0) }
            ?? L10n.t("settings.models.pickleNames.taskFast")
        return PickyHubSettingsRow(
            titleText: Text(l10n: "settings.models.pickleNames"),
            detailText: Text(l10n: "settings.models.pickleNames.detail"),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            // The switch comes first so the menu keeps the right edge the model menus above share.
            HStack(spacing: DS.Spacing.space3) {
                Toggle(L10n.t("settings.models.pickleNames.toggle"), isOn: $pickleAutoNameEnabled)
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                modelMenu(title: L10n.t("settings.models.pickleNames"), selection: $pickleAutoNameModelPattern, automaticTitle: presetTitle)
                    .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
                    .disabled(!pickleAutoNameEnabled)
            }
            .onChange(of: pickleAutoNameModelPattern) { _, _ in save() }
            .onChange(of: pickleAutoNameEnabled) { _, _ in save() }
        }
    }

    /// The model auto delivery decides with. Unset follows the Task fast level, which the option names; it is never the Pickle
    /// names model, because a wrong decision stops a Pickle's work. Turning auto delivery on and off stays on its plugin card.
    private var autoDeliveryModelRow: some View {
        let chosenFast = taskModelPresets[.fast].modelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        let fastPattern = chosenFast.isEmpty ? automaticTaskModels?[.fast]?.pattern : chosenFast
        let presetTitle = fastPattern.map { L10n.t("settings.models.autoDelivery.taskFastValue", $0) }
            ?? L10n.t("settings.models.autoDelivery.taskFast")
        return PickyHubSettingsRow(
            titleText: Text(l10n: "settings.models.autoDelivery"),
            detailText: Text(l10n: "settings.models.autoDelivery.detail"),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            modelMenu(title: L10n.t("settings.models.autoDelivery"), selection: $pickleAutoRouteModelPattern, automaticTitle: presetTitle)
                .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
                .onChange(of: pickleAutoRouteModelPattern) { _, _ in save() }
        }
    }

    /// Shows "Custom" only while the choices match no bundle.
    private var modelBundleRow: some View {
        let current = modelChoices.bundle
        let bundles = PickyModelBundle.selectable + (current == .custom ? [.custom] : [])
        return PickyHubSettingsRow(titleText: Text(l10n: "settings.taskModels.bundle"), detailText: Self.bundleDetail(current)) {
            PickyHubMenuPicker(
                title: L10n.t("settings.taskModels.bundle"),
                selection: Binding(
                    get: { modelChoices.bundle },
                    set: { applyModelBundle($0) }
                ),
                options: bundles.map { .init(value: $0, title: Self.bundleTitle($0)) }
            )
            .pickyHubSettingsMenuWidth()
        }
    }

    private func applyModelBundle(_ bundle: PickyModelBundle) {
        guard let choices = bundle.choices, choices != modelChoices.normalized else { return }
        mainAgentModelPattern = choices.mainModelPattern
        mainAgentThinkingLevel = choices.mainThinkingLevel
        pickleAgentModelPattern = choices.pickleModelPattern
        pickleAgentThinkingLevel = choices.pickleThinkingLevel
        taskModelPresets = choices.taskModels
        meetingNotesModelPattern = choices.meetingNotesModelPattern
        save()
    }

    private static func bundleTitle(_ bundle: PickyModelBundle) -> String {
        switch bundle {
        case .automatic: L10n.t("settings.taskModels.option.automatic")
        case .claudeSubscription: L10n.t("settings.taskModels.bundle.claudeSubscription")
        case .openAISubscription: L10n.t("settings.taskModels.bundle.openAISubscription")
        case .custom: L10n.t("settings.taskModels.bundle.custom")
        }
    }

    private static func bundleDetail(_ bundle: PickyModelBundle) -> Text {
        switch bundle {
        case .automatic: Text(l10n: "settings.modelBundle.detail.automatic")
        case .claudeSubscription, .openAISubscription:
            Text(verbatim: L10n.t("settings.modelBundle.detail.subscription", bundleTitle(bundle)))
        case .custom: Text(l10n: "settings.modelBundle.detail.custom")
        }
    }

    /// One Task level: its name and the work it gets, then its model and reasoning level.
    private func taskModelRow(_ tier: PickyMainTaskTier) -> some View {
        let automatic = automaticTaskModels?[tier]
        let automaticModelTitle = automatic.map { L10n.t("settings.taskModels.option.automaticValue", $0.pattern) }
            ?? L10n.t("settings.taskModels.option.automatic")
        let automaticThinkingTitle = automatic?.thinkingLevel.map { L10n.t("settings.taskModels.option.automaticValue", $0.displayName) }
            ?? L10n.t("settings.taskModels.option.automatic")
        let label = PickyL10nKey(PickyMainTaskPresentation.tierLabelKey(tier) ?? "")
        return PickyHubSettingsRow(
            titleText: Text(l10n: label),
            detailText: Text(l10n: PickyL10nKey(Self.taskTierNoteKey(tier))),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth,
            showsDivider: tier != PickyTaskModelPresetSettings.tiers.last
        ) {
            modelPair(
                model: modelMenu(
                    title: L10n.t("settings.taskModels.model"),
                    selection: $taskModelPresets[tier].modelPattern,
                    automaticTitle: automaticModelTitle
                ),
                reasoning: PickyHubMenuPicker(
                    title: L10n.t("settings.field.reasoningLevel"),
                    selection: $taskModelPresets[tier].thinkingLevel,
                    options: [PickyNativeMenuOption<PickyMainAgentThinkingLevel?>(value: nil, title: automaticThinkingTitle)]
                        + PickyMainAgentThinkingLevel.allCases.map { .init(value: $0, title: $0.displayName) }
                )
            )
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text(l10n: label))
        }
    }

    private static func taskTierNoteKey(_ tier: PickyMainTaskTier) -> String {
        switch tier {
        case .fast: "settings.taskModels.tier.fast.note"
        case .balanced: "settings.taskModels.tier.balanced.note"
        case .powerful, .unknown: "settings.taskModels.tier.powerful.note"
        }
    }

    /// A model menu whose options keep a saved pattern the daemon no longer lists.
    private func modelMenu(title: String, selection: Binding<String>, automaticTitle: String) -> some View {
        let saved = selection.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let showsSavedOption = !saved.isEmpty && !modelOptions.contains { $0.pattern == selection.wrappedValue }
        return PickyHubMenuPicker(
            title: title,
            selection: selection,
            options: [PickyNativeMenuOption(value: "", title: automaticTitle)]
                + (showsSavedOption ? [.init(value: selection.wrappedValue, title: L10n.t("settings.field.modelOption.saved", selection.wrappedValue))] : [])
                + modelOptions.map { .init(value: $0.pattern, title: $0.displayName) }
        )
    }

    /// The model list loads once for the whole card, so only the first model
    /// row shows that it is still loading.
    private func modelPair<Model: View, Reasoning: View>(model: Model, reasoning: Reasoning, showsLoading: Bool = false) -> some View {
        let stacks = PickyHubSettingsLayout.stacksRows(contentWidth: contentWidth, fontScale: fontScale)
        let loading = showsLoading && isLoadingModelOptions
        return HStack(spacing: DS.Spacing.space1) {
            // Beside the menus on the side that has room: the labels' side when
            // the menus sit on the right, after the menus when they sit below.
            if loading, !stacks { loadingIndicator }
            model.pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth)
            reasoning.pickyHubSettingsMenuWidth(PickyHubSettingsLayout.reasoningMenuWidth)
            if loading, stacks { loadingIndicator }
        }
    }

    private var loadingIndicator: some View {
        ProgressView()
            .controlSize(.small)
            .scaleEffect(0.65)
            .frame(width: DS.Spacing.space4)
            .accessibilityLabel(Text(l10n: "hud.composer.runtime.picker.loading"))
    }

    /// Column names above the model and reasoning menus. Hidden when rows stack,
    /// because each menu then sits under its own row title.
    @ViewBuilder
    private var modelColumnLabels: some View {
        if !PickyHubSettingsLayout.stacksRows(contentWidth: contentWidth, fontScale: fontScale) {
            let inset = PickyHubSettingsLayout.nativeMenuBezelOutset + PickyHubTheme.Control.horizontalInset
            HStack(spacing: DS.Spacing.space1) {
                Text(l10n: "settings.taskModels.model")
                    .padding(.leading, inset)
                    .frame(width: PickyHubSettingsLayout.modelMenuWidth, alignment: .leading)
                Text(l10n: "settings.field.reasoningLevel")
                    .padding(.leading, inset)
                    .frame(width: PickyHubSettingsLayout.reasoningMenuWidth, alignment: .leading)
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .accessibilityHidden(true)
        }
    }

    private var isFastModeUnavailable: Bool {
        PickyMainAgentFastModeAvailability.isKnownUnsupported(modelPattern: mainAgentModelPattern, options: modelOptions)
    }

    // MARK: - Screen capture

    private var screenCaptureCard: some View {
        PickyHubSettingsCard("settings.mainAgent.group.context", summary: "settings.screenCapture.summary") {
            PickyHubSettingsRow(title: "settings.field.screenContext", detail: "settings.screenCapture.scope.detail") {
                PickyHubMenuPicker(
                    title: L10n.t("settings.field.screenContext"),
                    selection: $screenContextScope,
                    options: PickyScreenContextScope.allCases.map { .init(value: $0, title: $0.displayName) }
                )
                .pickyHubSettingsMenuWidth()
                .onChange(of: screenContextScope) { _, _ in save() }
            }
            PickyHubSettingsRow(title: "settings.screenCapture.inkedOnly", detail: "settings.screenCapture.inkedOnly.detail") {
                Toggle(L10n.t("settings.screenCapture.inkedOnly"), isOn: $attachScreenshotsOnlyWhenInked)
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .onChange(of: attachScreenshotsOnlyWhenInked) { _, _ in save() }
            }
            PickyHubSettingsRow(title: "settings.field.screenshotQuality") {
                PickyHubMenuPicker(
                    title: L10n.t("settings.field.screenshotQuality"),
                    selection: $screenshotQuality,
                    options: PickyScreenshotQuality.allCases.map { .init(value: $0, title: $0.displayName) }
                )
                .pickyHubSettingsMenuWidth()
                .onChange(of: screenshotQuality) { _, _ in save() }
            }
            PickyHubSettingsDetails(details: [
                "settings.field.attachScreenshotsOnlyWhenInked.note",
                "settings.field.screenshotQuality.note"
            ])
        }
    }

    // MARK: - Dispatch

    private var dispatchCard: some View {
        PickyHubSettingsCard("settings.dispatch.card.title", summary: "settings.mainAgent.summary.dispatch") {
            PickyDispatchModeChoiceView(selection: $armedPickleDispatchMode)
                .padding(PickyHubTheme.Spacing.rowHorizontal)
                .onChange(of: armedPickleDispatchMode) { _, _ in save() }
        }
    }

    // MARK: - Pi runtime

    @ViewBuilder
    private var runtimeRows: some View {
        PickyHubSettingsRow(
            title: "settings.field.piBinaryPath",
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            directoryField(
                L10n.t("settings.field.piBinaryPath.placeholder"),
                $piBinaryPathDraft,
                onPiBinaryPathChanged,
                commitRuntimeFields,
                choosePiBinaryFile
            )
        }
        PickyHubSettingsRow(
            titleText: Text(verbatim: "PI_CODING_AGENT_DIR"),
            controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
        ) {
            directoryField(
                L10n.t("settings.field.piCodingAgentDir.placeholder"),
                $piCodingAgentDirDraft,
                onPiCodingAgentDirChanged,
                commitRuntimeFields,
                choosePiCodingAgentDirectory
            )
        }
    }
}

/// Settings-side read of the daemon's fast mode support flag on model options.
enum PickyMainAgentFastModeAvailability {
    /// True only when the selected model is listed and reported unsupported. Automatic
    /// selection, an unlisted pattern, or a daemon that predates the flag stay enabled,
    /// because the daemon still applies fast mode only to supported models.
    static func isKnownUnsupported(modelPattern: String, options: [PickyMainAgentModelOption]) -> Bool {
        let pattern = modelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !pattern.isEmpty, let option = options.first(where: { $0.pattern == pattern }) else { return false }
        return option.fastModeSupported == false
    }
}
