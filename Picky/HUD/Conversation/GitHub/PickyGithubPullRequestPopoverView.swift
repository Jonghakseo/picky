//
//  PickyGithubPullRequestPopoverView.swift
//  Picky
//
//  The popover the PR chip opens (docs/github-connector-plan.md 5.5 and 5.6; target look:
//  .agents/skills/picky-swift-ui-mockup/references/github-connector/GitHubPullRequestHUDMockup.swift). The drawing is
//  `PickyGithubPopoverContent`, from a presentation and a few closures, so a render can show any state. `PickyGithubPullRequestPopover`
//  binds it to the session's model and the store.
//
//  Layout (2026-11 cleanup, mockup: .agents/skills/picky-swift-ui-mockup/references/github-connector/GitHubPullRequestPopoverCleanupMockup.swift):
//  the header, then one status line that says what the merge waits on with the button that moves it on, then the activity box. Below
//  them reviews, threads, and CI are one-line rows of one checklist (only a row that waits on the user starts open), auto-management
//  is one row whose settings open on demand, and unlinking sits in the footer's ⋯ menu.
//
//  Tokens: sentences use `PickyHUDTypography.status` (never `meta`); changes requested and "cannot merge" are the warning color,
//  CI running is `info`, failures are `destructiveText`; Action Blue marks buttons and links only. One primary button per state.
//

import AppKit
import SwiftUI

// MARK: - Bound to the model and the store

struct PickyGithubPullRequestPopover: View {
    let model: PickyGithubSessionModel
    let store: PickyGithubPullRequestStore
    /// Shows the Pickle's conversation ("대화 보기") and closes the popover.
    let onShowConversation: () -> Void
    let onDismiss: () -> Void
    /// The response styles the picker and the hand-over menu list: the popover redraws when the Hub card changes them.
    @ObservedObject private var styles: PickyGithubResponseStyleStore
    /// The height of the screen the popover is on, once the popover's window knows it.
    @State private var visibleScreenHeight: CGFloat?

    init(model: PickyGithubSessionModel, store: PickyGithubPullRequestStore, onShowConversation: @escaping () -> Void, onDismiss: @escaping () -> Void) {
        self.model = model
        self.store = store
        self.onShowConversation = onShowConversation
        self.onDismiss = onDismiss
        _styles = ObservedObject(wrappedValue: store.styles)
    }

    var body: some View {
        if let summary = model.primary {
            PickyGithubPopoverContent(
                summary: summary,
                presentation: PickyGithubPopoverPresentation.make(summary, inputs: inputs()),
                actions: actions(for: summary),
                screenVisibleHeight: visibleScreenHeight
            )
            .background(PickyGithubPopoverScreenReader(visibleHeight: $visibleScreenHeight))
        }
    }

    private func inputs() -> PickyGithubPopoverPresentation.Inputs {
        var inputs = model.popoverInputs
        inputs.styles = styles.styles
        return inputs
    }

    private func actions(for summary: PickyGithubPullRequestSummary) -> PickyGithubPopoverActions {
        let sessionID = model.sessionID
        return PickyGithubPopoverActions(
            later: { store.collapseActivity(sessionID: sessionID, summary: summary) },
            handOff: { styleID, instruction in store.handOff(sessionID: sessionID, summary: summary, styleID: styleID, instruction: instruction) },
            showConversation: onShowConversation,
            requestReview: { login in store.run(sessionID: sessionID, summary: summary, kind: .addReviewer, login: login) },
            merge: { method, deleteBranch, headSha in store.run(sessionID: sessionID, summary: summary, kind: .merge, method: method, headSha: headSha, deleteBranch: deleteBranch) },
            enableAutoMerge: { method, headSha in store.run(sessionID: sessionID, summary: summary, kind: .enableAutoMerge, method: method, headSha: headSha) },
            disableAutoMerge: { store.run(sessionID: sessionID, summary: summary, kind: .disableAutoMerge) },
            updateBranch: { rebase in store.run(sessionID: sessionID, summary: summary, kind: .updateBranch, rebase: rebase) },
            setAutoManage: { on, styleID, note in store.setAutoManage(sessionID: sessionID, summary: summary, on: on, styleID: styleID, note: note) },
            editStyle: { store.editStyle(styleID: $0); onDismiss() },
            openIntegrations: { store.openIntegrations(); onDismiss() },
            openGitHub: { store.openOnGitHub(sessionID: sessionID, summary: summary) },
            open: { store.open($0) },
            openJob: { store.open($0, as: .ciJob) },
            unlink: { store.unlink(sessionID: sessionID, summary: summary); onDismiss() }
        )
    }
}

// MARK: - Drawing

struct PickyGithubPopoverContent: View {
    let summary: PickyGithubPullRequestSummary
    let presentation: PickyGithubPopoverPresentation
    var actions = PickyGithubPopoverActions()
    /// The inline confirmation the render gallery starts in. Production starts with none.
    var initialConfirm: Confirm? = nil
    /// The text "직접 써서 맡기기…" starts with when the render gallery opens that box. Production starts closed.
    var initialCompose: String? = nil
    /// The render gallery opens the auto-management settings; production starts with them closed.
    var initialFollowSettingsOpen = false
    /// The visible height of the screen the popover is on, once its window knows it. The scrolling sections get what is left after
    /// the parts that do not scroll, which are measured as drawn.
    var screenVisibleHeight: CGFloat?
    /// A fixed limit instead of the screen's: a render passes `.infinity` to draw every section in full (nothing scrolls offscreen).
    var scrollMaxHeight: CGFloat?

    /// The merge area's inline confirmation: the same place asks once more before anything reaches GitHub. A merge or an auto-merge
    /// keeps the commit that was shown when the box opened; that commit is what is shown in the box and what is sent.
    enum Confirm: Equatable {
        case merge(PickyGithubMergeMethod, headSha: String)
        case autoMerge(PickyGithubMergeMethod, headSha: String)
        case rebaseUpdate
    }

    @State private var confirm: Confirm?
    @State private var chosenMethod: PickyGithubMergeMethod?
    @State private var deleteBranch: Bool?
    @State private var didSeedConfirm = false
    /// The text of "직접 써서 맡기기…" while that box is open: the instruction this one hand-over sends. Nil while it is closed.
    @State private var composeText: String?
    @FocusState private var composeFocused: Bool
    /// The editor keeps the same number of lines at every app font scale: its height follows the scale.
    @Environment(\.pickyAppFontScale) private var fontScale
    /// Checklist rows the user opened or closed, against `presentation.defaultExpandedRows`.
    @State private var toggledRows: Set<PickyGithubPopoverPresentation.ChecklistRow> = []
    /// The auto-management row's style and note, shown on demand.
    @State private var isFollowSettingsOpen = false
    /// Header, activity box, and footer as last measured, plus the gaps and padding around the scrolling part.
    @State private var fixedHeight = PickyGithubPopoverLayout.estimatedFixedHeight

    static let width: CGFloat = 320

    private var scrollLimit: CGFloat {
        scrollMaxHeight ?? PickyGithubPopoverLayout.scrollMaxHeight(visibleHeight: screenVisibleHeight, fixedHeight: fixedHeight)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                header
                if let notice = presentation.unreadableNotice { unreadableLine(notice) }
                if let notice = presentation.actionNotice { actionNoticeLine(notice) }
                if let failure = presentation.standaloneHandOffFailure { standaloneHandOffFailureBox(failure) }
                if presentation.showsPullRequestSections { statusBlock }
                // One primary on the screen: while a merge or branch question is open, the activity box steps aside.
                if let event = presentation.event, confirm == nil { eventBox(event) }
            }
            .githubPopoverMeasuredAsFixedPart()
            if hasScrollingSections {
                if scrollLimit.isFinite {
                    // The checklist and auto-management scroll; the parts above and the footer do not.
                    ScrollView(.vertical) {
                        scrollingSections
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(maxHeight: scrollLimit)
                } else {
                    // No limit (an offscreen render of every section): nothing to scroll.
                    scrollingSections
                }
            }
            footer
                .githubPopoverMeasuredAsFixedPart()
        }
        .padding(DS.Spacing.space3)
        .frame(width: Self.width, alignment: .leading)
        .onPreferenceChange(PickyGithubPopoverFixedHeightKey.self) { measured in
            // The two fixed parts, the two gaps around the scrolling part, and the padding above and below.
            let total = measured + DS.Spacing.space3 * 4
            if measured > 0, abs(total - fixedHeight) > 0.5 { fixedHeight = total }
        }
        .onAppear {
            guard !didSeedConfirm else { return }
            didSeedConfirm = true
            confirm = initialConfirm
            composeText = initialCompose
            isFollowSettingsOpen = initialFollowSettingsOpen
        }
        // A new answer from the Host ends the question: the button was pressed, or the pull request changed under it.
        .onChange(of: presentation.working) { _, working in
            if working != nil { confirm = nil }
        }
    }

    private var showsFollowSection: Bool { confirm == nil && presentation.showsFollow }

    private var hasScrollingSections: Bool { presentation.showsPullRequestSections || showsFollowSection }

    private var scrollingSections: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            if presentation.showsPullRequestSections { checklist }
            if showsFollowSection { followSection }
        }
    }

    /// The quiet box the checklist and the auto-management row sit in.
    private var groupBackground: some View {
        RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
            .fill(DS.Colors.surface1)
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    /// The account that is signed in now cannot see this pull request: one line, and nothing below it is drawn from stale values.
    private func unreadableLine(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: "eye.slash")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.warningText)
                .frame(width: 14)
                .accessibilityHidden(true)
            Text(verbatim: text)
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    /// The merge went through, and the Host says why the remote branch is still there: the title says what happened, the reason is its own.
    private func actionNoticeLine(_ notice: PickyGithubPopoverPresentation.ActionNotice) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: "info.circle")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.info)
                .frame(width: 14)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: notice.title)
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: notice.detail)
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// "피클에게 맡기기" was refused and there is no activity left to hang the failure on: it sits on its own at the top.
    private func standaloneHandOffFailureBox(_ failure: PickyGithubPopoverPresentation.HandOffFailure) -> some View {
        handOffFailureBox(failure)
            .padding(DS.Spacing.space2)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.destructive.opacity(0.08)))
    }


    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Text(verbatim: "#\(presentation.header.number)")
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(presentation.header.state.color)
                Text(verbatim: presentation.header.title)
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(2)
                    .truncationMode(.tail)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(presentation.header.title)
            }
            HStack(spacing: DS.Spacing.space2) {
                // An open pull request needs no word: the number's color says it, as on the chip.
                if presentation.header.state != .open {
                    Text(L10n.t(stateKey(presentation.header.state)))
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(presentation.header.state.color)
                        .padding(.horizontal, DS.Spacing.space2)
                        .padding(.vertical, DS.Spacing.space1)
                        .background(Capsule().fill(presentation.header.state.color.opacity(0.10)))
                }
                Text(verbatim: presentation.header.branchLine)
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func stateKey(_ state: PickyGithubChipPresentation.State) -> String {
        switch state {
        case .open: "hud.context.pr.state.open"
        case .draft: "hud.context.pr.state.draft"
        case .merged: "hud.context.pr.state.merged"
        case .closed: "hud.context.pr.state.closed"
        }
    }

    // MARK: New activity

    private func eventBox(_ event: PickyGithubPopoverPresentation.Event) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if event.mode == .collapsed {
                collapsedLine(event)
            } else {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    eventDot
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: event.title)
                            .font(PickyHUDTypography.labelSemibold)
                            .foregroundColor(DS.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(verbatim: event.detail)
                            .font(PickyHUDTypography.status)
                            .foregroundColor(DS.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            switch event.mode {
            case .collapsed:
                // The button above sends the PR's style: this says which, so it never sends an instruction nobody saw.
                if composeText != nil { composeBox } else { handOffStyleCaption }
            case .manual:
                if composeText != nil {
                    composeBox
                } else {
                    handOffStyleCaption
                    PickyGithubButtonRow {
                        pill("hud.github.pr.event.later", .secondary, action: actions.later)
                        handOffButton
                    }
                }
            case .queued:
                Text(L10n.t("hud.github.pr.event.queued"))
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            case .asking, .acting, .handed:
                HStack(spacing: DS.Spacing.space2) {
                    ProgressView().controlSize(.mini)
                    Text(workingText(for: event.mode))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    textAction("hud.github.pr.event.viewConversation", symbol: nil, action: actions.showConversation)
                }
            }
            // Under the button that failed.
            if let failure = event.handOffFailure { handOffFailureBox(failure) }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.accentSubtle))
    }

    /// "“물어보고 대응” 방식으로 맡겨요.": the style the hand-over button uses.
    private var handOffStyleCaption: some View {
        Text(L10n.t("hud.github.pr.event.handOff.caption", presentation.chosenStyle.name))
            .font(PickyHUDTypography.status)
            .foregroundColor(DS.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// What the Pickle is doing with a hand-off, in words that are true of the style it was given.
    private func workingText(for mode: PickyGithubPopoverPresentation.Event.Mode) -> String {
        switch mode {
        case .asking: L10n.t("hud.github.pr.event.asking")
        case .handed(let styleName): L10n.t("hud.github.pr.event.handed", styleName)
        default: L10n.t("hud.github.pr.event.acting")
        }
    }

    private var eventDot: some View {
        Circle().fill(DS.Colors.accent).frame(width: 6, height: 6).accessibilityHidden(true)
    }

    /// After 나중에: the one line that says something is new, and the way to hand it over. The button goes under the line when the
    /// two do not fit side by side.
    private func collapsedLine(_ event: PickyGithubPopoverPresentation.Event) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: DS.Spacing.space2) {
                eventDot
                collapsedText(event).fixedSize(horizontal: true, vertical: false)
                Spacer(minLength: 0)
                if composeText == nil { handOffButton }
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                HStack(alignment: .center, spacing: DS.Spacing.space2) {
                    eventDot
                    collapsedText(event)
                }
                if composeText == nil { PickyGithubButtonRow { handOffButton } }
            }
        }
    }

    // MARK: Hand-over button and the one-off instruction

    /// The primary button of the activity box: the main part hands over with the PR's own style (the caption above says which), the
    /// chevron lists the styles and "직접 써서 맡기기…".
    private var handOffButton: some View {
        var items = presentation.styleChoices.map { choice in
            SplitMenuItem.choice(choice.menuTitle, checked: choice.isChosen) { actions.handOff(choice.id, nil) }
        }
        items.append(.divider)
        items.append(.action(L10n.t("hud.github.pr.event.handOff.compose")) { composeText = presentation.chosenStyle.instruction })
        return splitButton(
            title: L10n.t("hud.github.pr.event.handOff"),
            primary: true,
            enabled: true,
            menuLabel: L10n.t("hud.github.pr.event.handOff.menu"),
            run: { actions.handOff(nil, nil) },
            menu: items
        )
    }

    /// "직접 써서 맡기기…": the instruction for this one hand-over, starting from the style's own. Nothing is saved, and the PR's note is
    /// not added to a text the user wrote here.
    private var composeBox: some View {
        let text = composeText ?? ""
        let length = PickyGithubResponseStyleLimits.length(text.trimmingCharacters(in: .whitespacesAndNewlines))
        let tooLong = length > PickyGithubResponseStyleLimits.instructionMax
        let isValid = length > 0 && !tooLong
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                Text(L10n.t("hud.github.pr.event.compose.title"))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                TextEditor(text: Binding(get: { composeText ?? "" }, set: { composeText = $0 }))
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textPrimary)
                    .scrollContentBackground(.hidden)
                    .focused($composeFocused)
                    .padding(DS.Spacing.space1)
                    .frame(minHeight: 72 * fontScale, maxHeight: 140 * fontScale)
                    .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
                    .overlay(
                        RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                            .stroke(tooLong ? DS.Colors.destructiveText : (composeFocused ? DS.Colors.accent : DS.Colors.borderSubtle), lineWidth: 1)
                    )
                    .accessibilityLabel(L10n.t("hud.github.pr.event.compose.title"))
                    .onAppear { composeFocused = true }
                if tooLong {
                    Text(L10n.t("hud.github.pr.event.compose.tooLong"))
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.destructiveText)
                } else {
                    Text(L10n.t(summary.note?.isEmpty == false ? "hud.github.pr.event.compose.caption.noNote" : "hud.github.pr.event.compose.caption"))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            PickyGithubButtonRow {
                pill("common.cancel", .secondary, shortcut: .cancelAction) { composeText = nil }
                pillText(L10n.t("hud.github.pr.event.compose.send"), .primary, shortcut: .defaultAction, isEnabled: isValid) {
                    actions.handOff(nil, text.trimmingCharacters(in: .whitespacesAndNewlines))
                    composeText = nil
                }
            }
        }
    }

    private func collapsedText(_ event: PickyGithubPopoverPresentation.Event) -> some View {
        Text(verbatim: event.title)
            .font(PickyHUDTypography.statusSemibold)
            .foregroundColor(DS.Colors.textPrimary)
            .lineLimit(1)
            .truncationMode(.tail)
            .help(event.title)
    }

    /// The Host could not pass it to the Pickle. Its words sit in the box, where the button that failed is.
    private func handOffFailureBox(_ failure: PickyGithubPopoverPresentation.HandOffFailure) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.destructiveText)
                .frame(width: 14)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: failure.title)
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                Text(verbatim: failure.detail)
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    // MARK: Checklist

    private var expandedRows: Set<PickyGithubPopoverPresentation.ChecklistRow> {
        presentation.defaultExpandedRows.symmetricDifference(toggledRows)
    }

    /// Reviews, threads, and CI: one line each, in one box. A row opens to its list.
    private var checklist: some View {
        VStack(alignment: .leading, spacing: 0) {
            reviewsRow
            if let threads = presentation.threads {
                checklistDivider
                threadsRow(threads)
            }
            if let ci = presentation.ci {
                checklistDivider
                ciRow(ci)
            }
        }
        .background(groupBackground)
    }

    private func trailingText(_ text: String, color: Color) -> some View {
        Text(verbatim: text)
            .font(PickyHUDTypography.status)
            .foregroundColor(color)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    private var checklistDivider: some View {
        Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1).padding(.leading, DS.Spacing.space3 + 14 + DS.Spacing.space2)
    }

    private func checklistRow<Detail: View>(
        _ row: PickyGithubPopoverPresentation.ChecklistRow,
        symbol: String,
        symbolColor: Color,
        titleKey: String,
        trailing: String?,
        /// What the row says when `trailing` does not fit beside the title (a larger font, a longer English title).
        shortTrailing: String? = nil,
        trailingColor: Color,
        @ViewBuilder detail: () -> Detail
    ) -> some View {
        let isOpen = expandedRows.contains(row)
        let title = L10n.t(titleKey)
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Button(action: { toggledRows.formSymmetricDifference([row]) }) {
                HStack(spacing: DS.Spacing.space2) {
                    Image(systemName: symbol)
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(symbolColor)
                        .frame(width: 14)
                    Text(verbatim: title)
                        .font(PickyHUDTypography.labelMedium)
                        .foregroundColor(DS.Colors.textPrimary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Spacer(minLength: DS.Spacing.space2)
                    if let trailing, !trailing.isEmpty {
                        ViewThatFits(in: .horizontal) {
                            trailingText(trailing, color: trailingColor).fixedSize()
                            if let shortTrailing { trailingText(shortTrailing, color: trailingColor).fixedSize() }
                            trailingText(shortTrailing ?? trailing, color: trailingColor)
                        }
                    }
                    Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                        .font(PickyHUDTypography.minimumSemibold)
                        .foregroundColor(DS.Colors.textTertiary)
                        .frame(width: 10)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverAffordance()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([title, trailing ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
            .accessibilityValue(L10n.t(isOpen ? "common.expanded" : "common.collapsed"))
            .accessibilityAddTraits(.isButton)
            if isOpen {
                VStack(alignment: .leading, spacing: DS.Spacing.space2) { detail() }
                    .padding(.leading, 14 + DS.Spacing.space2)
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
    }

    // MARK: Reviews

    private var reviewsRow: some View {
        let state = presentation.reviewState
        return checklistRow(
            .reviews,
            symbol: reviewRowSymbol(state, approvals: presentation.reviewApprovals),
            symbolColor: state.color,
            titleKey: "hud.github.pr.section.reviews",
            trailing: PickyGithubChipPresentation.reviewLabel(state, approvals: presentation.reviewApprovals)
                ?? (presentation.reviewers.isEmpty ? L10n.t("hud.github.pr.reviews.none") : nil),
            trailingColor: state == .none || state == .waiting ? DS.Colors.textSecondary : state.color
        ) {
            if presentation.reviewers.isEmpty {
                Text(L10n.t("hud.github.pr.reviews.none"))
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
            }
            ForEach(presentation.reviewers) { reviewerRow($0) }
        }
    }

    private func reviewRowSymbol(_ state: PickyGithubChipPresentation.Review, approvals: PickyGithubChipPresentation.Approvals?) -> String {
        switch state {
        case .approved: "checkmark.circle.fill"
        case .changesRequested: "arrow.uturn.backward.circle.fill"
        case .waiting where (approvals?.approved ?? 0) > 0: "checkmark.circle"
        case .none, .waiting: "eye"
        }
    }

    /// First line: the person and where their review stands. A reviewer who can be asked again gets the button on a second line,
    /// beside the note that new commits came, so a larger font or a long name never squeezes the button into letters.
    private func reviewerRow(_ row: PickyGithubPopoverPresentation.ReviewerRow) -> some View {
        let pending = row.request == .requested || row.request == .requestedNow || row.request == .sending
        let verdictColor = reviewColor(row.verdict)
        return HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: pending ? "clock" : reviewSymbol(row.verdict))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(pending ? DS.Colors.textTertiary : verdictColor)
                .frame(width: 14)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Text(verbatim: "@\(row.login)")
                        .font(PickyHUDTypography.labelMedium)
                        .foregroundColor(DS.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 0)
                    reviewerStatus(row, verdictColor: verdictColor)
                }
                if row.notesNewCommits || row.request == .canRequestAgain {
                    HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                        if row.notesNewCommits {
                            Text(L10n.t("hud.github.pr.reviews.newCommits"))
                                .font(PickyHUDTypography.meta)
                                .foregroundColor(DS.Colors.textTertiary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                        if row.request == .canRequestAgain {
                            compactButton("hud.github.pr.reviews.requestAgain", symbol: "arrow.clockwise") { actions.requestReview(row.login) }
                        }
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func reviewerStatus(_ row: PickyGithubPopoverPresentation.ReviewerRow, verdictColor: Color) -> some View {
        switch row.request {
        case .requestedNow:
            Text(L10n.t("hud.github.pr.reviews.requestedNow"))
                .font(PickyHUDTypography.statusMedium)
                .foregroundColor(DS.Colors.textSecondary)
                .lineLimit(1)
        case .sending:
            ProgressView().controlSize(.mini)
        case .requested:
            Text(L10n.t("hud.github.pr.reviews.requested"))
                .font(PickyHUDTypography.statusMedium)
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
        case .canRequestAgain, .none:
            if let verdict = row.verdict {
                Text(PickyGithubPopoverPresentation.reviewerStatusLabel(verdict))
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(verdictColor)
                    .lineLimit(1)
            }
        }
    }

    private func reviewSymbol(_ verdict: PickyGithubReviewVerdict?) -> String {
        switch verdict {
        case .approved?: "checkmark.circle.fill"
        case .changesRequested?: "arrow.uturn.backward.circle.fill"
        case .commented?: "text.bubble"
        case .dismissed?: "minus.circle"
        case nil: "eye"
        }
    }

    private func reviewColor(_ verdict: PickyGithubReviewVerdict?) -> Color {
        switch verdict {
        case .approved?: DS.Colors.successText
        case .changesRequested?: DS.Colors.warningText
        default: DS.Colors.textSecondary
        }
    }

    // MARK: Threads

    private func threadsRow(_ threads: PickyGithubPopoverPresentation.ThreadsSection) -> some View {
        checklistRow(
            .threads,
            symbol: "text.bubble",
            symbolColor: DS.Colors.textSecondary,
            titleKey: "hud.github.pr.section.threads",
            trailing: L10n.t("hud.github.pr.threads.summary", Int64(threads.unresolved), Int64(threads.total)),
            shortTrailing: "\(threads.unresolved)",
            trailingColor: DS.Colors.textSecondary
        ) {
            ForEach(threads.rows) { threadRow($0) }
            if threads.placeholderCount > 0 { PickyGithubPlaceholderRows(count: threads.placeholderCount, twoLines: true) }
            if threads.moreCount > 0 {
                textAction(nil, verbatim: L10n.t("hud.github.pr.threads.more", Int64(threads.moreCount)), symbol: "arrow.up.right") { actions.open(summary.url) }
            }
        }
    }

    private func threadRow(_ row: PickyGithubPopoverPresentation.ThreadRow) -> some View {
        Button(action: { actions.open(row.url ?? summary.url) }) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Image(systemName: "text.bubble")
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textTertiary)
                    .frame(width: 14)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: DS.Spacing.space1) {
                        if let location = row.location {
                            Text(verbatim: location)
                                .font(PickyHUDTypography.labelMonospacedMedium)
                                .foregroundColor(DS.Colors.textPrimary)
                                .lineLimit(1)
                                .truncationMode(.head)
                        }
                        if row.isOutdated {
                            Text(L10n.t("hud.github.pr.threads.outdated"))
                                .font(PickyHUDTypography.metaSemibold)
                                .foregroundColor(DS.Colors.textTertiary)
                                .padding(.horizontal, DS.Spacing.space1)
                                .background(Capsule().fill(DS.Colors.surface3))
                                .fixedSize()
                        }
                    }
                    Text(verbatim: "@\(row.author) · \(row.preview)")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 0)
                if row.replyCount > 0 {
                    Text(L10n.t("hud.github.pr.threads.replies", Int64(row.replyCount)))
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                        .fixedSize()
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }

    // MARK: CI

    private func ciRow(_ ci: PickyGithubPopoverPresentation.CISection) -> some View {
        checklistRow(
            .ci,
            symbol: ci.state.symbol ?? "circle.dotted",
            symbolColor: ci.state.color,
            titleKey: "hud.github.pr.section.ci",
            trailing: ci.summary,
            trailingColor: ci.state.color
        ) {
            ForEach(ci.rows.filter { $0.kind != .passed }) { jobRow($0) }
            if ci.placeholderCount > 0 { PickyGithubPlaceholderRows(count: ci.placeholderCount, twoLines: false) }
            ForEach(ci.rows.filter { $0.kind == .passed }) { jobRow($0) }
        }
    }

    @ViewBuilder
    private func jobRow(_ row: PickyGithubPopoverPresentation.CIRow) -> some View {
        let symbol: String = {
            switch row.kind {
            case .failing: "xmark"
            case .running: "circle.dotted"
            case .passed: "checkmark"
            }
        }()
        let color: Color = {
            switch row.kind {
            case .failing: DS.Colors.destructiveText
            case .running: DS.Colors.info
            case .passed: DS.Colors.successText
            }
        }()
        let content = HStack(spacing: DS.Spacing.space2) {
            Image(systemName: symbol)
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(color)
                .frame(width: 14)
                .accessibilityHidden(true)
            Text(verbatim: row.title)
                .font(PickyHUDTypography.labelMedium)
                .foregroundColor(DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            if row.url != nil {
                Image(systemName: "arrow.up.right")
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.accentText)
                    .accessibilityHidden(true)
            }
        }
        if let url = row.url {
            Button(action: { actions.openJob(url) }) { content.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .hoverAffordance()
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(row.accessibilityLabel)
                .accessibilityHint(row.accessibilityHint ?? "")
        } else {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(row.accessibilityLabel)
        }
    }

    // MARK: Status line (merge)

    /// What the merge waits on, said once at the top, with the one button that moves it on. A failure, the running action, and the
    /// inline confirmation sit right under it.
    @ViewBuilder private var statusBlock: some View {
        let line = statusLine
        if line != nil || presentation.failure != nil || presentation.working != nil || confirm != nil {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                if let line {
                    statusLineView(line)
                }
                if let failure = presentation.failure { failureBox(failure) }
                if let working = presentation.working {
                    HStack(spacing: DS.Spacing.space2) {
                        ProgressView().controlSize(.mini)
                        Text(verbatim: working)
                            .font(PickyHUDTypography.status)
                            .foregroundColor(DS.Colors.textSecondary)
                    }
                }
                if confirm != nil { confirmContent }
            }
        }
    }

    private struct StatusLine {
        let symbol: String
        let color: Color
        let text: String
        let detail: String?
    }

    private var statusLine: StatusLine? {
        if case .autoMergeOn(let by, _) = presentation.mergeArea {
            return StatusLine(symbol: "arrow.triangle.merge", color: DS.Colors.info, text: L10n.t("hud.github.pr.autoMerge.on"), detail: L10n.t("hud.github.pr.autoMerge.by", by))
        }
        guard let line = presentation.mergeLine else { return nil }
        return StatusLine(symbol: mergeSymbol(line.tone), color: mergeColor(line.tone), text: line.text, detail: nil)
    }

    /// The text and the button side by side, or the button under the text when both do not fit (a long sentence, a larger font).
    private func statusLineView(_ line: StatusLine) -> some View {
        let showsButton = confirm == nil && presentation.working == nil
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: DS.Spacing.space2) {
                statusText(line).fixedSize(horizontal: true, vertical: false)
                Spacer(minLength: DS.Spacing.space2)
                if showsButton { statusButton }
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                statusText(line)
                if showsButton { PickyGithubButtonRow { statusButton } }
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(line.color.opacity(0.10)))
    }

    private func statusText(_ line: StatusLine) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: line.symbol)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(line.color)
                .frame(width: 14)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: line.text)
                    .font(PickyHUDTypography.labelMedium)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail = line.detail {
                    Text(verbatim: detail)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func mergeSymbol(_ tone: PickyGithubPopoverPresentation.MergeTone) -> String {
        switch tone {
        case .ready: "checkmark.seal"
        case .blocked: "hand.raised"
        case .behind: "arrow.triangle.branch"
        case .waiting: "clock"
        }
    }

    private func mergeColor(_ tone: PickyGithubPopoverPresentation.MergeTone) -> Color {
        switch tone {
        case .ready: DS.Colors.successText
        case .blocked, .behind: DS.Colors.warningText
        case .waiting: DS.Colors.info
        }
    }

    private func failureBox(_ failure: PickyGithubPopoverPresentation.Failure) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.destructiveText)
                .frame(width: 14)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: failure.title)
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                Text(verbatim: failure.detail)
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .padding(DS.Spacing.space2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.destructive.opacity(0.08)))
        .accessibilityElement(children: .combine)
    }

    /// The status line's button: merge when it can, update when the base moved, auto-merge when only checks are missing, and the way to
    /// turn auto-merge off. A merge that cannot happen draws no disabled button: the line already says why.
    @ViewBuilder private var statusButton: some View {
        switch presentation.mergeArea {
        case .none, .blocked(_, offersAutoMerge: false):
            EmptyView()
        case .merge(let methods, let isPrimary):
            mergeSplitButton(methods, primary: isPrimary, enabled: true) { confirm = .merge($0, headSha: summary.headSha) }
        case .blocked(let methods, offersAutoMerge: true):
            autoMergeSplitButton(methods)
                .help(L10n.t("hud.github.pr.autoMerge.caption"))
        case .autoMergeOn(_, let canDisable):
            if canDisable {
                pill("hud.github.pr.autoMerge.disable", .secondary, action: actions.disableAutoMerge)
                    .help(L10n.t("hud.github.pr.autoMerge.caption"))
            }
        case .updateBranch(_, let isPrimary):
            updateSplitButton(primary: isPrimary)
        }
    }

    /// The question the status line's button opened, in the same place.
    @ViewBuilder private var confirmContent: some View {
        switch (confirm, presentation.mergeArea) {
        case (.merge(let method, let pinnedHead)?, .merge(let methods, _)):
            mergeQuestion(method: method, pinnedHead: pinnedHead, methods: methods, isAuto: false)
        case (.autoMerge(let method, let pinnedHead)?, .blocked(let methods, _)):
            mergeQuestion(method: method, pinnedHead: pinnedHead, methods: methods, isAuto: true)
        case (.rebaseUpdate?, .updateBranch):
            rebaseConfirmBox
        default:
            EmptyView()
        }
    }

    /// "자동 병합 켜기" with the method it merges with in its menu.
    private func autoMergeSplitButton(_ methods: PickyGithubPopoverPresentation.MergeMethods) -> some View {
        let method = selectedMethod(methods)
        return splitButton(
            title: L10n.t("hud.github.pr.autoMerge.enable"),
            primary: false,
            enabled: true,
            menuLabel: L10n.t("hud.github.pr.merge.methodMenu"),
            run: { confirm = .autoMerge(method, headSha: summary.headSha) },
            menu: methods.allowed.count > 1 ? methods.allowed.map { allowed in
                SplitMenuItem.choice(PickyGithubPopoverPresentation.methodLabel(allowed), checked: allowed == method) { chosenMethod = allowed }
            } : []
        )
    }

    private func selectedMethod(_ methods: PickyGithubPopoverPresentation.MergeMethods) -> PickyGithubMergeMethod {
        if let chosenMethod, methods.allowed.contains(chosenMethod) { return chosenMethod }
        return methods.selected
    }

    private var autoMergeCaption: some View {
        Text(L10n.t("hud.github.pr.autoMerge.caption"))
            .font(PickyHUDTypography.status)
            .foregroundColor(DS.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// The question, or a notice that it no longer stands because new commits arrived while it was open.
    @ViewBuilder
    private func mergeQuestion(method: PickyGithubMergeMethod, pinnedHead: String, methods: PickyGithubPopoverPresentation.MergeMethods, isAuto: Bool) -> some View {
        switch PickyGithubPopoverPresentation.mergeQuestion(pinnedHead: pinnedHead, currentHead: summary.headSha) {
        case .ask:
            confirmBox(method: method, pinnedHead: pinnedHead, methods: methods, isAuto: isAuto)
        case .newCommits:
            newCommitsBox
        }
    }

    /// The question in the merge area's own place. The commit is pinned: it is the one shown here, the one sent to the Host, and the
    /// one the Host passes to `gh` so a later one is not merged.
    private func confirmBox(method: PickyGithubMergeMethod, pinnedHead: String, methods: PickyGithubPopoverPresentation.MergeMethods, isAuto: Bool) -> some View {
        let deleteOn = deleteBranch ?? methods.deleteBranchDefault
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(isAuto
                 ? L10n.t("hud.github.pr.autoMerge.confirm.title")
                 : "#\(presentation.header.number) · " + PickyGithubPopoverPresentation.mergeConfirmTitle(method, base: summary.baseRef))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            if isAuto {
                Text(L10n.t("hud.github.pr.autoMerge.confirm.method", PickyGithubPopoverPresentation.methodLabel(method)))
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
            }
            Text(L10n.t(isAuto ? "hud.github.pr.autoMerge.confirm.commit" : "hud.github.pr.merge.confirm.commit", PickyGithubPopoverPresentation.shortSha(pinnedHead)))
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if isAuto { autoMergeCaption }
            if !isAuto {
                Toggle(isOn: Binding(get: { deleteOn }, set: { deleteBranch = $0 })) {
                    Text(L10n.t("hud.github.pr.merge.deleteBranch"))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textPrimary)
                }
                .toggleStyle(.checkbox)
                .controlSize(.small)
            }
            PickyGithubButtonRow {
                pill("common.cancel", .secondary, shortcut: .cancelAction) { confirm = nil }
                pillText(isAuto ? L10n.t("hud.github.pr.autoMerge.enable") : PickyGithubPopoverPresentation.methodLabel(method), .primary, shortcut: .defaultAction) {
                    if isAuto { actions.enableAutoMerge(method, pinnedHead) } else { actions.merge(method, deleteOn, pinnedHead) }
                }
            }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    /// New commits arrived while the question was open: nothing was sent, and the user presses the button again to confirm what is there now.
    private var newCommitsBox: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(L10n.t("hud.github.pr.merge.confirm.newCommits.title"))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textPrimary)
            Text(L10n.t("hud.github.pr.merge.confirm.newCommits.body"))
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            PickyGithubButtonRow {
                pill("common.close", .secondary, shortcut: .cancelAction) { confirm = nil }
            }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    private var rebaseConfirmBox: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(L10n.t("hud.github.pr.update.rebase.confirm.title"))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textPrimary)
            Text(L10n.t("hud.github.pr.update.rebase.confirm.body"))
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            PickyGithubButtonRow {
                pill("common.cancel", .secondary, shortcut: .cancelAction) { confirm = nil }
                pill("hud.github.pr.update.rebase", .primary, shortcut: .defaultAction) { actions.updateBranch(true) }
            }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    // MARK: Auto-management

    @ViewBuilder private var followSection: some View {
        let follow = presentation.follow
        if case .finished = follow.lock {
            // Nothing to switch on a merged or closed pull request: what it still does is one plain line, where the section was.
            Text(verbatim: finishedNote(follow))
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            autoManageSection(follow)
        }
    }

    /// One row: the switch and, while it runs, the style it hands over with. The style picker and the PR's note open from the settings
    /// button; a pause, the card's switch being off, and a refused change are said in the row whatever is open.
    private func autoManageSection(_ follow: PickyGithubPopoverPresentation.Follow) -> some View {
        let locked = follow.lock != nil
        let running = follow.isOn && !locked
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .center, spacing: DS.Spacing.space2) {
                Image(systemName: "sparkles")
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(running ? DS.Colors.accentText : DS.Colors.textTertiary)
                    .frame(width: 14)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(L10n.t("hud.github.pr.follow.title"))
                        .font(PickyHUDTypography.labelMedium)
                        .foregroundColor(locked ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                    Text(verbatim: followSubtitle(follow, running: running))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .lineLimit(running ? 1 : nil)
                        .truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if follow.offersNote {
                    Button(action: { isFollowSettingsOpen.toggle() }) {
                        Image(systemName: isFollowSettingsOpen ? "chevron.up" : "slider.horizontal.3")
                            .font(PickyHUDTypography.metaSemibold)
                            .foregroundColor(DS.Colors.textSecondary)
                            .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverAffordance()
                    .help(L10n.t("hud.github.pr.follow.settings"))
                    .accessibilityLabel(L10n.t("hud.github.pr.follow.settings"))
                    .accessibilityValue(L10n.t(isFollowSettingsOpen ? "common.expanded" : "common.collapsed"))
                }
                Toggle(L10n.t("hud.github.pr.follow.title"), isOn: Binding(
                    get: { running },
                    set: { actions.setAutoManage($0, nil, nil) }
                ))
                .labelsHidden()
                .toggleStyle(.switch)
                .controlSize(.mini)
                .tint(DS.Colors.accent)
                .disabled(locked)
            }
            if follow.lock == .watchingOff {
                HStack(spacing: DS.Spacing.space1) {
                    Text(L10n.t("hud.github.pr.follow.watchingOff"))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                    textAction("hud.github.pr.follow.openIntegrations", symbol: nil, action: actions.openIntegrations)
                }
            } else if follow.offersNote {
                if follow.isOn, follow.isPaused { pausedRow(follow) }
                if isFollowSettingsOpen {
                    VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                        // The style is what auto-management hands over with, so it is chosen only while that runs. The note rides on every
                        // hand-off of this PR, by hand too: it is here whatever the switch says. Neither sends the switch.
                        if follow.offersStyle { stylePicker }
                        PickyGithubNoteField(saved: follow.note) { actions.setAutoManage(nil, nil, $0) }
                    }
                    .padding(.leading, 14 + DS.Spacing.space2)
                }
            }
            if let failure = follow.failure { autoManageFailureLine(failure) }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .background(groupBackground)
    }

    /// Running: the style it hands over with, and the PR's note when there is one. Off: what turning it on does.
    private func followSubtitle(_ follow: PickyGithubPopoverPresentation.Follow, running: Bool) -> String {
        guard running else { return L10n.t("hud.github.pr.follow.detail") }
        let note = PickyGithubPopoverPresentation.oneLine(follow.note)
        return note.isEmpty ? presentation.chosenStyle.name : "\(presentation.chosenStyle.name) · \(note)"
    }

    /// The Host refused the last change here: one line, so the picker or the note that snapped back says why. Its own words are the tooltip.
    private func autoManageFailureLine(_ failure: PickyGithubPopoverPresentation.Follow.Failure) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.destructiveText)
                .frame(width: 14)
                .accessibilityHidden(true)
            Text(L10n.t("hud.github.pr.follow.failed"))
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .help(failure.detail)
        .accessibilityElement(children: .combine)
    }

    /// "대응 방식: [물어보고 대응 ⌄]": the system's pop-up button in Picky's quiet control chrome (rounded surface, border, chevron, a
    /// brighter hover, a focus ring, and the native press and keyboard behavior), so it does not read as plain text. Then the chosen
    /// style's instruction on one line and the way to its editor. Choosing a style sends the style only: not the switch, so a paused PR
    /// stays paused.
    private var stylePicker: some View {
        let chosen = presentation.chosenStyle
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(spacing: DS.Spacing.space2) {
                Text(L10n.t("hud.github.pr.follow.mode.label"))
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(DS.Colors.textSecondary)
                    .layoutPriority(1)
                PickyNativeMenuPicker(
                    title: L10n.t("hud.github.pr.follow.mode"),
                    selection: Binding(get: { chosen.id }, set: { actions.setAutoManage(nil, $0, nil) }),
                    options: presentation.styleChoices.map { PickyNativeMenuOption(value: $0.id, title: $0.menuTitle) }
                )
                .environment(\.pickyUsesSubtleMenuChrome, true)
                .controlSize(.small)
                .fixedSize()
            }
            if !chosen.preview.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Text(verbatim: chosen.preview)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Button(action: { actions.editStyle(chosen.id) }) {
                        Text(L10n.t("hud.github.pr.follow.style.edit"))
                            .font(PickyHUDTypography.statusSemibold)
                            .foregroundColor(DS.Colors.accentText)
                            .fixedSize()
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverAffordance()
                    .help(L10n.t("hud.github.pr.follow.style.edit.accessibility", chosen.name))
                    .accessibilityLabel(L10n.t("hud.github.pr.follow.style.edit.accessibility", chosen.name))
                }
            }
        }
    }

    private func pausedRow(_ follow: PickyGithubPopoverPresentation.Follow) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: "pause.circle.fill")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.warningText)
                .frame(width: 14)
                .accessibilityHidden(true)
            Text(L10n.t("hud.github.pr.follow.paused"))
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            textAction("hud.github.pr.follow.resume", symbol: nil) { actions.setAutoManage(true, nil, nil) }
        }
    }

    /// "병합됐어요. 11월 17일까지는 사람이 남긴 새 코멘트만 표시해요."
    private func finishedNote(_ follow: PickyGithubPopoverPresentation.Follow) -> String {
        guard case .finished(let until, let merged)? = follow.lock else { return "" }
        let base = L10n.t(merged ? "hud.github.pr.follow.finished.merged" : "hud.github.pr.follow.finished.closed")
        guard let until else { return base }
        let formatter = DateFormatter()
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.setLocalizedDateFormatFromTemplate("MMMd")
        return base + " " + L10n.t("hud.github.pr.follow.finished.until", formatter.string(from: until))
    }

    // MARK: Footer

    private var footer: some View {
        // Side by side when they fit, else the time goes under the actions.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DS.Spacing.space3) {
                openOnGitHubAction.fixedSize()
                Spacer(minLength: 0)
                checkedLabel.fixedSize()
                moreMenu
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                HStack(spacing: DS.Spacing.space3) {
                    openOnGitHubAction
                    Spacer(minLength: 0)
                    moreMenu
                }
                checkedLabel
            }
        }
    }

    private var openOnGitHubAction: some View {
        textAction("hud.github.pr.footer.openOnGitHub", symbol: "arrow.up.right", action: actions.openGitHub)
    }

    /// "PR과의 연결 끊기" changes nothing on GitHub and has an undo toast, but it is rare: it waits in this menu.
    private var moreMenu: some View {
        Menu {
            Button(L10n.t("hud.github.pr.footer.unlink"), action: actions.unlink)
        } label: {
            Image(systemName: "ellipsis")
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(DS.Colors.textSecondary)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(L10n.t("hud.github.pr.footer.more"))
        .accessibilityLabel(L10n.t("hud.github.pr.footer.more"))
    }

    private var checkedLabel: some View {
        Text(verbatim: presentation.checkedText)
            .font(PickyHUDTypography.meta)
            .foregroundColor(DS.Colors.textTertiary)
    }

    // MARK: Buttons

    enum PillRole { case primary, secondary }

    /// A row of a split button's menu.
    enum SplitMenuItem {
        case action(String, () -> Void)
        /// One of a set, the current one checked.
        case choice(String, checked: Bool, () -> Void)
        case divider
    }

    private func pill(_ titleKey: String, _ role: PillRole, shortcut: KeyboardShortcut? = nil, action: @escaping () -> Void) -> some View {
        pillText(L10n.t(titleKey), role, shortcut: shortcut, action: action)
    }

    private func pillText(_ title: String, _ role: PillRole, shortcut: KeyboardShortcut? = nil, isEnabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(verbatim: title)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(role == .primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
                .padding(.horizontal, DS.Spacing.space3)
                .padding(.vertical, DS.Spacing.space1)
                .background(Capsule().fill(role == .primary ? DS.Colors.accent : DS.Colors.surface1))
                .overlay(Capsule().stroke(role == .primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .keyboardShortcut(shortcut)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.45)
    }

    /// The left part runs the shown method (after the confirmation), the chevron picks another one the repository allows.
    private func mergeSplitButton(
        _ methods: PickyGithubPopoverPresentation.MergeMethods,
        primary: Bool,
        enabled: Bool,
        onRun: @escaping (PickyGithubMergeMethod) -> Void
    ) -> some View {
        let method = selectedMethod(methods)
        return splitButton(
            title: PickyGithubPopoverPresentation.methodLabel(method),
            primary: primary,
            enabled: enabled,
            menuLabel: L10n.t("hud.github.pr.merge.methodMenu"),
            run: { onRun(method) },
            menu: methods.allowed.count > 1 ? methods.allowed.map { allowed in
                SplitMenuItem.action(PickyGithubPopoverPresentation.methodLabel(allowed)) { chosenMethod = allowed }
            } : []
        )
    }

    /// Updating is the primary action when the base moved (unless the activity box has its own primary): the merge-commit update
    /// runs at once, the rebase asks first.
    private func updateSplitButton(primary: Bool) -> some View {
        splitButton(
            title: L10n.t("hud.github.pr.update"),
            primary: primary,
            enabled: true,
            menuLabel: L10n.t("hud.github.pr.update.methodMenu"),
            run: { actions.updateBranch(false) },
            menu: [.action(L10n.t("hud.github.pr.update.rebase")) { confirm = .rebaseUpdate }]
        )
    }

    private func splitButton(
        title: String,
        primary: Bool,
        enabled: Bool,
        menuLabel: String,
        run: @escaping () -> Void,
        menu: [SplitMenuItem]
    ) -> some View {
        let foreground = primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary
        return HStack(spacing: 0) {
            Button(action: run) {
                Text(verbatim: title)
                    .font(PickyHUDTypography.labelSemibold)
                    .padding(.leading, DS.Spacing.space3)
                    .padding(.trailing, menu.isEmpty ? DS.Spacing.space3 : DS.Spacing.space2)
                    .padding(.vertical, DS.Spacing.space1)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PickyGithubSplitPressStyle())
            .disabled(!enabled)
            if !menu.isEmpty {
                Rectangle().fill(foreground.opacity(0.3)).frame(width: 1, height: 14)
                Menu {
                    ForEach(Array(menu.enumerated()), id: \.offset) { _, item in
                        switch item {
                        case .action(let title, let run):
                            Button(title, action: run)
                        case .choice(let title, let checked, let run):
                            // A toggle in a menu is drawn with the system's check mark, and keeps the other rows aligned with it.
                            Toggle(title, isOn: Binding(get: { checked }, set: { _ in run() }))
                        case .divider:
                            Divider()
                        }
                    }
                } label: {
                    Image(systemName: "chevron.down")
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(foreground)
                        .padding(.horizontal, DS.Spacing.space2)
                        .padding(.vertical, DS.Spacing.space1)
                        .contentShape(Rectangle())
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .disabled(!enabled)
                .help(menuLabel)
                .accessibilityLabel(menuLabel)
            }
        }
        .foregroundColor(foreground)
        // The vertical padding is inside each label so the capsule's full height is clickable.
        .background(Capsule().fill(primary ? DS.Colors.accent : DS.Colors.surface1))
        .overlay(Capsule().stroke(primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
        // A disabled button answers neither the pointer nor a press: only an enabled one brightens on hover.
        .hoverAffordance(brightness: enabled ? 0.06 : 0)
        .opacity(enabled ? 1 : 0.45)
    }

    private func compactButton(_ titleKey: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: symbol).font(PickyHUDTypography.metaSemibold)
                Text(L10n.t(titleKey)).font(PickyHUDTypography.statusSemibold).lineLimit(1)
            }
            .fixedSize()
            .foregroundColor(DS.Colors.accentText)
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .background(Capsule().stroke(DS.Colors.borderSubtle, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }

    private func textAction(_ titleKey: String?, verbatim: String? = nil, symbol: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space1) {
                Text(verbatim: verbatim ?? L10n.t(titleKey ?? "")).font(PickyHUDTypography.statusSemibold)
                if let symbol { Image(systemName: symbol).font(PickyHUDTypography.metaSemibold).accessibilityHidden(true) }
            }
            .foregroundColor(DS.Colors.accentText)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }
}
