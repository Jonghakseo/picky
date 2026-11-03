//
//  PickyHubGithubStyleDialog.swift
//  Picky
//
//  The editor of one GitHub response style ("대응 방식", docs/github-connector-plan.md 11.8), shown on the Hub's modal host like the
//  Google connect dialog. The Host keeps the styles and builds the message a Pickle gets; this dialog edits the name and the
//  instruction, and shows that message as the Host would send it: Picky's own header in muted text, then the instruction.
//
//  The message's header is a fixed example, since no pull request is meant here. Keyboard: Return saves (outside the instruction
//  field, where it starts a new line) and Esc closes.
//

import SwiftUI

struct PickyHubGithubStyleDialog: View {
    @ObservedObject var store: PickyGithubResponseStyleStore
    /// The style being edited; nil adds a new one.
    let styleID: String?
    let onClose: () -> Void

    @State private var name: String
    @State private var instruction: String
    @State private var makeDefault: Bool
    @State private var nameTouched = false
    @State private var instructionTouched = false
    /// The command the dialog is waiting on, saving, resetting, or deleting.
    @State private var waitingFor: String?
    @State private var failure: PickyGithubStyleFailure?
    @State private var isConfirmingDelete = false
    @FocusState private var focus: Field?

    private enum Field { case name, instruction }

    /// A state the render gallery starts the dialog in. Production starts clean.
    struct Seed {
        var name: String?
        var instruction: String?
        var makeDefault: Bool?
        /// The user has been in the fields, so an empty one is called out.
        var touched = false
        var failure: PickyGithubStyleFailure?
        var isConfirmingDelete = false
    }

    init(store: PickyGithubResponseStyleStore, styleID: String?, seed: Seed = Seed(), onClose: @escaping () -> Void) {
        self.store = store
        self.styleID = styleID
        self.onClose = onClose
        let style = styleID.flatMap { store.style(id: $0) }
        _name = State(initialValue: seed.name ?? style?.name ?? "")
        _instruction = State(initialValue: seed.instruction ?? style?.instruction ?? "")
        _makeDefault = State(initialValue: seed.makeDefault ?? style?.isDefault ?? false)
        _nameTouched = State(initialValue: seed.touched)
        _instructionTouched = State(initialValue: seed.touched)
        _failure = State(initialValue: seed.failure)
        _isConfirmingDelete = State(initialValue: seed.isConfirmingDelete)
    }

    private var style: PickyGithubResponseStyle? { styleID.flatMap { store.style(id: $0) } }
    private var isBuiltIn: Bool { style?.isBuiltIn == true }
    private var isWaiting: Bool { waitingFor != nil }

    private var problems: [PickyGithubStyleDraft.Problem] {
        PickyGithubStyleDraft.problems(
            name: name, instruction: instruction,
            otherNames: store.styles.filter { $0.id != styleID }.map(\.name)
        )
    }

    /// An empty field is called out only after the user has been in it; a length or a name that is taken, at once.
    private var shownProblems: [PickyGithubStyleDraft.Problem] {
        problems.filter { problem in
            switch problem {
            case .emptyName: nameTouched
            case .emptyInstruction: instructionTouched
            default: true
            }
        }
    }

    private var title: String {
        L10n.t(styleID == nil ? "hub.github.styles.edit.titleNew" : "hub.github.styles.edit.title")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(meta: isBuiltIn ? L10n.t("hub.github.styles.edit.builtIn") : nil, title: title, onClose: onClose)
            nameField.padding(.top, PickyHubTheme.Spacing.field)
            instructionField.padding(.top, PickyHubTheme.Spacing.field)
            defaultToggle.padding(.top, PickyHubTheme.Spacing.field)
            PickyHubGithubStylePreview(store: store, instruction: instruction)
                .padding(.top, PickyHubTheme.Spacing.field)
            if let failure {
                PickyHubInlineStatus(tone: .error, message: PickyGithubStyleDraft.message(for: failure))
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
            footer.padding(.top, PickyHubTheme.Spacing.field)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onAppear { focus = styleID == nil ? .name : .instruction }
        .onChange(of: store.lastResult) { _, result in
            guard let result, result.commandID == waitingFor else { return }
            waitingFor = nil
            switch result.outcome {
            case .saved, .deleted, .defaultSet:
                onClose()
            case .reset(let id):
                // The built-in is back to its default text, in the language the app shows: the fields show it.
                if let reloaded = store.style(id: id) {
                    name = reloaded.name
                    instruction = reloaded.instruction
                }
                failure = nil
            case .failed(let reason):
                failure = reason
                isConfirmingDelete = false
            }
        }
    }

    // MARK: Fields

    private func fieldLabel(_ key: String) -> some View {
        Text(L10n.t(key))
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
    }

    private func problemLine(_ kinds: [PickyGithubStyleDraft.Problem]) -> some View {
        Group {
            if let problem = shownProblems.first(where: kinds.contains) {
                Text(verbatim: PickyGithubStyleDraft.message(for: problem))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, PickyHubTheme.Spacing.related)
            }
        }
    }

    private var nameField: some View {
        let nameProblems: [PickyGithubStyleDraft.Problem] = [.emptyName, .nameTooLong, .nameTaken]
        return VStack(alignment: .leading, spacing: 6) {
            fieldLabel("hub.github.styles.edit.name")
            TextField("", text: $name)
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($focus, equals: .name)
                .accessibilityLabel(Text(L10n.t("hub.github.styles.edit.name")))
                .onChange(of: name) { _, _ in nameTouched = true; failure = nil }
                .onSubmit(save)
                .pickyHubInputChrome(isFocused: focus == .name, isInvalid: shownProblems.contains(where: nameProblems.contains))
            problemLine(nameProblems)
        }
    }

    private var instructionField: some View {
        let instructionProblems: [PickyGithubStyleDraft.Problem] = [.emptyInstruction, .instructionTooLong]
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                fieldLabel("hub.github.styles.edit.instruction")
                Spacer(minLength: 0)
                if style?.isEdited == true { resetButton }
            }
            TextEditor(text: $instruction)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineSpacing(3)
                .scrollContentBackground(.hidden)
                .focused($focus, equals: .instruction)
                .accessibilityLabel(Text(L10n.t("hub.github.styles.edit.instruction")))
                .onChange(of: instruction) { _, _ in instructionTouched = true; failure = nil }
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset - 5) // design-token-exception: TextEditor's NSTextView line fragment padding, so typed text lines up with the name field's
                .padding(.vertical, DS.Spacing.space2)
                .frame(minHeight: 96, maxHeight: 200)
                .pickyHubCard(
                    radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas,
                    border: shownProblems.contains(where: instructionProblems.contains) ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.border
                )
                .pickyHubFocusRing(isFocused: focus == .instruction, cornerRadius: PickyHubTheme.Radius.control)
            problemLine(instructionProblems)
        }
    }

    /// "기본값으로 되돌리기": a built-in the user changed goes back to the text Picky ships, and so does what is on screen.
    private var resetButton: some View {
        Button {
            guard let styleID else { return }
            failure = nil
            waitingFor = store.reset(styleID: styleID)
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "arrow.counterclockwise")
                    .pickyFont(size: 11, weight: .medium)
                    .accessibilityHidden(true)
                Text(L10n.t("hub.github.styles.edit.reset"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
            }
            .foregroundColor(PickyHubTheme.Colors.action)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .disabled(isWaiting)
    }

    /// Already the default: it stays checked, because the default changes by choosing another style as the default.
    private var defaultToggle: some View {
        let isAlreadyDefault = style?.isDefault == true
        return Toggle(isOn: $makeDefault) {
            Text(L10n.t("hub.github.styles.edit.makeDefault"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
        }
        .toggleStyle(PickyHubCheckboxToggleStyle())
        .disabled(isAlreadyDefault)
        .help(isAlreadyDefault ? L10n.t("hub.github.styles.edit.makeDefault.locked") : "")
    }

    // MARK: Footer

    @ViewBuilder private var footer: some View {
        if isConfirmingDelete {
            deleteConfirmation
        } else {
            HStack(spacing: 8) {
                if styleID != nil, !isBuiltIn {
                    PickyHubButton(title: L10n.t("hub.github.styles.edit.delete"), role: .danger, isEnabled: !isWaiting, titleIsLiteral: true) {
                        isConfirmingDelete = true
                    }
                }
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isWaiting, keyboardShortcut: .cancelAction, action: onClose)
                PickyHubButton(
                    title: "hub.github.styles.edit.save", role: .primary, isBusy: isWaiting && !isConfirmingDelete,
                    isEnabled: problems.isEmpty, keyboardShortcut: .defaultAction, action: save
                )
            }
        }
    }

    /// Asked in the dialog's own place, so what was typed stays where it is.
    private var deleteConfirmation: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(L10n.t("hub.github.styles.delete.title", name))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Text(deleteDetail)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isWaiting, keyboardShortcut: .cancelAction) {
                    isConfirmingDelete = false
                }
                PickyHubButton(title: L10n.t("hub.github.styles.edit.delete"), role: .danger, isBusy: isWaiting, titleIsLiteral: true) {
                    guard let styleID else { return }
                    failure = nil
                    waitingFor = store.delete(styleID: styleID)
                }
            }
        }
    }

    /// What follows from deleting: the PRs that chose it use the default style, and when this one is the default, the default goes back
    /// to "물어보고 대응" first.
    private var deleteDetail: String {
        guard style?.isDefault == true else { return L10n.t("hub.github.styles.delete.detail") }
        return L10n.t("hub.github.styles.delete.detail.default", store.style(id: "ask")?.name ?? "")
    }

    private func save() {
        guard problems.isEmpty, !isWaiting else {
            nameTouched = true
            instructionTouched = true
            return
        }
        failure = nil
        waitingFor = store.save(
            styleID: styleID,
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            instruction: instruction.trimmingCharacters(in: .whitespacesAndNewlines),
            makeDefault: makeDefault && style?.isDefault != true
        )
    }
}

// MARK: - Preview

/// "Pickle이 받는 메시지": the message a hand-off sends, in the two parts the Host builds. The header is Picky's (muted, as the Host
/// wrote it); under the divider is the user's instruction, as typed. The two are told apart by tone and the divider alone.
struct PickyHubGithubStylePreview: View {
    @ObservedObject var store: PickyGithubResponseStyleStore
    let instruction: String

    private var trimmed: String { instruction.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                    Text(L10n.t("hub.github.styles.preview.title"))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Spacer(minLength: 0)
                    if store.preview?.example == true {
                        Text(L10n.t("hub.github.styles.preview.example"))
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    }
                }
                if let context = store.preview?.context {
                    Text(verbatim: context)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // Nothing under the header until there is an instruction.
                if !trimmed.isEmpty {
                    if store.preview?.context != nil { Rectangle().fill(PickyHubTheme.Colors.border).frame(height: 1) }
                    Text(verbatim: trimmed)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(DS.Spacing.space3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
            .accessibilityElement(children: .combine)
            Text(L10n.t("hub.github.styles.preview.note"))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, PickyHubTheme.Spacing.related)
        }
        // The Host builds the header; asking again a moment after the last keystroke keeps it in step with the instruction.
        .task(id: trimmed) {
            let length = PickyGithubResponseStyleLimits.length(trimmed)
            guard length > 0, length <= PickyGithubResponseStyleLimits.instructionMax else { return }
            if store.preview != nil { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            store.requestPreview(instruction: trimmed)
        }
    }
}
