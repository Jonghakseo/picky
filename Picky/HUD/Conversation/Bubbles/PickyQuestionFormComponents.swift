//
//  PickyQuestionFormComponents.swift
//  Picky
//
//  Question form pieces shared by the Pickle question bubble and the main
//  Picky question panel, so both surfaces show one selection grammar:
//  circle = pick one, square = pick any, "Type your own" opens inline,
//  two or more questions advance one step at a time.
//

import SwiftUI

enum PickyQuestionSelectionKind {
    case radio, checkbox
}

enum PickyQuestionMarkdown {
    /// Inline-only markdown: question copy is a label, so block syntax is dropped.
    static func text(_ source: String) -> Text {
        let inlineOnly = source
            .replacingOccurrences(of: "```", with: "")
            .replacingOccurrences(of: #"(?m)^#{1,6}\s+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?m)^>\s?"#, with: "", options: .regularExpression)
        return Text(PickyBubbleMarkdown.attributedText(for: inlineOnly))
    }
}

/// Component metrics for the shared question form. Values below the 4pt
/// spacing grid are optical adjustments around 14pt indicators and 12pt text.
enum PickyQuestionFormMetrics {
    static let indicatorSide: CGFloat = 14
    /// Corner of the keycap hint and the checkbox indicator.
    static let smallCornerRadius: CGFloat = 4
    static let keycapVerticalPadding: CGFloat = 1
    /// Aligns the indicator with the first line of the option label.
    static let indicatorTopNudge: CGFloat = 1
    /// Places an option's accessory under its label: indicator plus row gap.
    static let optionAccessoryIndent: CGFloat = indicatorSide + DS.Spacing.space2
    static let optionRowVerticalPadding: CGFloat = 6
    static let buttonVerticalPadding: CGFloat = 5
    static let chipHorizontalPadding: CGFloat = 6
    static let answerChipVerticalPadding: CGFloat = 2
    /// Aligns collapsed question content with the header title after its icon.
    static let collapsedContentIndent: CGFloat = 18
}

struct PickyQuestionKeycap: View {
    let text: String

    var body: some View {
        Text(text)
            .font(PickyHUDTypography.minimumMonospacedMedium)
            .foregroundStyle(DS.Colors.textTertiary)
            .padding(.horizontal, DS.Spacing.space1)
            .padding(.vertical, PickyQuestionFormMetrics.keycapVerticalPadding)
            .overlay(
                RoundedRectangle(cornerRadius: PickyQuestionFormMetrics.smallCornerRadius, style: .continuous)
                    .stroke(DS.Colors.borderSubtle, lineWidth: 0.5)
            )
            .accessibilityHidden(true)
    }
}

struct PickyQuestionSelectionIndicator: View {
    let kind: PickyQuestionSelectionKind
    let selected: Bool

    var body: some View {
        ZStack {
            switch kind {
            case .radio:
                Circle().fill(selected ? DS.Colors.accent : DS.Colors.surface1)
                Circle().strokeBorder(selected ? DS.Colors.accent : DS.Colors.borderStrong, lineWidth: 1.5)
                if selected {
                    Circle().fill(DS.Colors.textOnAccent).frame(width: 5, height: 5)
                }
            case .checkbox:
                RoundedRectangle(cornerRadius: PickyQuestionFormMetrics.smallCornerRadius, style: .continuous)
                    .fill(selected ? DS.Colors.accent : DS.Colors.surface1)
                RoundedRectangle(cornerRadius: PickyQuestionFormMetrics.smallCornerRadius, style: .continuous)
                    .strokeBorder(selected ? DS.Colors.accent : DS.Colors.borderStrong, lineWidth: 1.5)
                if selected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 8, weight: .heavy)) // design-token-exception: optical checkmark inside the 14pt checkbox indicator.
                        .foregroundStyle(DS.Colors.textOnAccent)
                }
            }
        }
        .frame(width: PickyQuestionFormMetrics.indicatorSide, height: PickyQuestionFormMetrics.indicatorSide)
        .accessibilityHidden(true)
    }
}

/// One selectable option. `accessory` renders under the label inside the same
/// row (used by "Type your own" for its text field).
struct PickyQuestionOptionRow<Accessory: View>: View {
    let kind: PickyQuestionSelectionKind
    let label: String
    var description: String? = nil
    let selected: Bool
    var muted = false
    var keyHint: String? = nil
    var showsKeyHint = true
    let rowFill: Color
    let action: () -> Void
    @ViewBuilder var accessory: () -> Accessory

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(action: action) {
                HStack(alignment: .top, spacing: 8) {
                    PickyQuestionSelectionIndicator(kind: kind, selected: selected)
                        .padding(.top, PickyQuestionFormMetrics.indicatorTopNudge)
                    VStack(alignment: .leading, spacing: 1) {
                        PickyQuestionMarkdown.text(label)
                            .font(PickyHUDTypography.supportingMedium)
                            .foregroundColor(muted && !selected ? DS.Colors.textSecondary : DS.Colors.textPrimary)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                        if let description, !description.isEmpty {
                            PickyQuestionMarkdown.text(description)
                                .font(PickyHUDTypography.status)
                                .foregroundColor(DS.Colors.textSecondary)
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: 0)
                    if let keyHint {
                        // Keep the option's wrapping and hit area stable while a click acquires focus.
                        PickyQuestionKeycap(text: keyHint)
                            .opacity(showsKeyHint ? 1 : 0)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(PickyBubbleMarkdown.displayString(for: label))
            .accessibilityValue(selected ? L10n.t("common.selected") : L10n.t("common.notSelected"))
            .accessibilityAddTraits(selected ? .isSelected : [])
            accessory()
                .padding(.leading, PickyQuestionFormMetrics.optionAccessoryIndent)
        }
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, PickyQuestionFormMetrics.optionRowVerticalPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                .fill(selected ? DS.Colors.accentSubtle : rowFill)
        )
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                .strokeBorder(selected ? DS.Colors.accent.opacity(0.7) : DS.Colors.borderSubtle, lineWidth: selected ? 1 : 0.5)
        )
        .hoverAffordance()
    }
}

extension PickyQuestionOptionRow where Accessory == EmptyView {
    init(
        kind: PickyQuestionSelectionKind,
        label: String,
        description: String? = nil,
        selected: Bool,
        muted: Bool = false,
        keyHint: String? = nil,
        showsKeyHint: Bool = true,
        rowFill: Color,
        action: @escaping () -> Void
    ) {
        self.init(kind: kind, label: label, description: description, selected: selected, muted: muted,
                  keyHint: keyHint, showsKeyHint: showsKeyHint, rowFill: rowFill,
                  action: action, accessory: { EmptyView() })
    }
}

struct PickyQuestionStepProgress: View {
    let current: Int
    let total: Int

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<total, id: \.self) { step in
                Capsule()
                    .fill(color(for: step))
                    .frame(height: 3)
            }
        }
        .accessibilityElement()
        .accessibilityLabel(L10n.t("hud.question.step", current + 1, total))
    }

    private func color(for step: Int) -> Color {
        if step < current { return DS.Colors.accent }
        if step == current { return DS.Colors.accent.opacity(0.45) }
        return DS.Colors.borderSubtle
    }
}

/// Wraps previous-answer chips onto as many lines as the width allows.
struct PickyQuestionChipFlowLayout: Layout {
    var spacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map { $0.width }.max() ?? 0
        let height = rows.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(0, rows.count - 1))
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for (index, size) in row.items {
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row { var items: [(Int, CGSize)] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = [Row()]
        for (index, subview) in subviews.enumerated() {
            var size = subview.sizeThatFits(.unspecified)
            size.width = min(size.width, width)
            if !rows[rows.count - 1].items.isEmpty, rows[rows.count - 1].width + spacing + size.width > width {
                rows.append(Row())
            }
            var row = rows[rows.count - 1]
            row.width += (row.items.isEmpty ? 0 : spacing) + size.width
            row.height = max(row.height, size.height)
            row.items.append((index, size))
            rows[rows.count - 1] = row
        }
        return rows.filter { !$0.items.isEmpty }
    }
}

struct PickyQuestionPrimaryButtonStyle: ButtonStyle {
    var isBusy = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) {
            if isBusy {
                ProgressView()
                    .controlSize(.mini)
                    .accessibilityHidden(true)
            }
            configuration.label
        }
        .font(PickyHUDTypography.supportingSemibold)
        .foregroundStyle(isEnabled ? DS.Colors.textOnAccent : DS.Colors.disabledText)
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, PickyQuestionFormMetrics.buttonVerticalPadding)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                .fill(backgroundColor(isPressed: configuration.isPressed))
        )
        .opacity(isEnabled && configuration.isPressed ? 0.88 : 1)
        .onHover { isHovered = isEnabled && $0 }
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.fast), value: isHovered)
    }

    private func backgroundColor(isPressed: Bool) -> Color {
        guard isEnabled else { return DS.Colors.disabledBackground }
        return isPressed || isHovered ? DS.Colors.accentHover : DS.Colors.accent
    }
}

struct PickyQuestionSecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(PickyHUDTypography.supportingMedium)
            .foregroundStyle(DS.Colors.textPrimary)
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, PickyQuestionFormMetrics.buttonVerticalPadding)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                    .fill(configuration.isPressed ? DS.Colors.surface3 : DS.Colors.surface1)
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                    .strokeBorder(DS.Colors.borderStrong, lineWidth: 0.5)
            )
            .hoverAffordance()
    }
}

struct PickyQuestionGhostButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(PickyHUDTypography.supportingMedium)
            .foregroundStyle(DS.Colors.textSecondary)
            .padding(.horizontal, PickyQuestionFormMetrics.chipHorizontalPadding)
            .padding(.vertical, PickyQuestionFormMetrics.buttonVerticalPadding)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.7 : 1)
            .hoverAffordance()
    }
}

/// Question body for `askUserQuestion`: step progress, previous-answer chips and
/// the current question (or every question, when there is only one).
struct PickyAskUserQuestionFormBody: View {
    let questions: [PickyExtensionUiQuestion]
    @Binding var form: PickyAskUserQuestionFormState
    @Binding var stepper: PickyAskUserQuestionStepper
    /// Number-key hints are shown only while the surface receives key presses.
    var showsKeyHints: Bool
    var rowFill: Color
    /// A single question whose prompt already serves as the card title.
    var hidesSinglePrompt = false
    var onSubmitText: () -> Void = {}
    /// Reports whether one of the form's text fields has focus, so the host's
    /// keyboard shortcuts leave typing alone.
    var onEditingTextChange: (Bool) -> Void = { _ in }
    @FocusState private var focusedFieldKey: String?

    private var usesSteps: Bool { PickyAskUserQuestionStepper.usesSteps(questions) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if usesSteps {
                PickyQuestionStepProgress(current: stepper.index, total: questions.count)
                if stepper.index > 0 { previousAnswers }
            }
            if let current = stepper.current(questions) {
                questionView(current.question, index: current.index)
                    .id(PickyAskUserQuestionFormState.key(for: current.question, index: current.index))
            } else {
                Text(L10n.t("hud.questions.none"))
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textSecondary)
            }
        }
        .onChange(of: focusedFieldKey != nil) { _, isEditing in onEditingTextChange(isEditing) }
    }

    private var previousAnswers: some View {
        PickyQuestionChipFlowLayout(spacing: 4) {
            ForEach(0..<stepper.index, id: \.self) { step in
                let question = questions[step]
                Button { stepper.jump(to: step) } label: {
                    HStack(spacing: 4) {
                        Text(Self.shortLabel(question, index: step))
                            .foregroundColor(DS.Colors.textSecondary)
                        Text(answerText(question, index: step))
                            .fontWeight(.semibold)
                            .foregroundColor(DS.Colors.textPrimary)
                    }
                    .font(PickyHUDTypography.metaMedium)
                    .lineLimit(1)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, PickyQuestionFormMetrics.answerChipVerticalPadding)
                    .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
                    .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).strokeBorder(DS.Colors.borderSubtle, lineWidth: 0.5))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }
        }
    }

    static func shortLabel(_ question: PickyExtensionUiQuestion, index: Int) -> String {
        let label = (question.label ?? question.prompt ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return label.isEmpty ? PickyAskUserQuestionFormState.key(for: question, index: index) : label
    }

    private func answerText(_ question: PickyExtensionUiQuestion, index: Int) -> String {
        guard let answer = form.displayAnswer(question: question, index: index) else { return "—" }
        return answer.more > 0 ? L10n.t("hud.question.answerMore", answer.first, answer.more) : answer.first
    }

    private func questionView(_ question: PickyExtensionUiQuestion, index: Int) -> some View {
        let key = PickyAskUserQuestionFormState.key(for: question, index: index)
        let required = question.required ?? true
        let showsPrompt = !(hidesSinglePrompt && questions.count == 1)
        let prompt = (question.prompt ?? question.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 6) {
            if (showsPrompt && !prompt.isEmpty) || question.type == .checkbox || (question.type == .text && required) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if showsPrompt, !prompt.isEmpty {
                        PickyQuestionMarkdown.text(prompt)
                            .font(PickyHUDTypography.supportingSemibold)
                            .foregroundColor(DS.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 4)
                    if question.type == .checkbox {
                        Text(L10n.t("hud.question.hint.multiple"))
                            .font(PickyHUDTypography.meta)
                            .foregroundColor(DS.Colors.textTertiary)
                            .lineLimit(1)
                    } else if question.type == .text, required {
                        Text(L10n.t("hud.question.hint.required"))
                            .font(PickyHUDTypography.meta)
                            .foregroundColor(DS.Colors.destructiveText)
                    }
                }
            }
            switch question.type {
            case .text:
                TextField(question.placeholder ?? L10n.t("hud.question.responsePlaceholder"), text: binding(\.textValues, key: key))
                    .textFieldStyle(.roundedBorder)
                    .font(PickyHUDTypography.supporting)
                    .focused($focusedFieldKey, equals: key)
                    .onSubmit(onSubmitText)
            case .radio, .checkbox:
                let kind: PickyQuestionSelectionKind = question.type == .radio ? .radio : .checkbox
                let options = question.options ?? []
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(options.enumerated()), id: \.element.id) { offset, option in
                        PickyQuestionOptionRow(
                            kind: kind,
                            label: option.label,
                            description: option.description,
                            selected: form.isOptionSelected(question: question, index: index, value: option.value),
                            keyHint: keyHint(offset + 1),
                            showsKeyHint: showsKeyHints,
                            rowFill: rowFill
                        ) {
                            select(question, index: index, value: option.value)
                        }
                    }
                    if question.allowsOther {
                        let otherSelected = form.isOtherSelected(question: question, index: index)
                        PickyQuestionOptionRow(
                            kind: kind,
                            label: L10n.t("hud.question.other"),
                            selected: otherSelected,
                            muted: true,
                            keyHint: keyHint(options.count + 1),
                            showsKeyHint: showsKeyHints,
                            rowFill: rowFill,
                            action: { select(question, index: index, value: PickyAskUserQuestionFormState.otherSentinel) },
                            accessory: {
                                if otherSelected {
                                    TextField(L10n.t("hud.question.responsePlaceholder"), text: binding(\.otherValues, key: key))
                                        .textFieldStyle(.roundedBorder)
                                        .font(PickyHUDTypography.supporting)
                                        .focused($focusedFieldKey, equals: key)
                                        .onSubmit(onSubmitText)
                                        .accessibilityLabel(L10n.t("hud.question.other"))
                                }
                            }
                        )
                        .onChange(of: otherSelected) { _, isSelected in
                            if isSelected { focusedFieldKey = key }
                        }
                    }
                }
            }
        }
    }

    private func keyHint(_ number: Int) -> String? {
        number <= 9 ? "\(number)" : nil
    }

    private func select(_ question: PickyExtensionUiQuestion, index: Int, value: String) {
        switch question.type {
        case .radio: form.selectRadio(question: question, index: index, value: value)
        case .checkbox: form.toggleCheckbox(question: question, index: index, value: value)
        case .text: break
        }
    }

    private func binding(_ keyPath: WritableKeyPath<PickyAskUserQuestionFormState, [String: String]>, key: String) -> Binding<String> {
        Binding(
            get: { form[keyPath: keyPath][key] ?? "" },
            set: { form[keyPath: keyPath][key] = $0 }
        )
    }
}

/// The submitted form, kept on screen after the answer so the question's
/// context stays readable: the full step bar, one chip per question (tap to
/// view that question), and the viewed question's options with the chosen
/// rows marked and the others dimmed. Nothing here changes the answer.
struct PickyAskUserQuestionLockedFormBody: View {
    let questions: [PickyExtensionUiQuestion]
    let form: PickyAskUserQuestionFormState
    var rowFill: Color
    /// A single question whose prompt already serves as the card title.
    var hidesSinglePrompt = false
    @State private var viewedIndex: Int?

    private static let unchosenOpacity = 0.5
    private var usesSteps: Bool { PickyAskUserQuestionStepper.usesSteps(questions) }
    private var currentIndex: Int { min(viewedIndex ?? questions.count - 1, questions.count - 1) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if usesSteps {
                PickyQuestionStepProgress(current: questions.count, total: questions.count)
                    .accessibilityHidden(true)
                chips
            }
            if questions.indices.contains(currentIndex) {
                questionView(questions[currentIndex], index: currentIndex)
                    .id(PickyAskUserQuestionFormState.key(for: questions[currentIndex], index: currentIndex))
            }
        }
    }

    private var chips: some View {
        PickyQuestionChipFlowLayout(spacing: 4) {
            ForEach(Array(questions.enumerated()), id: \.offset) { step, question in
                let active = step == currentIndex
                let label = PickyAskUserQuestionFormBody.shortLabel(question, index: step)
                let answer = answerText(question, index: step)
                Button { viewedIndex = step } label: {
                    HStack(spacing: 4) {
                        Text(label)
                            .foregroundColor(DS.Colors.textSecondary)
                        Text(answer)
                            .fontWeight(.semibold)
                            .foregroundColor(DS.Colors.textPrimary)
                    }
                    .font(PickyHUDTypography.metaMedium)
                    .lineLimit(1)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, PickyQuestionFormMetrics.answerChipVerticalPadding)
                    .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                        .fill(active ? DS.Colors.accentSubtle : DS.Colors.surface1))
                    .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                        .strokeBorder(active ? DS.Colors.accent.opacity(0.7) : DS.Colors.borderSubtle, lineWidth: active ? 1 : 0.5))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverAffordance()
                .accessibilityLabel("\(label): \(answer)")
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
    }

    private func answerText(_ question: PickyExtensionUiQuestion, index: Int) -> String {
        guard let answer = form.displayAnswer(question: question, index: index) else { return "—" }
        return answer.more > 0 ? L10n.t("hud.question.answerMore", answer.first, answer.more) : answer.first
    }

    private func questionView(_ question: PickyExtensionUiQuestion, index: Int) -> some View {
        let key = PickyAskUserQuestionFormState.key(for: question, index: index)
        let prompt = (question.prompt ?? question.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let showsPrompt = !(hidesSinglePrompt && questions.count == 1) && !prompt.isEmpty
        return VStack(alignment: .leading, spacing: 6) {
            if showsPrompt {
                PickyQuestionMarkdown.text(prompt)
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            switch question.type {
            case .text:
                let text = (form.textValues[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                Text(text.isEmpty ? "—" : text)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textPrimary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, PickyQuestionFormMetrics.optionRowVerticalPadding)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).fill(rowFill))
                    .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                        .strokeBorder(DS.Colors.borderSubtle, lineWidth: 0.5))
            case .radio, .checkbox:
                let kind: PickyQuestionSelectionKind = question.type == .radio ? .radio : .checkbox
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(question.options ?? []) { option in
                        let chosen = form.isOptionSelected(question: question, index: index, value: option.value)
                        lockedRow(kind: kind, label: option.label, description: option.description, chosen: chosen)
                    }
                    if form.isOtherSelected(question: question, index: index),
                       let typed = form.otherValues[key]?.trimmingCharacters(in: .whitespacesAndNewlines), !typed.isEmpty {
                        lockedRow(kind: kind, label: typed, description: L10n.t("hud.question.other"), chosen: true)
                    }
                }
            }
        }
    }

    private func lockedRow(kind: PickyQuestionSelectionKind, label: String, description: String?, chosen: Bool) -> some View {
        PickyQuestionOptionRow(kind: kind, label: label, description: description, selected: chosen, rowFill: rowFill) {}
            .opacity(chosen ? 1 : Self.unchosenOpacity)
            .allowsHitTesting(false)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(PickyBubbleMarkdown.displayString(for: description.map { "\(label), \($0)" } ?? label))
            .accessibilityValue(chosen ? L10n.t("common.selected") : L10n.t("common.notSelected"))
    }
}
