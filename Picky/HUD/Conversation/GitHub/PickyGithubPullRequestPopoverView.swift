//
//  PickyGithubPullRequestPopoverView.swift
//  Picky
//
//  The popover the PR chip opens (docs/github-connector-plan.md 5.5 and 5.6; target look:
//  .agents/skills/picky-swift-ui-mockup/references/github-connector/GitHubPullRequestHUDMockup.swift). The drawing is
//  `PickyGithubPopoverContent`, from a presentation and a few closures, so a render can show any state. `PickyGithubPullRequestPopover`
//  binds it to the session's model and the store.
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
    /// The height of the screen the popover is on, once the popover's window knows it.
    @State private var visibleScreenHeight: CGFloat?

    var body: some View {
        if let summary = model.primary {
            PickyGithubPopoverContent(
                summary: summary,
                presentation: PickyGithubPopoverPresentation.make(summary, inputs: model.popoverInputs),
                actions: actions(for: summary),
                screenVisibleHeight: visibleScreenHeight
            )
            .background(PickyGithubPopoverScreenReader(visibleHeight: $visibleScreenHeight))
        }
    }

    private func actions(for summary: PickyGithubPullRequestSummary) -> PickyGithubPopoverActions {
        let sessionID = model.sessionID
        return PickyGithubPopoverActions(
            later: { store.collapseActivity(sessionID: sessionID, summary: summary) },
            handOff: { store.handOff(sessionID: sessionID, summary: summary) },
            showConversation: onShowConversation,
            requestReview: { login in store.run(sessionID: sessionID, summary: summary, kind: .addReviewer, login: login) },
            merge: { method, deleteBranch, headSha in store.run(sessionID: sessionID, summary: summary, kind: .merge, method: method, headSha: headSha, deleteBranch: deleteBranch) },
            enableAutoMerge: { method, headSha in store.run(sessionID: sessionID, summary: summary, kind: .enableAutoMerge, method: method, headSha: headSha) },
            disableAutoMerge: { store.run(sessionID: sessionID, summary: summary, kind: .disableAutoMerge) },
            updateBranch: { rebase in store.run(sessionID: sessionID, summary: summary, kind: .updateBranch, rebase: rebase) },
            setAutoManage: { on, mode in store.setAutoManage(sessionID: sessionID, summary: summary, on: on, mode: mode) },
            openIntegrations: { store.openIntegrations(); onDismiss() },
            openGitHub: { store.openOnGitHub(sessionID: sessionID, summary: summary) },
            open: { store.open($0) },
            openJob: { store.open($0, as: .ciJob) },
            unlink: { store.unlink(sessionID: sessionID, summary: summary); onDismiss() }
        )
    }
}

/// Reads the visible height of the screen its window is on. Draws nothing and takes no clicks.
private struct PickyGithubPopoverScreenReader: NSViewRepresentable {
    @Binding var visibleHeight: CGFloat?

    func makeNSView(context: Context) -> ScreenReadingView {
        let view = ScreenReadingView()
        view.onScreen = { height in
            // A popover opening is no moment to change the view that is being measured: the next turn of the run loop is.
            DispatchQueue.main.async { if visibleHeight != height { visibleHeight = height } }
        }
        return view
    }

    func updateNSView(_ view: ScreenReadingView, context: Context) {}

    final class ScreenReadingView: NSView {
        var onScreen: ((CGFloat?) -> Void)?

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            onScreen?(window?.screen?.visibleFrame.height)
        }
    }
}

struct PickyGithubPopoverActions {
    var later: () -> Void = {}
    var handOff: () -> Void = {}
    var showConversation: () -> Void = {}
    var requestReview: (String) -> Void = { _ in }
    /// Method, delete-branch, and the commit the user confirmed: exactly that commit is sent to the Host.
    var merge: (PickyGithubMergeMethod, Bool, String) -> Void = { _, _, _ in }
    var enableAutoMerge: (PickyGithubMergeMethod, String) -> Void = { _, _ in }
    var disableAutoMerge: () -> Void = {}
    var updateBranch: (Bool) -> Void = { _ in }
    var setAutoManage: (Bool, PickyGithubResponseMode) -> Void = { _, _ in }
    var openIntegrations: () -> Void = {}
    var openGitHub: () -> Void = {}
    var open: (URL) -> Void = { _ in }
    /// A CI job's page, which may be an external service's.
    var openJob: (URL) -> Void = { _ in }
    var unlink: () -> Void = {}
}

// MARK: - Drawing

struct PickyGithubPopoverContent: View {
    let summary: PickyGithubPullRequestSummary
    let presentation: PickyGithubPopoverPresentation
    var actions = PickyGithubPopoverActions()
    /// The inline confirmation the render gallery starts in. Production starts with none.
    var initialConfirm: Confirm? = nil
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
                // One primary on the screen: while a merge or branch question is open, the activity box steps aside.
                if let event = presentation.event, confirm == nil { eventBox(event) }
            }
            .measuredAsFixedPart()
            if hasScrollingSections {
                if scrollLimit.isFinite {
                    // Reviews, threads, CI, merge, and auto-management scroll; the parts above and the footer do not.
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
            VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                divider
                footer
            }
            .measuredAsFixedPart()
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
            if presentation.showsPullRequestSections {
                divider
                reviewsSection
                if let threads = presentation.threads {
                    divider
                    threadsSection(threads)
                }
                if let ci = presentation.ci {
                    divider
                    ciSection(ci)
                }
                divider
                mergeSection
            }
            if showsFollowSection {
                divider
                followSection
            }
        }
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

    /// "Pickle에게 맡기기" was refused and there is no activity left to hang the failure on: it sits on its own at the top.
    private func standaloneHandOffFailureBox(_ failure: PickyGithubPopoverPresentation.HandOffFailure) -> some View {
        handOffFailureBox(failure)
            .padding(DS.Spacing.space2)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.destructive.opacity(0.08)))
    }

    private var divider: some View { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }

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
                Text(L10n.t(stateKey(presentation.header.state)))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(presentation.header.state.color)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, DS.Spacing.space1)
                    .background(Capsule().fill(presentation.header.state.color.opacity(0.10)))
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
                EmptyView()
            case .manual:
                if event.showsHandOffCaption {
                    Text(L10n.t("hud.github.pr.event.handOff.caption"))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                PickyGithubButtonRow {
                    pill("hud.github.pr.event.later", .secondary, action: actions.later)
                    pill("hud.github.pr.event.handOff", .primary, action: actions.handOff)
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
                pill("hud.github.pr.event.handOff", .primary, action: actions.handOff)
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                HStack(alignment: .center, spacing: DS.Spacing.space2) {
                    eventDot
                    collapsedText(event)
                }
                PickyGithubButtonRow { pill("hud.github.pr.event.handOff", .primary, action: actions.handOff) }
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

    // MARK: Sections

    private func section<Content: View>(_ titleKey: String, trailing: String?, trailingColor: Color, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack {
                Text(L10n.t(titleKey))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if let trailing, !trailing.isEmpty {
                    Text(verbatim: trailing)
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(trailingColor)
                }
            }
            content()
        }
    }

    // MARK: Reviews

    private var reviewsSection: some View {
        let state = presentation.reviewState
        let trailing = state.labelKey.map { L10n.t($0) }
        return section("hud.github.pr.section.reviews", trailing: trailing, trailingColor: state.color) {
            if presentation.reviewers.isEmpty {
                Text(L10n.t("hud.github.pr.reviews.none"))
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
            }
            ForEach(presentation.reviewers) { reviewerRow($0) }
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

    private func threadsSection(_ threads: PickyGithubPopoverPresentation.ThreadsSection) -> some View {
        section(
            "hud.github.pr.section.threads",
            trailing: L10n.t("hud.github.pr.threads.summary", Int64(threads.unresolved), Int64(threads.total)),
            trailingColor: DS.Colors.textSecondary
        ) {
            ForEach(threads.rows) { threadRow($0) }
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

    private func ciSection(_ ci: PickyGithubPopoverPresentation.CISection) -> some View {
        section("hud.github.pr.section.ci", trailing: ci.summary, trailingColor: ci.state.color) {
            ForEach(ci.rows) { ciRow($0) }
        }
    }

    @ViewBuilder
    private func ciRow(_ row: PickyGithubPopoverPresentation.CIRow) -> some View {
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

    // MARK: Merge

    @ViewBuilder private var mergeSection: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if let line = presentation.mergeLine {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Image(systemName: mergeSymbol(line.tone))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(mergeColor(line.tone))
                        .frame(width: 14)
                        .accessibilityHidden(true)
                    Text(verbatim: line.text)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let failure = presentation.failure { failureBox(failure) }
            if let working = presentation.working {
                HStack(spacing: DS.Spacing.space2) {
                    ProgressView().controlSize(.mini)
                    Text(verbatim: working)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                }
            } else {
                mergeButtons
            }
        }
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

    @ViewBuilder private var mergeButtons: some View {
        switch presentation.mergeArea {
        case .none:
            EmptyView()

        case .merge(let methods, let isPrimary):
            if case .merge(let method, let pinnedHead)? = confirm {
                mergeQuestion(method: method, pinnedHead: pinnedHead, methods: methods, isAuto: false)
            } else {
                PickyGithubButtonRow {
                    mergeSplitButton(methods, primary: isPrimary, enabled: true) { confirm = .merge($0, headSha: summary.headSha) }
                }
            }

        case .blocked(let methods, let offersAutoMerge):
            if case .autoMerge(let method, let pinnedHead)? = confirm {
                mergeQuestion(method: method, pinnedHead: pinnedHead, methods: methods, isAuto: true)
            } else {
                PickyGithubButtonRow {
                    if offersAutoMerge {
                        pill("hud.github.pr.autoMerge.enable", .secondary) { confirm = .autoMerge(selectedMethod(methods), headSha: summary.headSha) }
                    }
                    mergeSplitButton(methods, primary: false, enabled: false) { _ in }
                }
                if offersAutoMerge { autoMergeCaption }
            }

        case .autoMergeOn(let by, let canDisable):
            // The title, who turned it on, and the button share the first row; the long caption gets the full width under them.
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Image(systemName: "arrow.triangle.merge")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.info)
                        .frame(width: 14)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L10n.t("hud.github.pr.autoMerge.on"))
                            .font(PickyHUDTypography.labelSemibold)
                            .foregroundColor(DS.Colors.textPrimary)
                        Text(L10n.t("hud.github.pr.autoMerge.by", by))
                            .font(PickyHUDTypography.status)
                            .foregroundColor(DS.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                    if canDisable {
                        pill("hud.github.pr.autoMerge.disable", .secondary, action: actions.disableAutoMerge)
                    }
                }
                autoMergeCaption
                    .padding(.leading, 14 + DS.Spacing.space2)
            }

        case .updateBranch(let methods, let isPrimary):
            if confirm == .rebaseUpdate {
                rebaseConfirmBox
            } else {
                PickyGithubButtonRow {
                    mergeSplitButton(methods, primary: false, enabled: false) { _ in }
                    updateSplitButton(primary: isPrimary)
                }
            }
        }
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

    private var followSection: some View {
        let follow = presentation.follow
        let locked = follow.lock != nil
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L10n.t("hud.github.pr.follow.title"))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(locked ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                    Text(followNote(follow))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Toggle(L10n.t("hud.github.pr.follow.title"), isOn: Binding(
                    get: { follow.isOn && !locked },
                    set: { actions.setAutoManage($0, follow.mode) }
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
            } else if follow.isOn, follow.lock == nil {
                if follow.isPaused { pausedRow(follow) }
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Picker(L10n.t("hud.github.pr.follow.mode"), selection: Binding(
                        get: { follow.mode },
                        set: { actions.setAutoManage(true, $0) }
                    )) {
                        Text(L10n.t("hud.github.pr.follow.mode.ask")).tag(PickyGithubResponseMode.ask)
                        Text(L10n.t("hud.github.pr.follow.mode.act")).tag(PickyGithubResponseMode.act)
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .controlSize(.small)
                    .fixedSize()
                    Text(L10n.t(follow.mode == .ask ? "hud.github.pr.follow.mode.ask.detail" : "hud.github.pr.follow.mode.act.detail"))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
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
            textAction("hud.github.pr.follow.resume", symbol: nil) { actions.setAutoManage(true, follow.mode) }
        }
    }

    private func followNote(_ follow: PickyGithubPopoverPresentation.Follow) -> String {
        guard case .finished(let until, let merged)? = follow.lock else { return L10n.t("hud.github.pr.follow.detail") }
        let base = L10n.t(merged ? "hud.github.pr.follow.finished.merged" : "hud.github.pr.follow.finished.closed")
        guard let until else { return base }
        let formatter = DateFormatter()
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.setLocalizedDateFormatFromTemplate("MMMd")
        return base + " " + L10n.t("hud.github.pr.follow.finished.until", formatter.string(from: until))
    }

    // MARK: Footer

    private var footer: some View {
        // Side by side when they fit, else the two actions on one line and the time under them.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DS.Spacing.space3) {
                footerActions
                Spacer(minLength: 0)
                checkedLabel
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                HStack(spacing: DS.Spacing.space3) { footerActions }
                checkedLabel
            }
        }
    }

    @ViewBuilder private var footerActions: some View {
        textAction("hud.github.pr.footer.openOnGitHub", symbol: "arrow.up.right", action: actions.openGitHub)
        Button(action: actions.unlink) {
            Text(L10n.t("hud.github.pr.footer.unlink"))
                .font(PickyHUDTypography.statusSemibold)
                .foregroundColor(DS.Colors.textSecondary)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }

    private var checkedLabel: some View {
        Text(verbatim: presentation.checkedText)
            .font(PickyHUDTypography.meta)
            .foregroundColor(DS.Colors.textTertiary)
    }

    // MARK: Buttons

    enum PillRole { case primary, secondary }

    private func pill(_ titleKey: String, _ role: PillRole, shortcut: KeyboardShortcut? = nil, action: @escaping () -> Void) -> some View {
        pillText(L10n.t(titleKey), role, shortcut: shortcut, action: action)
    }

    private func pillText(_ title: String, _ role: PillRole, shortcut: KeyboardShortcut? = nil, action: @escaping () -> Void) -> some View {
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
                (PickyGithubPopoverPresentation.methodLabel(allowed), { chosenMethod = allowed })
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
            menu: [(L10n.t("hud.github.pr.update.rebase"), { confirm = .rebaseUpdate })]
        )
    }

    private func splitButton(
        title: String,
        primary: Bool,
        enabled: Bool,
        menuLabel: String,
        run: @escaping () -> Void,
        menu: [(String, () -> Void)]
    ) -> some View {
        let foreground = primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary
        return HStack(spacing: 0) {
            Button(action: run) {
                Text(verbatim: title)
                    .font(PickyHUDTypography.labelSemibold)
                    .padding(.leading, DS.Spacing.space3)
                    .padding(.trailing, menu.isEmpty ? DS.Spacing.space3 : DS.Spacing.space2)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PickyGithubSplitPressStyle())
            .disabled(!enabled)
            if !menu.isEmpty {
                Rectangle().fill(foreground.opacity(0.3)).frame(width: 1, height: 14)
                Menu {
                    ForEach(Array(menu.enumerated()), id: \.offset) { _, item in
                        Button(item.0, action: item.1)
                    }
                } label: {
                    Image(systemName: "chevron.down")
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(foreground)
                        .padding(.horizontal, DS.Spacing.space2)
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
        .padding(.vertical, DS.Spacing.space1)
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

/// Buttons right-aligned side by side, or one under the other when they do not fit the width (a larger font, a longer English label).
private struct PickyGithubButtonRow<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DS.Spacing.space2) {
                Spacer(minLength: 0)
                content()
            }
            VStack(alignment: .trailing, spacing: DS.Spacing.space2) {
                content()
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}

/// The press of a split button's left part: a little dimmer while held. A disabled button does not change.
private struct PickyGithubSplitPressStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(isEnabled && configuration.isPressed ? 0.7 : 1)
    }
}

/// The height of one part of the popover that does not scroll. The parts add up; the scrolling middle gets what the screen has left.
private struct PickyGithubPopoverFixedHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value += nextValue()
    }
}

private extension View {
    func measuredAsFixedPart() -> some View {
        background(
            GeometryReader { proxy in
                Color.clear.preference(key: PickyGithubPopoverFixedHeightKey.self, value: proxy.size.height)
            }
        )
    }
}
