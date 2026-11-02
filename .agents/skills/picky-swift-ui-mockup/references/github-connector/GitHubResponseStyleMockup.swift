import AppKit
import SwiftUI
@testable import Picky

// Proposal only: customizable PR response instructions ("대응 방식"). Production code is unchanged.
//
// Today a hand-off to a Pickle is an auto-built context header (PR, what came in, link) plus one fixed sentence per mode
// (ask / act) plus a fixed boundary sentence (agentd/src/host/github/pr-handoff-message.ts). The proposal: Picky keeps attaching
// the header, and the user writes only how the Pickle responds. The two modes become built-in styles that ship with their current
// text (boundary included, editable, resettable), and users can add their own.
//
// What is production here and what is drawn here:
// - Hub card: the production tokens and pieces (PickyHubTheme, PickyHubButton, PickyHubBadgePill, PickyHubModalHeader,
//   PickyHubInputChrome, pickyHubCard, PickyHubConnectorStateLabel) and production copy for the card's unchanged text. The card
//   body is redrawn because the production `PickyHubGithubCardContent` has no slot between the switch and the followed list.
//   The followed rows are `PickyHubGithubFollowedRow.make` (production) drawn like the production row button (private).
// - PR popover: production `PickyGithubPopoverPresentation` (what the popover says), `DS` and `PickyHUDTypography`. The popover
//   is redrawn because its sections are private to `PickyGithubPopoverContent`; only the event box and the auto-management
//   section are proposed, the rest follows production. Scenes 00a and 00b are the production `PickyGithubPopoverContent`,
//   drawn for comparison.
// - Summaries mirror PickyTests/PickyGithubPullRequestFixtures.swift (the harness links only the rasterizer and the fake client).
// - Static only: no hover, focus, caret, native menu, or typing. Input fields are static text in the production input chrome.

// MARK: - Copy

/// Korean first, English for the scenes that ask for it. Copy that exists in production is read through `L10n`.
enum Copy {
    static var english = false
    static func t(_ ko: String, _ en: String) -> String { english ? en : ko }
}

// MARK: - Fixtures

/// Mirrors `PickyGithubFixtures` (PickyTests/PickyGithubPullRequestFixtures.swift).
enum F {
    static let now = Date(timeIntervalSince1970: 1_800_000_000)

    static func ci(_ state: PickyGithubCIState = .absent, total: Int = 0, passed: Int = 0, failing: Int = 0, running: Int = 0) -> PickyGithubPullRequestSummary.CI {
        .init(state: state, total: total, passed: passed, failing: failing, running: running)
    }

    static func reviewer(_ login: String, _ verdict: PickyGithubReviewVerdict, stale: Bool = false) -> PickyGithubReviewer {
        .init(login: login, verdict: verdict, reviewedBeforeHead: stale)
    }

    static func activity(
        _ kind: PickyGithubActivity.Kind = .review,
        actor: String? = "lee-lead",
        reviews: Int = 1,
        comments: Int = 0,
        ciFailures: Int = 0,
        failingJob: String? = nil,
        ciAttempts: Int? = nil,
        at: Date = F.now.addingTimeInterval(-120),
        handling: PickyGithubActivity.Handling = .none
    ) -> PickyGithubActivity {
        .init(
            kind: kind, actor: actor, counts: .init(reviews: reviews, comments: comments, ciFailures: ciFailures),
            failingJob: failingJob, ciAttempts: ciAttempts, at: at, handling: handling
        )
    }

    static func summary(
        repo: String = "orbitlab/api",
        number: Int = 812,
        title: String = "결제 캐시 플래그 정리",
        state: PickyGithubPullRequestState = .open,
        isDraft: Bool = false,
        headRef: String = "feat/payment-cache-flag",
        baseRef: String = "main",
        headSha: String = "9fceb02d0ae598e95dc970b74767f19372d61af8",
        reviewDecision: PickyGithubReviewDecision = .undecided,
        reviewers: [PickyGithubReviewer] = [],
        requestedReviewers: [String] = [],
        unresolved: Int = 0,
        threadsTotal: Int = 0,
        ci: PickyGithubPullRequestSummary.CI = F.ci(),
        mergeState: PickyGithubMergeStateStatus = .unknown,
        mergeMethods: [PickyGithubMergeMethod] = [.merge, .squash],
        defaultMergeMethod: PickyGithubMergeMethod = .squash,
        autoMergeAllowed: Bool = true,
        autoManage: Bool = false,
        responseStyleId: String = "ask",
        responseStyleName: String = "물어보고 대응",
        activity: PickyGithubActivity? = nil
    ) -> PickyGithubPullRequestSummary {
        PickyGithubPullRequestSummary(
            repo: repo, number: number, title: title,
            url: URL(string: "https://github.com/\(repo)/pull/\(number)")!,
            state: state, isDraft: isDraft, headRef: headRef, baseRef: baseRef, headSha: headSha,
            reviewDecision: reviewDecision, reviewers: reviewers, requestedReviewers: requestedReviewers,
            threads: .init(unresolved: unresolved, total: threadsTotal), ci: ci, mergeStateStatus: mergeState,
            autoMerge: nil,
            repository: .init(mergeMethods: mergeMethods, defaultMergeMethod: defaultMergeMethod, deleteBranchOnMerge: false, autoMergeAllowed: autoMergeAllowed),
            viewerCanWrite: true, origin: .auto, autoManage: autoManage, responseStyleId: responseStyleId, responseStyleName: responseStyleName,
            autoManagePaused: false, followUntil: nil, activity: activity, checkedAt: F.now.addingTimeInterval(-60),
            unreadable: nil
        )
    }

    static func detail(for summary: PickyGithubPullRequestSummary, ciJobs: [PickyGithubCIJob], passedCount: Int) -> PickyGithubPullRequestDetail {
        PickyGithubPullRequestDetail(
            commandId: nil, sessionId: "s", repo: summary.repo, number: summary.number, threads: [],
            unresolvedTotal: summary.threads.unresolved, threadsTotal: summary.threads.total, moreThreads: 0,
            ciJobs: ciJobs, passedCount: passedCount, checkedAt: now
        )
    }
}

// MARK: - Response styles

/// The proposed model: a name and the instruction Picky sends after its own header. Built-ins carry today's text (boundary included).
struct ResponseStyle: Identifiable {
    let id: String
    let isBuiltIn: Bool
    let nameKo: String
    let nameEn: String
    let textKo: String
    let textEn: String

    var name: String { Copy.t(nameKo, nameEn) }
    var text: String { Copy.t(textKo, textEn) }

    // The boundary sentence of pr-handoff-message.ts (HAND_OFF_BOUNDARY), which every message ends with today.
    private static let boundaryKo = "PR을 병합하거나 닫지 말고, force push나 기준 브랜치 변경도 하지 마세요. 리뷰 대화를 해결 처리하지 마세요. 설계 결정이 필요하거나 이 PR 밖의 작업을 요구하면 코드를 바꾸지 말고 사용자에게 물어보세요."
    private static let boundaryEn = "Never merge the pull request, close it, force-push, or change its base branch. Do not resolve review threads. If a review needs a design decision or asks for work outside this pull request, ask the user instead of changing code."

    static let ask = ResponseStyle(
        id: "ask", isBuiltIn: true, nameKo: "물어보고 대응", nameEn: "Ask first",
        textKo: "리뷰와 코멘트를 읽은 뒤, 코드를 고치기 전에 ask_user_question으로 어떻게 대응할지 사용자에게 물어보세요. " + boundaryKo,
        textEn: "Read it, then ask the user how to respond with ask_user_question before you change any code. " + boundaryEn
    )
    static let act = ResponseStyle(
        id: "act", isBuiltIn: true, nameKo: "알아서 대응", nameEn: "Act on its own",
        textKo: "이 PR의 리뷰와 CI 범위 안에서 처리하세요. 요청받은 내용을 고치고, 커밋하고, push하고, 고친 대화에는 답글을 남기고, 리뷰를 다시 요청하세요. " + boundaryKo,
        textEn: "Handle it inside this pull request's review and CI scope: fix what is asked, commit, push, reply on the threads you fixed, and re-request review. " + boundaryEn
    )
    static let ciOnly = ResponseStyle(
        id: "ci", isBuiltIn: false, nameKo: "CI만 고치기", nameEn: "Fix CI only",
        textKo: "실패한 CI 작업의 로그를 gh로 읽고, 원인을 고쳐 커밋하고 push하세요. 리뷰와 코멘트에는 답하지 말고 그 때문에 코드를 바꾸지도 마세요. " + boundaryKo,
        textEn: "Read the failing CI job's log with gh, fix the cause, commit, and push. Do not answer reviews or comments, and do not change code because of them. " + boundaryEn
    )

    static let all = [ask, act, ciOnly]
    static let defaultStyle = ask
}

/// The header Picky attaches itself (what `buildHandOffMessage` writes before the closing line), shortened for the preview.
enum AutoHeader {
    static var line: String {
        Copy.t("PR #482 새 활동 · 리뷰 1개 · 코멘트 3개 · CI lint 실패 · 링크",
               "PR #482 new activity · 1 review · 3 comments · CI lint failed · link")
    }
}

enum MockAssets {
    /// The harness bundle has no asset catalog; read the logo from the Debug Picky.app the module came from.
    static let pickyApp: Bundle? = {
        let dd = ProcessInfo.processInfo.environment["PICKY_DERIVED_DATA_PATH"]
            ?? (NSHomeDirectory() + "/Library/Caches/Picky/AgentDD")
        return Bundle(path: dd + "/Build/Products/Debug/Picky.app")
    }()
    static func image(_ name: String) -> NSImage? { pickyApp?.image(forResource: name) }
}

// MARK: - Hub: GitHub card with the response-style section (scene 1)

struct StylesCard: View {
    let presentation: PickyGithubCardPresentation
    let styles: [ResponseStyle]
    let defaultID: String
    let rows: [PickyHubGithubFollowedRow]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Text(verbatim: L10n.t("hub.github.summary"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, PickyHubTheme.Spacing.field)
            watchToggle.padding(.top, PickyHubTheme.Spacing.field)
            stylesSection.padding(.top, PickyHubTheme.Spacing.field)
            followed.padding(.top, PickyHubTheme.Spacing.field)
            if let tool = presentation.toolLine {
                Text(verbatim: tool)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }

    private var header: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            Group {
                if let logo = MockAssets.image("github-logo") {
                    Image(nsImage: logo).renderingMode(.original).resizable().scaledToFit()
                } else {
                    Text(Image(systemName: "chevron.left.forwardslash.chevron.right")).foregroundColor(.black)
                }
            }
            .frame(width: 22, height: 22)
            .frame(width: 34, height: 34)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).fill(Color.white))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).stroke(Color.black.opacity(0.12), lineWidth: 1))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "GitHub")
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                if let label = presentation.stateLabel {
                    PickyHubConnectorStateLabel(label: label)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var watchToggle: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: L10n.t("hub.github.watch.title"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: L10n.t("hub.github.watch.detail"))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Toggle(L10n.t("hub.github.watch.title"), isOn: .constant(true))
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(PickyHubTheme.Colors.action)
        }
    }

    // MARK: New section

    private var stylesSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: Copy.t("대응 방식", "How to respond"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: Copy.t("새 활동을 맡길 때 Pickle에게 함께 보내는 지시예요. PR 정보는 Picky가 붙여요.",
                                      "The instruction sent to the Pickle with new activity. Picky adds the PR details."))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 6) {
                ForEach(styles) { StyleRow(style: $0, isDefault: $0.id == defaultID) }
            }
            .padding(.top, PickyHubTheme.Spacing.related + 2)
            PickyHubButton(title: Copy.t("대응 방식 추가", "Add response style"), role: .secondary, systemImage: "plus", titleIsLiteral: true) {}
                .padding(.top, PickyHubTheme.Spacing.related + 2)
        }
    }

    // MARK: Production list, drawn like the production row button

    private var followed: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: L10n.t("hub.github.followed.heading", Int64(rows.count)))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            ForEach(rows) { FollowedRowView(row: $0) }
        }
    }
}

struct StyleRow: View {
    let style: ResponseStyle
    let isDefault: Bool

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: style.name)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                    if isDefault { PickyHubBadgePill(text: Copy.t("기본", "Default")) }
                }
                Text(verbatim: style.text)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer(minLength: 6)
            Text(Image(systemName: "pencil"))
                .pickyFont(size: 12, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 24, height: 24)
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.canvas))
        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 1))
    }
}

/// The production followed-row look (PickyHubGithubFollowedRowButton is private), from the production row model.
struct FollowedRowView: View {
    let row: PickyHubGithubFollowedRow

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Text(Image(systemName: "arrow.triangle.pull"))
                .pickyFont(size: 12, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: "#\(row.number) \(row.title)")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Text(verbatim: row.detail)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: 6)
            HStack(spacing: 4) {
                if row.hasUnreadActivity { Circle().fill(DS.Colors.accent).frame(width: 6, height: 6) }
                Text(Image(systemName: row.status.symbol))
                    .pickyFont(size: 11, weight: .medium)
                    .foregroundColor(color(row.status.tone))
                Text(verbatim: row.status.text)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            .fixedSize()
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.canvas))
        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 1))
    }

    private func color(_ tone: PickyHubGithubFollowedRow.Tone) -> Color {
        switch tone {
        case .neutral: PickyHubTheme.Colors.textTertiary
        case .warning: PickyHubTheme.Colors.warning
        case .success: PickyHubTheme.Colors.success
        }
    }
}

// MARK: - Hub: edit modal (scenes 2 and 3)

struct StyleEditDialog: View {
    enum Mode { case builtIn, newCustom }
    let mode: Mode
    let name: String
    let text: String
    let useAsDefault: Bool
    /// The instruction field has keyboard focus (the style is being written).
    var writing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(
                meta: mode == .builtIn ? Copy.t("기본 제공", "Built in") : nil,
                title: mode == .builtIn ? Copy.t("대응 방식 편집", "Edit response style") : Copy.t("대응 방식 추가", "Add response style"),
                onClose: {}
            )
            fieldLabel(Copy.t("이름", "Name"))
                .padding(.top, PickyHubTheme.Spacing.field)
            Text(verbatim: name)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .pickyHubInputChrome(isFocused: false)
                .padding(.top, 6)
            instructionHeader
                .padding(.top, PickyHubTheme.Spacing.field)
            Text(verbatim: text)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 96, alignment: .topLeading)
                .pickyHubInputChrome(isFocused: writing, isMultiline: true)
                .padding(.top, 6)
            checkbox
                .padding(.top, PickyHubTheme.Spacing.field)
            preview
                .padding(.top, PickyHubTheme.Spacing.field)
            Text(verbatim: Copy.t("리뷰 본문은 넣지 않아요. Pickle이 gh로 직접 읽어요.", "Review text is not included. The Pickle reads it with gh."))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
            footer
                .padding(.top, PickyHubTheme.Spacing.field)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private func fieldLabel(_ title: String) -> some View {
        Text(verbatim: title)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
    }

    private var instructionHeader: some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            fieldLabel(Copy.t("지시", "Instruction"))
            Spacer(minLength: 0)
            if mode == .builtIn {
                HStack(spacing: 4) {
                    Text(Image(systemName: "arrow.counterclockwise"))
                        .pickyFont(size: 11, weight: .medium)
                    Text(verbatim: Copy.t("기본값으로 되돌리기", "Reset to default"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                }
                .foregroundColor(PickyHubTheme.Colors.action)
            }
        }
    }

    /// Drawn like the Google dialog's check box (its toggle style is private).
    private var checkbox: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(Image(systemName: useAsDefault ? "checkmark.square.fill" : "square"))
                .pickyFont(size: 15, weight: .regular)
                .foregroundColor(useAsDefault ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
            Text(verbatim: Copy.t("기본 대응 방식으로 쓰기", "Use as the default style"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Spacer(minLength: 0)
        }
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: Copy.t("Pickle이 받는 메시지", "What the Pickle receives"))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            // The two parts are told apart by tone and the divider alone, with no sub-labels.
            Text(verbatim: AutoHeader.line)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            Text(verbatim: text)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
    }

    private var footer: some View {
        HStack(spacing: 8) {
            if mode == .newCustom {
                Text(verbatim: Copy.t("삭제", "Delete"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .padding(.horizontal, DS.Spacing.space1)
                    .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            }
            Spacer(minLength: 0)
            PickyHubButton(title: Copy.t("취소", "Cancel"), role: .secondary, titleIsLiteral: true) {}
            PickyHubButton(title: Copy.t("저장", "Save"), role: .primary, titleIsLiteral: true) {}
        }
    }
}

/// The dialog on the modal's own surface over the Hub's backdrop, as `PickyHubModalOverlay` draws it, without its entrance animation and drop shadow (the offscreen
/// shadow smudged the dialog's own content).
struct ModalFrame<Content: View>: View {
    let content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        content
            .frame(width: 540)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).fill(PickyHubTheme.Colors.modal))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).stroke(PickyHubTheme.Colors.border, lineWidth: 1))
            .padding(PickyHubTheme.Spacing.group)
            .frame(maxWidth: .infinity)
            .background(PickyHubTheme.Colors.canvas.overlay(PickyHubTheme.Colors.modalBackdrop))
    }
}

// MARK: - HUD: PR popover (scenes 4 to 6)

/// What the proposal changes in the popover.
enum EventVariant {
    /// No activity box.
    case none
    /// A new activity the user may hand over: split button, optionally its menu open.
    case manual(menuOpen: Bool)
    /// "직접 써서 맡기기…": the box expands with a field.
    case compose
}

struct ProposedPopover: View {
    let summary: PickyGithubPullRequestSummary
    let presentation: PickyGithubPopoverPresentation
    let event: EventVariant
    let styles: [ResponseStyle]
    let defaultStyle: ResponseStyle

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            header
            if let box = presentation.event, !isNone { eventBox(box).zIndex(1) }
            divider
            reviewsSection
            if let ci = presentation.ci {
                divider
                ciSection(ci)
            }
            divider
            mergeSection
            divider
            followSection
            divider
            footer
        }
        .padding(DS.Spacing.space3)
        .frame(width: PickyGithubPopoverContent.width, alignment: .leading)
        // The outline sits under the content, not over it, so the open menu is not crossed by the popover's edge.
        .background {
            RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2)
                .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        }
    }

    private var isNone: Bool { if case .none = event { true } else { false } }
    private var divider: some View { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }

    // MARK: Header (production drawing)

    private var header: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Text(verbatim: "#\(presentation.header.number)")
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(presentation.header.state.color)
                Text(verbatim: presentation.header.title)
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: DS.Spacing.space2) {
                Text(verbatim: L10n.t("hud.context.pr.state.open"))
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
    }

    // MARK: New activity (proposed)

    private func eventBox(_ box: PickyGithubPopoverPresentation.Event) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Circle().fill(DS.Colors.accent).frame(width: 6, height: 6)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: box.title)
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(verbatim: box.detail)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            switch event {
            case .none:
                EmptyView()
            case .manual(let menuOpen):
                // Replaces the production caption, which says the Pickle "is told not to merge or close": with editable
                // styles that sentence is the style's own text now.
                Text(verbatim: Copy.t("\(defaultStyle.name) 방식으로 맡겨요.", "Uses the \(defaultStyle.name) style."))
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                buttonRow {
                    pill(L10n.t("hud.github.pr.event.later"), .secondary)
                    // A pull-down opens under the button, its leading edge on the button's. It is a window of its own natively, so
                    // it may reach past the popover (the scene leaves room on the right).
                    handOffSplitButton
                        .overlay(alignment: .topLeading) {
                            if menuOpen {
                                VStack(alignment: .leading, spacing: 0) {
                                    Color.clear.frame(width: 1, height: 32)
                                    styleMenu.fixedSize()
                                }
                            }
                        }
                }
            case .compose:
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text(verbatim: Copy.t("이번에만 보낼 지시", "Instruction for this time only"))
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(verbatim: defaultStyle.text)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textPrimary)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(DS.Spacing.space2)
                        .frame(maxWidth: .infinity, minHeight: 56, alignment: .topLeading)
                        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
                        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.accent, lineWidth: 1))
                    Text(verbatim: Copy.t("PR 정보는 Picky가 붙여요.", "Picky adds the PR details."))
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                }
                buttonRow {
                    pill(Copy.t("취소", "Cancel"), .secondary)
                    pill(Copy.t("이번만 이렇게 맡기기", "Hand over this time only"), .primary)
                }
            }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.accentSubtle))
    }

    /// Production `splitButton` geometry, with the hand-over as the main part and the style menu behind the chevron.
    private var handOffSplitButton: some View {
        HStack(spacing: 0) {
            Text(verbatim: L10n.t("hud.github.pr.event.handOff"))
                .font(PickyHUDTypography.labelSemibold)
                .padding(.leading, DS.Spacing.space3)
                .padding(.trailing, DS.Spacing.space2)
            Rectangle().fill(DS.Colors.textOnAccent.opacity(0.3)).frame(width: 1, height: 14)
            Image(systemName: "chevron.down")
                .font(PickyHUDTypography.metaSemibold)
                .padding(.horizontal, DS.Spacing.space2)
        }
        .foregroundColor(DS.Colors.textOnAccent)
        .padding(.vertical, DS.Spacing.space1)
        .background(Capsule().fill(DS.Colors.accent))
    }

    /// A static stand-in for the native menu (NSMenu cannot render offscreen): the styles with the default checked, a divider,
    /// and the one-off option.
    private var styleMenu: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(styles) { style in
                menuItem(style.name, checked: style.id == defaultStyle.id)
            }
            Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1).padding(.vertical, 4).padding(.horizontal, 6)
            menuItem(Copy.t("직접 써서 맡기기…", "Write one and hand over…"), checked: false)
        }
        .padding(.vertical, 5)
        .frame(width: 176, alignment: .leading)
        // An opaque base under the surface token: a menu does not show what it covers.
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color(nsColor: .windowBackgroundColor)))
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(DS.Colors.surface2))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        .shadow(color: .black.opacity(0.28), radius: 10, y: 6)
    }

    private func menuItem(_ title: String, checked: Bool) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "checkmark")
                .font(PickyHUDTypography.metaSemibold)
                .opacity(checked ? 1 : 0)
                .frame(width: 12)
            Text(verbatim: title)
                .font(PickyHUDTypography.body)
            Spacer(minLength: 0)
        }
        .foregroundColor(DS.Colors.textPrimary)
        .padding(.horizontal, 10)
        .padding(.vertical, 3)
    }

    // MARK: Sections (production drawing, condensed)

    private func section<Content: View>(_ title: String, trailing: String?, trailingColor: Color, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack {
                Text(verbatim: title)
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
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

    private var reviewsSection: some View {
        let state = presentation.reviewState
        return section(L10n.t("hud.github.pr.section.reviews"), trailing: state.labelKey.map { L10n.t($0) }, trailingColor: state.color) {
            ForEach(presentation.reviewers) { reviewerRow($0) }
        }
    }

    private func reviewerRow(_ row: PickyGithubPopoverPresentation.ReviewerRow) -> some View {
        let pending = row.request == .requested
        let color: Color = {
            switch row.verdict {
            case .approved?: DS.Colors.successText
            case .changesRequested?: DS.Colors.warningText
            default: DS.Colors.textSecondary
            }
        }()
        let symbol: String = {
            switch row.verdict {
            case .approved?: "checkmark.circle.fill"
            case .changesRequested?: "arrow.uturn.backward.circle.fill"
            case .commented?: "text.bubble"
            case .dismissed?: "minus.circle"
            case nil: "eye"
            }
        }()
        return HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: pending ? "clock" : symbol)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(pending ? DS.Colors.textTertiary : color)
                .frame(width: 14)
            Text(verbatim: "@\(row.login)")
                .font(PickyHUDTypography.labelMedium)
                .foregroundColor(DS.Colors.textPrimary)
                .lineLimit(1)
            Spacer(minLength: 0)
            if pending {
                Text(verbatim: L10n.t("hud.github.pr.reviews.requested"))
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(DS.Colors.textTertiary)
            } else if let verdict = row.verdict {
                Text(verbatim: PickyGithubPopoverPresentation.reviewerStatusLabel(verdict))
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(color)
            }
        }
    }

    private func ciSection(_ ci: PickyGithubPopoverPresentation.CISection) -> some View {
        section(L10n.t("hud.github.pr.section.ci"), trailing: ci.summary, trailingColor: ci.state.color) {
            ForEach(ci.rows) { row in
                let (symbol, color): (String, Color) = {
                    switch row.kind {
                    case .failing: ("xmark", DS.Colors.destructiveText)
                    case .running: ("circle.dotted", DS.Colors.info)
                    case .passed: ("checkmark", DS.Colors.successText)
                    }
                }()
                HStack(spacing: DS.Spacing.space2) {
                    Image(systemName: symbol)
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(color)
                        .frame(width: 14)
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
                    }
                }
            }
        }
    }

    private var mergeSection: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if let line = presentation.mergeLine {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Image(systemName: line.tone == .waiting ? "clock" : "hand.raised")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(line.tone == .waiting ? DS.Colors.info : DS.Colors.warningText)
                        .frame(width: 14)
                    Text(verbatim: line.text)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            // Blocked: the merge button is a disabled secondary split button.
            buttonRow {
                HStack(spacing: 0) {
                    Text(verbatim: PickyGithubPopoverPresentation.methodLabel(.squash))
                        .font(PickyHUDTypography.labelSemibold)
                        .padding(.leading, DS.Spacing.space3)
                        .padding(.trailing, DS.Spacing.space2)
                    Rectangle().fill(DS.Colors.textPrimary.opacity(0.3)).frame(width: 1, height: 14)
                    Image(systemName: "chevron.down")
                        .font(PickyHUDTypography.metaSemibold)
                        .padding(.horizontal, DS.Spacing.space2)
                }
                .foregroundColor(DS.Colors.textPrimary)
                .padding(.vertical, DS.Spacing.space1)
                .background(Capsule().fill(DS.Colors.surface1))
                .overlay(Capsule().stroke(DS.Colors.borderSubtle, lineWidth: 1))
                .opacity(0.45)
            }
        }
    }

    // MARK: Auto-management (proposed)

    private var followSection: some View {
        let on = presentation.follow.isOn
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: L10n.t("hud.github.pr.follow.title"))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(verbatim: L10n.t("hud.github.pr.follow.detail"))
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Toggle(L10n.t("hud.github.pr.follow.title"), isOn: .constant(on))
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .tint(DS.Colors.accent)
            }
            if on {
                VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                    VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                        stylePicker
                        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                            Text(verbatim: defaultStyle.text)
                                .font(PickyHUDTypography.status)
                                .foregroundColor(DS.Colors.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Text(verbatim: Copy.t("편집", "Edit"))
                                .font(PickyHUDTypography.statusSemibold)
                                .foregroundColor(DS.Colors.accentText)
                                .fixedSize()
                        }
                    }
                    extraField
                }
            }
        }
    }

    /// "대응 방식: 물어보고 대응 ⌄", a pop-up button (the native menu is not drawn).
    private var stylePicker: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(verbatim: L10n.t("hud.github.pr.follow.mode") + ":")
                .font(PickyHUDTypography.statusMedium)
                .foregroundColor(DS.Colors.textSecondary)
            HStack(spacing: DS.Spacing.space1) {
                Text(verbatim: defaultStyle.name)
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                Image(systemName: "chevron.down")
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .background(Capsule().fill(DS.Colors.surface1))
            .overlay(Capsule().stroke(DS.Colors.borderSubtle, lineWidth: 1))
        }
    }

    private var extraField: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack {
                Text(verbatim: Copy.t("이 PR에만 덧붙일 말", "Add for this PR only"))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                Spacer(minLength: 0)
                Text(verbatim: Copy.t("선택", "Optional"))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
            }
            Text(verbatim: Copy.t("예: e2e 테스트까지 돌려줘", "e.g. also run the e2e tests"))
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
                .padding(.horizontal, DS.Spacing.space2)
                .padding(.vertical, DS.Spacing.space2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
                .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        }
    }

    // MARK: Footer and buttons (production drawing)

    private var footer: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DS.Spacing.space3) {
                footerActions
                Spacer(minLength: 0)
                checked
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                HStack(spacing: DS.Spacing.space3) { footerActions }
                checked
            }
        }
    }

    @ViewBuilder private var footerActions: some View {
        HStack(spacing: DS.Spacing.space1) {
            Text(verbatim: L10n.t("hud.github.pr.footer.openOnGitHub")).font(PickyHUDTypography.statusSemibold)
            Image(systemName: "arrow.up.right").font(PickyHUDTypography.metaSemibold)
        }
        .foregroundColor(DS.Colors.accentText)
        Text(verbatim: L10n.t("hud.github.pr.footer.unlink"))
            .font(PickyHUDTypography.statusSemibold)
            .foregroundColor(DS.Colors.textSecondary)
    }

    private var checked: some View {
        Text(verbatim: presentation.checkedText)
            .font(PickyHUDTypography.meta)
            .foregroundColor(DS.Colors.textTertiary)
    }

    private func buttonRow<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            Spacer(minLength: 0)
            content()
        }
    }

    enum PillRole { case primary, secondary }

    private func pill(_ title: String, _ role: PillRole) -> some View {
        Text(verbatim: title)
            .font(PickyHUDTypography.labelSemibold)
            .foregroundColor(role == .primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space1)
            .background(Capsule().fill(role == .primary ? DS.Colors.accent : DS.Colors.surface1))
            .overlay(Capsule().stroke(role == .primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
    }
}

// MARK: - Scenes

enum SceneContent {
    case hubCard
    case editBuiltIn
    case editCustom
    case popoverStyle
    case popoverSplitMenu
    case popoverCompose
    case currentFollow
    case currentEvent
}

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let content: SceneContent
    var english = false
    var dark = true
    var fontScale = 1.0
    var isHub: Bool {
        switch content {
        case .hubCard, .editBuiltIn, .editCustom: true
        default: false
        }
    }
    var name: String {
        let scale = fontScale == 1 ? "" : "-\(Int(fontScale * 100))"
        return "\(id)-\(dark ? "dark" : "light")\(scale)\(english ? "-en" : "").png"
    }
}

@MainActor
enum Scenes {
    // Popover fixtures.
    static let waitingPR = F.summary(
        reviewDecision: .reviewRequired, reviewers: [F.reviewer("kim-reviewer", .approved)], requestedReviewers: ["park-qa"],
        ci: F.ci(.running, total: 12, passed: 11, running: 1), mergeState: .blocked, autoMergeAllowed: false,
        autoManage: true
    )
    static let waitingDetail = F.detail(for: waitingPR, ciJobs: [PickyGithubCIJob(name: "e2e-tests", state: .running, url: nil)], passedCount: 11)

    static let activityPR = F.summary(
        reviewDecision: .changesRequested, reviewers: [F.reviewer("kim-reviewer", .approved), F.reviewer("lee-lead", .changesRequested)],
        requestedReviewers: ["park-qa"], ci: F.ci(.failing, total: 12, passed: 10, failing: 1, running: 1), mergeState: .blocked,
        autoMergeAllowed: false, autoManage: false, activity: F.activity(.review, reviews: 1, comments: 3)
    )
    static let activityDetail = F.detail(
        for: activityPR,
        ciJobs: [
            PickyGithubCIJob(name: "lint (ubuntu-latest)", state: .failing, url: URL(string: "https://github.com/orbitlab/api/actions/runs/1")),
            PickyGithubCIJob(name: "e2e-tests", state: .running, url: nil),
        ],
        passedCount: 10
    )

    static func presentation(_ summary: PickyGithubPullRequestSummary, _ detail: PickyGithubPullRequestDetail?) -> PickyGithubPopoverPresentation {
        PickyGithubPopoverPresentation.make(summary, inputs: .init(detail: detail, watching: true, now: F.now))
    }

    // Hub fixtures.
    static func hubRows() -> [PickyHubGithubFollowedRow] {
        func row(_ summary: PickyGithubPullRequestSummary, _ pickle: String, unread: Bool = false) -> PickyHubGithubFollowedRow {
            .make(.init(sessionID: pickle, summary: summary, hasUnreadActivity: unread), pickleTitle: pickle)
        }
        return [
            row(F.summary(number: 812, activity: F.activity(.review, reviews: 2)), "결제 캐시 정리 Pickle", unread: true),
            row(F.summary(repo: "Jonghakseo/picky", number: 809, title: "우편함 첨부 보관 위치 변경", ci: F.ci(.failing, total: 5, passed: 4, failing: 1)), "우편함 Pickle"),
            row(F.summary(repo: "Jonghakseo/picky", number: 801, title: "독 레이아웃 이동 기준 정리", reviewDecision: .approved), "독 정리 Pickle"),
        ]
    }

    static func connectedPresentation() -> PickyGithubCardPresentation {
        let update = PickyGithubConnectorUpdate(
            revision: 1, state: .connected, login: "Jonghakseo", tool: .init(source: .picky, version: "2.103.3"), install: nil,
            loginSession: nil, failure: nil, throttledUntil: nil, throttleMode: nil, accountChanged: nil
        )
        return .make(update: update, now: F.now)
    }

    static func view(_ spec: SceneSpec) -> AnyView {
        switch spec.content {
        case .hubCard:
            return AnyView(StylesCard(presentation: connectedPresentation(), styles: ResponseStyle.all, defaultID: ResponseStyle.defaultStyle.id, rows: hubRows()))
        case .editBuiltIn:
            let style = ResponseStyle.act
            return AnyView(ModalFrame { StyleEditDialog(mode: .builtIn, name: style.name, text: style.text, useAsDefault: false) })
        case .editCustom:
            let style = ResponseStyle.ciOnly
            return AnyView(ModalFrame { StyleEditDialog(mode: .newCustom, name: style.name, text: style.text, useAsDefault: false, writing: true) })
        case .popoverStyle:
            return AnyView(ProposedPopover(
                summary: waitingPR, presentation: presentation(waitingPR, waitingDetail), event: .none,
                styles: ResponseStyle.all, defaultStyle: ResponseStyle.defaultStyle
            ))
        case .popoverSplitMenu:
            return AnyView(ProposedPopover(
                summary: activityPR, presentation: presentation(activityPR, activityDetail), event: .manual(menuOpen: true),
                styles: ResponseStyle.all, defaultStyle: ResponseStyle.defaultStyle
            ).padding(.trailing, 48))
        case .popoverCompose:
            return AnyView(ProposedPopover(
                summary: activityPR, presentation: presentation(activityPR, activityDetail), event: .compose,
                styles: ResponseStyle.all, defaultStyle: ResponseStyle.defaultStyle
            ))
        case .currentFollow:
            return AnyView(popoverFrame(PickyGithubPopoverContent(summary: waitingPR, presentation: presentation(waitingPR, waitingDetail), scrollMaxHeight: .infinity)))
        case .currentEvent:
            return AnyView(popoverFrame(PickyGithubPopoverContent(summary: activityPR, presentation: presentation(activityPR, activityDetail), scrollMaxHeight: .infinity)))
        }
    }

    static func popoverFrame<V: View>(_ content: V) -> some View {
        content
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2))
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    static let specs: [SceneSpec] = [
        .init(id: "00a-popover-current-follow", title: "현재 (production): 이 PR 자동관리 켬", note: "비교용입니다. production PickyGithubPopoverContent를 같은 PR 값으로 그렸습니다. 대응 방식은 물어보고 대응 / 알아서 대응 분할 컨트롤이고, 두 모드의 설명 문장이 고정입니다.", content: .currentFollow),
        .init(id: "00b-popover-current-event", title: "현재 (production): 새 활동 수동 맡기기", note: "비교용입니다. 맡기기 버튼은 하나이고, 어떤 지시가 가는지는 설명 문장(병합·PR 닫기는 하지 않도록 지시해요)으로만 알 수 있습니다.", content: .currentEvent),
        .init(id: "01-hub-card", title: "1. 통합 > GitHub 카드: 대응 방식 목록", note: "연결됨, PR 따라가기 켬. 스위치 아래, 따라가는 PR 위에 대응 방식 구역을 넣었습니다. 행은 이름(기본 표시)과 지시의 첫 줄 미리보기, 편집 버튼입니다. 카드 폭은 통합 페이지 2열의 382pt입니다.", content: .hubCard),
        .init(id: "02-edit-builtin", title: "2. 편집 모달: 알아서 대응 (기본 제공)", note: "내장 방식은 지금의 문장과 경계 문장을 보통 텍스트로 싣고, 고치거나 기본값으로 되돌릴 수 있습니다. 아래 미리보기는 Picky가 붙이는 머리글(흐리게)과 내가 쓴 지시를 구분선 하나로 나눠 이어서 보여 주고(작은 이름표는 달지 않습니다), 리뷰 본문은 넣지 않는다고 알립니다. 필드는 정적 텍스트입니다.", content: .editBuiltIn),
        .init(id: "03-edit-custom", title: "3. 편집 모달: 새 방식 CI만 고치기", note: "직접 만든 방식. 기본값으로 되돌리기가 없고 삭제가 왼쪽에 있습니다. 지시 필드에 입력 포커스 링을 그렸습니다(커서는 정적 렌더라 없음).", content: .editCustom),
        .init(id: "04-popover-style", title: "4. PR 팝오버: 자동관리 켬, 대응 방식 고르기", note: "분할 컨트롤 대신 메뉴형 선택(대응 방식: 이름), 고른 방식의 지시 한 줄과 편집 링크(Hub 카드를 엶), 그리고 이 PR에만 덧붙일 말 한 줄 필드입니다. 팝오버 폭은 production 320pt입니다. 메뉴는 열지 않은 상태입니다.", content: .popoverStyle),
        .init(id: "05-popover-split-menu", title: "5. PR 팝오버: 맡기기 분할 버튼과 메뉴", note: "Pickle에게 맡기기가 분할 버튼이 됩니다. 본체는 기본 대응 방식, 화살표는 메뉴입니다. 메뉴는 NSMenu를 오프스크린에서 그릴 수 없어 정적 패널로 그렸습니다. 기본 방식에 체크, 구분선, 직접 써서 맡기기…가 있습니다.", content: .popoverSplitMenu),
        .init(id: "06-popover-compose", title: "6. PR 팝오버: 직접 써서 맡기기", note: "활동 박스가 펼쳐져 기본 방식의 지시가 미리 채워진 여러 줄 필드가 나옵니다. 이번에만 보내고 저장하지 않습니다. 정적 렌더라 필드는 텍스트입니다.", content: .popoverCompose),
    ]
}

// MARK: - Rendering

@MainActor
struct Renderer {
    let output: URL
    let fontStore: PickyAppFontScaleStore
    var manifest: [[String: Any]] = []

    mutating func render(_ spec: SceneSpec) throws {
        Copy.english = spec.english
        fontStore.setScale(spec.fontScale)
        let locale = Locale(identifier: spec.english ? "en_US" : "ko_KR")
        let scheme: ColorScheme = spec.dark ? .dark : .light
        let appearance: NSAppearance.Name = spec.dark ? .darkAqua : .aqua
        let content = Scenes.view(spec)
        let isHub = spec.isHub
        let hubWidth: CGFloat = spec.content == .hubCard ? 382 : 540 + PickyHubTheme.Spacing.group * 2
        let inset: CGFloat = isHub ? (spec.content == .hubCard ? PickyHubTheme.Layout.contentHorizontalPadding : 0) : DS.Spacing.space4
        func root(frame: CGSize?) -> AnyView {
            AnyView(PickyAppFontScaleRoot(store: fontStore) {
                Group {
                    if isHub { content.frame(width: hubWidth, alignment: .topLeading).fixedSize(horizontal: false, vertical: true) } else { content.fixedSize() }
                }
                .environment(\.locale, locale)
                .environment(\.colorScheme, scheme)
                .transaction { $0.animation = nil; $0.disablesAnimations = true }
                .padding(inset)
                .frame(width: frame?.width, height: frame?.height, alignment: .topLeading)
                .background(isHub ? PickyHubTheme.Colors.canvas : DS.Colors.surface3)
            })
        }
        let measuring = NSHostingView(rootView: root(frame: nil))
        measuring.appearance = NSAppearance(named: appearance)
        measuring.layoutSubtreeIfNeeded()
        let fitting = measuring.fittingSize
        guard fitting.width > 0, fitting.height > 0 else { throw NSError(domain: "Empty \(spec.name)", code: 1) }
        let size = CGSize(width: fitting.width.rounded(.up), height: fitting.height.rounded(.up))
        var bitmap: NSBitmapImageRep?
        NSAppearance(named: appearance)?.performAsCurrentDrawingAppearance {
            bitmap = PickyRenderGalleryRasterizer.rasterize(root(frame: size), logicalSize: size, scale: 2, appearance: appearance)
        }
        guard let bitmap, let png = bitmap.representation(using: .png, properties: [:]) else { throw NSError(domain: "No PNG \(spec.name)", code: 2) }
        try png.write(to: output.appendingPathComponent(spec.name), options: .atomic)
        var title = spec.title
        if spec.english { title += " (English)" }
        manifest.append([
            "id": spec.id + (spec.english ? "-en" : ""), "title": title, "note": spec.note, "file": spec.name,
            "appearance": spec.dark ? "dark" : "light", "width": size.width, "height": size.height,
            "scale": spec.fontScale, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh,
        ])
        print("\(spec.name): \(Int(size.width))×\(Int(size.height))pt")
    }
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)

        // The app font scale is a static the store sets; a scratch settings file keeps a scene's scale off the user's settings.
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("picky-response-style-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        let fontStore = PickyAppFontScaleStore(settingsStore: PickySettingsStore(url: scratch.appendingPathComponent("settings.json")))
        defer {
            fontStore.setScale(1.0)
            try? FileManager.default.removeItem(at: scratch)
        }

        var renderer = Renderer(output: output, fontStore: fontStore)
        let englishIDs: Set<String> = ["01-hub-card", "02-edit-builtin", "04-popover-style"]
        // Each language in its own locale scope; scenes in dark and light.
        for english in [false, true] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(english ? .english : .korean) {
                for base in Scenes.specs where !english || englishIDs.contains(base.id) {
                    for dark in [true, false] {
                        var spec = base
                        spec.english = english
                        spec.dark = dark
                        try renderer.render(spec)
                    }
                    if !english && base.id == "04-popover-style" {
                        var spec = base
                        spec.fontScale = 1.3
                        try renderer.render(spec)
                    }
                }
            }
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubTheme, PickyHubButton, PickyHubBadgePill, PickyHubModalHeader, PickyHubInputChrome, PickyHubGithubFollowedRow, PickyGithubPopoverPresentation, DS, PickyHUDTypography; 00a/00b are the production PickyGithubPopoverContent",
            "scenes": renderer.manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(renderer.manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }
}
