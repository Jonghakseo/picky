//
//  PickyMainAgentNameEditor.swift
//  Picky
//
//  The one place a user types a main-agent name. The Hub onboarding card and
//  Hub settings both host this editor, so there is a single draft, validation,
//  and save path. The shared identity store only ever sees a finished save;
//  keystrokes stay in this view's own model.
//

import AppKit
import Combine
import SwiftUI

/// Draft ownership for one name editor.
///
/// Rules this model protects:
/// - Typing never writes to the shared store. Only `save()` does.
/// - Every user edit, cancel, and reset bumps `revision`. A save that finishes
///   after a newer edit must not rewrite the field or claim success for text
///   the user has not saved.
/// - A name saved elsewhere replaces the field only while the user has not
///   edited it. An edit in progress wins, and the user's later save wins.
@MainActor
final class PickyMainAgentNameEditorModel: ObservableObject {
    struct Failure: Equatable {
        let message: String
        let detail: String?

        var combinedMessage: String {
            guard let detail, !detail.isEmpty else { return message }
            return "\(message) \(detail)"
        }
    }

    @Published var draft: String {
        didSet { draftDidChange(from: oldValue) }
    }
    @Published private(set) var isSaving = false
    @Published private(set) var failure: Failure?
    /// True after this editor saved a name and until the user edits again.
    @Published private(set) var didSave = false

    private let identity: PickyMainAgentIdentityStore
    private var revision = 0
    /// The durable name the field was last aligned with.
    private var adoptedName: String
    private var isApplyingProgrammaticDraft = false
    private var nameSubscription: AnyCancellable?

    /// `initialDraft` lets renders and tests open the editor mid-edit.
    init(identity: PickyMainAgentIdentityStore, initialDraft: String? = nil) {
        self.identity = identity
        adoptedName = identity.displayName
        draft = initialDraft ?? identity.displayName
        nameSubscription = identity.$displayName
            .removeDuplicates()
            .dropFirst()
            .sink { [weak self] name in self?.adopt(durableName: name) }
    }

    // MARK: - Derived state

    var normalizedDraft: String? {
        try? PickyMainAgentNamePolicy.normalize(draft)
    }

    var validationError: PickyMainAgentNamePolicy.ValidationError? {
        do {
            _ = try PickyMainAgentNamePolicy.normalize(draft)
            return nil
        } catch let error as PickyMainAgentNamePolicy.ValidationError {
            return error
        } catch {
            return nil
        }
    }

    /// Whether the field differs from the durable name.
    var isDirty: Bool { draft != identity.displayName }

    /// An untouched field never shows a validation error.
    var visibleValidationMessage: String? {
        isDirty ? validationError?.errorDescription : nil
    }

    /// An unchanged name is not saved again, except to finish onboarding.
    var canSave: Bool {
        guard identity.canEdit, !isSaving, let normalized = normalizedDraft else { return false }
        return normalized != identity.displayName || identity.needsNameSetup
    }

    var canResetToDefault: Bool {
        identity.canEdit && !isSaving && identity.displayName != PickyMainAgentNamePolicy.defaultName
    }

    // MARK: - Actions

    func save() async {
        guard canSave, let normalized = normalizedDraft else { return }
        let savedRevision = revision
        isSaving = true
        failure = nil
        didSave = false
        defer { isSaving = false }
        do {
            try await identity.save(name: normalized)
            // The user kept typing, cancelled, or reset while the write was in
            // flight. Their newer draft owns the field; do not report success for it.
            guard revision == savedRevision else { return }
            applyProgrammaticDraft(identity.displayName)
            didSave = true
        } catch {
            guard revision == savedRevision else { return }
            failure = Self.failure(for: error)
        }
    }

    /// Saves the default name directly. Used by "Start with Picky" and
    /// "Reset to Picky", which are explicit commits rather than draft edits.
    func saveDefaultName() async {
        guard identity.canEdit, !isSaving else { return }
        draft = PickyMainAgentNamePolicy.defaultName
        await save()
    }

    /// Discards the unsaved draft. A save already in flight is not undone.
    func cancel() {
        revision &+= 1
        applyProgrammaticDraft(identity.displayName)
        failure = nil
        didSave = false
    }

    // MARK: - Private

    private func draftDidChange(from oldValue: String) {
        guard !isApplyingProgrammaticDraft, draft != oldValue else { return }
        revision &+= 1
        failure = nil
        didSave = false
    }

    private func applyProgrammaticDraft(_ value: String) {
        isApplyingProgrammaticDraft = true
        draft = value
        isApplyingProgrammaticDraft = false
    }

    private func adopt(durableName name: String) {
        let userHasNotEdited = draft == adoptedName
        adoptedName = name
        if userHasNotEdited { applyProgrammaticDraft(name) }
    }

    private static func failure(for error: Error) -> Failure {
        if let validation = error as? PickyMainAgentNamePolicy.ValidationError {
            return Failure(message: validation.errorDescription ?? L10n.t("mainAgent.name.saveFailed"), detail: nil)
        }
        let message = L10n.t("mainAgent.name.saveFailed")
        // The generic line plus the real cause, e.g. a working folder that no
        // longer exists. Skip a cause that only repeats the generic line.
        let detail = error.localizedDescription
        return Failure(message: message, detail: detail.isEmpty || detail == message ? nil : detail)
    }
}

/// Name field with its commit actions and a single status line.
struct PickyMainAgentNameEditor: View {
    enum Style {
        /// Hub settings: Save, Cancel when edited, Reset to Picky.
        case settings
        /// Dashboard first run: title, help, "Use this name" and "Start with Picky".
        case onboarding
    }

    let style: Style
    @ObservedObject private var identity: PickyMainAgentIdentityStore
    @StateObject private var model: PickyMainAgentNameEditorModel
    @FocusState private var isFieldFocused: Bool

    init(identity: PickyMainAgentIdentityStore, style: Style, initialDraft: String? = nil) {
        self.style = style
        _identity = ObservedObject(wrappedValue: identity)
        _model = StateObject(wrappedValue: PickyMainAgentNameEditorModel(identity: identity, initialDraft: initialDraft))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            if style == .onboarding {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Text("mainAgent.name.onboarding.title")
                        .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                        .tracking(-0.4)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    Text("mainAgent.name.help")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
            }

            // An unreadable settings file switches editing off; a read-only
            // store (no settings file at all) just shows the name.
            if identity.loadError == nil {
                field
                status
            } else {
                unavailable
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Field and actions

    private var field: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
                nameField
                actions
                Spacer(minLength: 0)
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                nameField
                HStack(spacing: PickyHubTheme.Spacing.related) { actions }
            }
        }
    }

    private var nameField: some View {
        // Leave composition with the field editor and never clamp marked text
        // to the length limit. Validation runs on the complete draft.
        TextField(L10n.t("mainAgent.name.field"), text: $model.draft)
            .textFieldStyle(.roundedBorder)
            .focused($isFieldFocused)
            .disabled(!identity.canEdit)
            .frame(minWidth: 160, maxWidth: PickyHubTheme.Control.maximumFieldWidth)
            .onSubmit {
                guard !hasMarkedText else { return }
                Task { await model.save() }
            }
            .onExitCommand {
                guard !hasMarkedText else { return }
                model.cancel()
            }
            .accessibilityLabel(Text("mainAgent.name.field"))
    }

    private var hasMarkedText: Bool {
        (NSApp.keyWindow?.firstResponder as? NSTextView)?.hasMarkedText() == true
    }

    @ViewBuilder
    private var actions: some View {
        switch style {
        case .onboarding:
            PickyHubButton(
                title: "mainAgent.name.onboarding.confirm",
                role: .primary,
                isBusy: model.isSaving,
                isEnabled: model.canSave
            ) { Task { await model.save() } }
            PickyHubButton(
                title: "mainAgent.name.onboarding.default",
                role: .secondary,
                isEnabled: identity.canEdit && !model.isSaving
            ) { Task { await model.saveDefaultName() } }
        case .settings:
            PickyHubButton(
                title: "common.save",
                role: .primary,
                isBusy: model.isSaving,
                isEnabled: model.canSave
            ) { Task { await model.save() } }
            if model.isDirty {
                PickyHubButton(
                    title: "common.cancel",
                    role: .secondary,
                    isEnabled: identity.canEdit
                ) { model.cancel() }
            }
            if model.canResetToDefault {
                PickyHubTextLink(title: "mainAgent.name.reset") {
                    Task { await model.saveDefaultName() }
                }
            }
        }
    }

    // MARK: - Status

    /// One line beside the field. Priority: input problem, failed save,
    /// failed apply, then the result of the save this editor just made.
    @ViewBuilder
    private var status: some View {
        if let message = model.visibleValidationMessage {
            PickyHubInlineStatus(tone: .error, message: message)
        } else if let failure = model.failure {
            PickyHubInlineStatus(tone: .error, message: failure.combinedMessage)
        } else if case .failed = identity.syncState {
            PickyHubInlineStatus(
                tone: .warning,
                message: L10n.t("mainAgent.name.syncFailed"),
                actionTitle: "hub.common.retry",
                action: { identity.retrySync() }
            )
        } else if model.didSave {
            if identity.syncState == .synchronized {
                PickyHubInlineStatus(tone: .success, message: L10n.t("mainAgent.name.saved"))
            } else {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("mainAgent.name.syncPending"))
            }
        }
    }

    /// Settings could not be read, so the file is left alone and editing is off.
    private var unavailable: some View {
        PickyHubInlineStatus(
            tone: .error,
            message: L10n.t("mainAgent.name.loadFailed"),
            actionTitle: "hub.common.retry",
            action: { identity.reload() }
        )
    }
}

extension PickyMainAgentIdentityStore {
    /// Read-only, in-memory stand-in for UI built without an app-owned store
    /// (unit tests, offscreen renders, call sites that were not handed one).
    /// It never opens the user's settings file or observes saves. The app
    /// injects the real, writable store explicitly.
    static func readOnlyFallbackForLeafViews() -> PickyMainAgentIdentityStore {
        PickyMainAgentIdentityStore(initialSettings: .defaults(seedDefaultWorkspace: false))
    }
}
