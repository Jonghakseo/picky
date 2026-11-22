//
//  PickyHubVirtualMeetingSheets.swift
//  Picky
//
//  The Hub's virtual meeting dialogs (docs/virtual-meeting-implementation.md 6.4): the start sheet that the meetings page's "가상 회의"
//  button opens, 상대 관리 with every persona in one list, the persona editor, and the delete confirmation. They only draw and report;
//  the page sends the commands. Layout and words follow the approved mockup
//  (.agents/skills/picky-swift-ui-mockup/references/virtual-meeting/VirtualMeetingMockup.swift, scenes 10 to 12 and 50 to 52), with
//  one addition: the first chip is Picky itself, which cannot be deleted, for a talk with no persona.
//

import SwiftUI

// MARK: - Start sheet

struct PickyHubVirtualMeetingStartSheet: View {
    @ObservedObject var draft: PickyHubVirtualMeetingStartDraft
    /// The personas to choose from, in the Host's order.
    let personas: [PickyMeetingPersona]
    var handsFreeAvailable = PickyHubVirtualMeetingPresentation.handsFreeAvailable
    let onManagePersonas: () -> Void
    let onCancel: () -> Void
    let onStart: (PickyHubVirtualMeetingPresentation.StartArguments) -> Void
    @FocusState private var focus: Field?

    private enum Field: Hashable { case agenda, description, name, context }

    private var arguments: PickyHubVirtualMeetingPresentation.StartArguments? {
        draft.arguments(personas: personas, handsFreeAvailable: handsFreeAvailable)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("hub.meetings.virtual.title"), onClose: onCancel)
            PickyHubVaultField(title: L10n.t("hub.meetings.virtual.sheet.agenda")) {
                PickyHubVirtualMeetingTextArea(
                    text: $draft.agenda, placeholder: L10n.t("hub.meetings.virtual.sheet.agenda.placeholder"), lines: 1...3,
                    accessibilityLabel: L10n.t("hub.meetings.virtual.sheet.agenda"), focus: $focus, field: .agenda)
                PickyHubVirtualMeetingLimitLine(text: draft.agenda, field: .agenda)
            }
            personaSection
            if draft.choice == .custom { customPersona }
            PickyHubVaultField(title: L10n.t("hub.meetings.virtual.sheet.context"), hint: L10n.t("hub.meetings.virtual.sheet.context.hint")) {
                PickyHubVirtualMeetingTextArea(
                    text: $draft.context, placeholder: L10n.t("hub.meetings.virtual.sheet.context.placeholder"), lines: 2...6,
                    accessibilityLabel: L10n.t("hub.meetings.virtual.sheet.context"), focus: $focus, field: .context)
                PickyHubVirtualMeetingLimitLine(text: draft.context, field: .context)
            }
            PickyHubVaultField(
                title: L10n.t("hub.meetings.virtual.sheet.mode"),
                hint: PickyHubVirtualMeetingPresentation.modeHint(draft.mode, handsFreeAvailable: handsFreeAvailable)
            ) {
                PickyHubVaultSegmentedControl(
                    options: [
                        .init(value: PickyMeetingTalkMode.pushToTalk, title: PickyHubVirtualMeetingPresentation.modeName(.pushToTalk)),
                        // A Mac before macOS 26 cannot hear the end of speech by itself: hands-free is drawn off, VoiceOver says it is
                        // unavailable, and the hint says why.
                        .init(
                            value: PickyMeetingTalkMode.handsFree, title: PickyHubVirtualMeetingPresentation.modeName(.handsFree),
                            isEnabled: handsFreeAvailable),
                    ],
                    selection: Binding(get: { draft.mode }, set: { if $0 == .pushToTalk || handsFreeAvailable { draft.mode = $0 } }),
                    accessibilityLabel: L10n.t("hub.meetings.virtual.sheet.mode")
                )
            }
            if let failure = draft.failure {
                PickyHubInlineStatus(tone: .error, message: failure)
            }
            footer
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onAppear { focus = .agenda }
        .onChange(of: personas) { _, personas in draft.reconcile(with: personas) }
    }

    private var personaSection: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            // The link keeps its full-height hit area without making the heading taller than the other fields' titles, and its
            // words line up with the fields' right edge.
            Text(l10n: "hub.meetings.virtual.sheet.persona")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .trailing) {
                    // Off while the start is on its way: the sheet would not be there to close once it went through.
                    PickyHubTextLink(title: "hub.meetings.virtual.sheet.managePersonas", action: onManagePersonas)
                        .disabled(draft.isStarting)
                        .opacity(draft.isStarting ? PickyHubTheme.Control.disabledOpacity : 1)
                        .offset(x: DS.Spacing.space1)
                }
            PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubPersonaChip(title: PickyMeetingPersonaLimits.noPersonaName, isSelected: draft.choice == .picky) { draft.choice = .picky }
                ForEach(personas) { persona in
                    PickyHubPersonaChip(title: persona.name, isSelected: draft.choice == .saved(persona.id)) { draft.choice = .saved(persona.id) }
                }
                PickyHubPersonaChip(
                    title: L10n.t("hub.meetings.virtual.sheet.custom"), accessibilityTitle: L10n.t("hub.meetings.virtual.sheet.custom.accessibility"),
                    isSelected: draft.choice == .custom
                ) {
                    draft.choice = .custom
                    focus = .description
                }
            }
            if let line = PickyHubVirtualMeetingPresentation.choiceLine(draft.choice, personas: personas) {
                Text(verbatim: line)
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// "직접 만들기": the persona's description, and its name when it is to be kept in the list. A full list keeps no more: the box is
    /// off and the line under it says why.
    private var customPersona: some View {
        let limitLine = PickyHubVirtualMeetingPresentation.personaLimitLine(personas)
        let saves = draft.savesCustom && limitLine == nil
        return customPersonaFields(limitLine: limitLine, saves: saves)
    }

    private func customPersonaFields(limitLine: String?, saves: Bool) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubVaultField(title: L10n.t("hub.meetings.virtual.persona.description"), hint: L10n.t("hub.meetings.virtual.persona.description.hint")) {
                PickyHubVirtualMeetingTextArea(
                    text: $draft.customDescription, placeholder: "", lines: 3...6,
                    accessibilityLabel: L10n.t("hub.meetings.virtual.persona.description"), focus: $focus, field: .description)
                PickyHubVirtualMeetingLimitLine(text: draft.customDescription, field: .personaDescription)
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                HStack(spacing: PickyHubTheme.Spacing.field) {
                    Toggle(isOn: Binding(get: { saves }, set: { draft.savesCustom = $0 })) {
                        Text(l10n: "hub.meetings.virtual.sheet.savePersona")
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    }
                    .toggleStyle(.pickyCheckbox(.hub))
                    .fixedSize()
                    .disabled(limitLine != nil)
                    .opacity(limitLine == nil ? 1 : PickyHubTheme.Control.disabledOpacity)
                    PickyHubVaultTextField(
                        text: $draft.customName, placeholder: L10n.t("hub.meetings.virtual.persona.name"),
                        accessibilityLabel: L10n.t("hub.meetings.virtual.persona.name"))
                        .disabled(!saves)
                        .opacity(saves ? 1 : PickyHubTheme.Control.disabledOpacity)
                }
                if let limitLine {
                    PickyHubVirtualMeetingReasonLine(text: limitLine)
                } else if saves {
                    PickyHubVirtualMeetingLimitLine(text: draft.customName, field: .personaName)
                }
            }
        }
    }

    private var footer: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Text(l10n: "hub.meetings.virtual.sheet.footnote")
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                .fixedSize()
            PickyHubButton(
                title: "hub.meetings.virtual.sheet.start", role: .primary, isBusy: draft.isStarting,
                isEnabled: arguments != nil && !draft.isStarting, keyboardShortcut: .defaultAction
            ) {
                if let arguments, !draft.isStarting { onStart(arguments) }
            }
            .fixedSize()
        }
    }
}

/// A chip of the start sheet, with the face of `PickyHubPluginCategoryChip`. Its title is a persona's own name, shown as written.
/// A rounded rectangle as in the mockup rather than the plugin chip's capsule.
struct PickyHubPersonaChip: View {
    let title: String
    /// What VoiceOver reads when the title has a sign in it ("+ 직접 만들기" is read "직접 만들기").
    var accessibilityTitle: String?
    let isSelected: Bool
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
        Button(action: action) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(isSelected ? PickyHubTheme.Colors.textOnAction : (isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary))
                .lineLimit(1)
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .background(shape.fill(isSelected ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.canvas))
                .overlay(shape.strokeBorder(isSelected || isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1))
                .contentShape(shape)
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityLabel(Text(verbatim: accessibilityTitle ?? title))
    }
}

/// The line under a box that holds more than the Host takes: the reason its dialog's button is off. Nothing while it fits.
struct PickyHubVirtualMeetingLimitLine: View {
    let text: String
    let field: PickyHubVirtualMeetingPresentation.LimitedField

    var body: some View {
        if let reason = PickyHubVirtualMeetingPresentation.tooLong(text, field) {
            PickyHubVirtualMeetingReasonLine(text: reason)
        }
    }
}

/// One line saying why a control of the virtual meeting dialogs is off.
struct PickyHubVirtualMeetingReasonLine: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.danger)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A text box of the virtual meeting dialogs: grows with what is written, in the Hub's input chrome.
struct PickyHubVirtualMeetingTextArea<Field: Hashable>: View {
    @Binding var text: String
    let placeholder: String
    let lines: ClosedRange<Int>
    let accessibilityLabel: String
    var focus: FocusState<Field?>.Binding
    let field: Field

    var body: some View {
        // The prompt carries its own color: the field's text color would otherwise draw it like typed words.
        TextField("", text: $text, prompt: Text(verbatim: placeholder).foregroundColor(PickyHubTheme.Colors.textTertiary), axis: .vertical)
            .lineLimit(lines)
            .textFieldStyle(.plain)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused(focus, equals: field)
            .accessibilityLabel(Text(verbatim: accessibilityLabel))
            .pickyHubInputChrome(isFocused: focus.wrappedValue == field, isMultiline: lines.lowerBound > 1)
    }
}

// MARK: - 상대 관리

/// Every persona in one list. The ones the list started with are the user's like any other: each row edits or deletes.
struct PickyHubMeetingPersonaManagerSheet: View {
    let personas: [PickyMeetingPersona]
    /// Why the last delete, or a save answered after its editor closed, failed.
    var failure: String?
    let onEdit: (PickyMeetingPersona) -> Void
    let onDelete: (PickyMeetingPersona) -> Void
    let onAdd: () -> Void
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("hub.meetings.virtual.personas.title"), onClose: onClose)
            if personas.isEmpty {
                Text(l10n: "hub.meetings.virtual.personas.empty")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                list
            }
            if let failure {
                PickyHubInlineStatus(tone: .error, message: failure)
            }
            if let limitLine = PickyHubVirtualMeetingPresentation.personaLimitLine(personas) {
                PickyHubVirtualMeetingReasonLine(text: limitLine)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(
                    title: "hub.meetings.virtual.personas.add", role: .secondary, systemImage: "plus",
                    isEnabled: !PickyHubVirtualMeetingPresentation.personaLimitReached(personas), action: onAdd)
                    .fixedSize()
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .primary, keyboardShortcut: .defaultAction, action: onClose)
                    .fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private var list: some View {
        VStack(spacing: 0) {
            ForEach(Array(personas.enumerated()), id: \.element.id) { index, persona in
                VStack(spacing: 0) {
                    HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
                        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                            Text(verbatim: persona.name)
                                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                                .lineLimit(1)
                            if let line = PickyHubVirtualMeetingPresentation.personaLine(description: persona.description) {
                                Text(verbatim: line)
                                    .pickyFont(size: PickyHubTheme.Typography.caption)
                                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: PickyHubTheme.Spacing.related)
                        PickyHubButton(title: "hub.meetings.virtual.personas.edit", role: .secondary) { onEdit(persona) }
                            .fixedSize()
                            .accessibilityLabel(Text(verbatim: L10n.t("hub.meetings.virtual.personas.edit.named", persona.name)))
                        PickyHubInboxQuietIconButton(title: L10n.t("hub.meetings.virtual.personas.delete.named", persona.name), systemImage: "trash") {
                            onDelete(persona)
                        }
                    }
                    .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                    .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
                    if index < personas.count - 1 { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
                }
            }
        }
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
    }
}

// MARK: - Persona editor

/// Writing a persona: a new one, or a change to one in the list. The start sheet's "직접 만들기" asks for the description only; this
/// has everything, down to who opens the talk and what the feedback looks at.
struct PickyHubMeetingPersonaEditorSheet: View {
    /// The persona being changed; nil writes a new one.
    let persona: PickyMeetingPersona?
    let onCancel: () -> Void
    /// Saves; answers whether the Host took it, so the sheet stays open when not.
    let onSave: (PickyMeetingPersonaInput) async -> Bool
    /// Asks to delete the persona being changed.
    var onDelete: (() -> Void)?

    @State private var name: String
    @State private var description: String
    @State private var opens: PickyMeetingPersonaOpens
    @State private var feedback: String
    @State private var isSaving = false
    @State private var failed = false
    @FocusState private var focus: Field?

    private enum Field: Hashable { case name, description, feedback }

    init(
        persona: PickyMeetingPersona?, onCancel: @escaping () -> Void, onSave: @escaping (PickyMeetingPersonaInput) async -> Bool,
        onDelete: (() -> Void)? = nil
    ) {
        self.persona = persona
        self.onCancel = onCancel
        self.onSave = onSave
        self.onDelete = onDelete
        _name = State(initialValue: persona?.name ?? "")
        _description = State(initialValue: persona?.description ?? "")
        _opens = State(initialValue: persona?.opens ?? .persona)
        _feedback = State(initialValue: persona?.feedback ?? "")
    }

    private var input: PickyMeetingPersonaInput? {
        PickyHubVirtualMeetingPresentation.personaInput(name: name, description: description, opens: opens, feedback: feedback)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t(persona == nil ? "hub.meetings.virtual.persona.new.title" : "hub.meetings.virtual.persona.edit.title"), onClose: onCancel)
            PickyHubVaultField(title: L10n.t("hub.meetings.virtual.persona.name")) {
                PickyHubVirtualMeetingTextArea(
                    text: $name, placeholder: "", lines: 1...1, accessibilityLabel: L10n.t("hub.meetings.virtual.persona.name"), focus: $focus, field: .name)
                PickyHubVirtualMeetingLimitLine(text: name, field: .personaName)
            }
            PickyHubVaultField(title: L10n.t("hub.meetings.virtual.persona.description"), hint: L10n.t("hub.meetings.virtual.persona.description.hint")) {
                PickyHubVirtualMeetingTextArea(
                    text: $description, placeholder: "", lines: 3...8,
                    accessibilityLabel: L10n.t("hub.meetings.virtual.persona.description"), focus: $focus, field: .description)
                PickyHubVirtualMeetingLimitLine(text: description, field: .personaDescription)
            }
            PickyHubVaultField(title: L10n.t("hub.meetings.virtual.persona.opens"), hint: L10n.t("hub.meetings.virtual.persona.opens.hint")) {
                PickyHubVaultSegmentedControl(
                    options: [
                        .init(value: PickyMeetingPersonaOpens.persona, title: L10n.t("hub.meetings.virtual.persona.opens.persona")),
                        .init(value: PickyMeetingPersonaOpens.me, title: L10n.t("hub.meetings.virtual.persona.opens.me")),
                    ],
                    selection: $opens, accessibilityLabel: L10n.t("hub.meetings.virtual.persona.opens"))
            }
            PickyHubVaultField(title: L10n.t("hub.meetings.virtual.persona.feedback"), hint: L10n.t("hub.meetings.virtual.persona.feedback.hint")) {
                PickyHubVirtualMeetingTextArea(
                    text: $feedback, placeholder: "", lines: 2...6,
                    accessibilityLabel: L10n.t("hub.meetings.virtual.persona.feedback"), focus: $focus, field: .feedback)
                PickyHubVirtualMeetingLimitLine(text: feedback, field: .personaFeedback)
            }
            if failed {
                PickyHubInlineStatus(tone: .error, message: L10n.t("hub.meetings.virtual.persona.saveFailed"))
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if let onDelete {
                    PickyHubButton(title: "hub.meetings.virtual.persona.delete", role: .danger, isEnabled: !isSaving, action: onDelete)
                        .fixedSize()
                }
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                    .fixedSize()
                PickyHubButton(title: "hub.meetings.virtual.persona.save", role: .primary, isBusy: isSaving, isEnabled: input != nil && !isSaving, keyboardShortcut: .defaultAction, action: save)
                    .fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onAppear { focus = persona == nil ? .name : .description }
    }

    private func save() {
        guard let input, !isSaving else { return }
        isSaving = true
        failed = false
        Task { @MainActor in
            let saved = await onSave(input)
            isSaving = false
            if !saved { failed = true }
        }
    }
}

/// "'깐깐한 CFO' 상대를 삭제할까요?": the meetings already held with the persona keep it.
struct PickyHubMeetingPersonaDeleteDialog: View {
    let persona: PickyMeetingPersona
    var isBusy = false
    let onCancel: () -> Void
    let onConfirm: () -> Void

    var body: some View {
        PickyHubConfirmDialog(
            title: L10n.t("hub.meetings.virtual.persona.delete.confirm.title", persona.name),
            message: L10n.t("hub.meetings.virtual.persona.delete.confirm.message"),
            confirmTitle: "hub.meetings.virtual.persona.delete",
            isBusy: isBusy,
            onCancel: onCancel,
            onConfirm: onConfirm
        )
    }
}
