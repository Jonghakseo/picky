import AppKit
import SwiftUI
@testable import Picky

// Proposal only (docs/github-connector-plan.md section 5.5). Production code is unchanged.
// The conversation card's context line is redrawn with production HUD tokens (DS, PickyHUDTypography,
// DS.Integration.GitHub PR colors): the live PickyConversationContextLineView needs the Host's git and
// PR answers, which an offscreen harness does not have. Only the PR chip and its popover are proposed.
//
// Token audit against design/TOKENS.md and design/COMPONENTS.md:
// - spacing on the 4pt scale (DS.Spacing.space1...space3); radius from DS.CornerRadius;
// - text through PickyHUDTypography roles; sentences use `status` (11pt), never `meta`;
// - status colors by meaning: changes requested and "blocked from merging" are user-intervention states
//   (warningText), CI running is info, failures are destructiveText; Action Blue only for actions;
// - one primary action per state; the popover chrome is drawn here, natively it is pickyInstantPopover.

enum PRState { case draft, open, merged, closed
    var label: String { switch self { case .draft: "초안"; case .open: "열림"; case .merged: "병합됨"; case .closed: "닫힘" } }
    var color: Color { switch self {
        case .open: DS.Integration.GitHub.prOpen
        case .merged: DS.Integration.GitHub.prMerged
        case .closed: DS.Integration.GitHub.prClosed
        case .draft: DS.Integration.GitHub.prDraft } }
}
enum ReviewState { case none, waiting, approved, changesRequested
    var symbol: String { switch self {
        case .none: ""
        case .waiting: "eye"
        case .approved: "checkmark.circle.fill"
        case .changesRequested: "arrow.uturn.backward.circle.fill" } }
    var color: Color { switch self {
        case .none, .waiting: DS.Colors.textSecondary
        case .approved: DS.Colors.successText
        case .changesRequested: DS.Colors.warningText } }
    var label: String { switch self {
        case .none: ""
        case .waiting: "리뷰 대기"
        case .approved: "승인됨"
        case .changesRequested: "변경 요청" } }
}
enum CIState { case none, running, passed, failed
    var color: Color { switch self {
        case .none: DS.Colors.textTertiary
        case .running: DS.Colors.info
        case .passed: DS.Colors.successText
        case .failed: DS.Colors.destructiveText } }
    var symbol: String { switch self {
        case .none: ""
        case .running: "circle.dotted"
        case .passed: "checkmark"
        case .failed: "xmark" } }
    var label: String { switch self {
        case .none: ""
        case .running: "CI 진행 중"
        case .passed: "CI 통과"
        case .failed: "CI 실패" } }
}

struct ChipSpec {
    let number: Int
    let state: PRState
    let review: ReviewState
    let ci: CIState
    var unread = false
    /// Unresolved review threads; shown after the review glyph when above zero.
    var unresolved = 0
    /// The production badge today: the state word only.
    var legacy = false
}

/// The proposed summary-line chip. Geometry (horizontal 5, vertical 2, 0.5pt outline, light 5% / dark 10% tint)
/// is the production `pullRequestBadge`'s; only the content changes.
struct ProposedPRChip: View {
    let spec: ChipSpec
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let stateColor = spec.state.color
        HStack(spacing: DS.Spacing.space1) {
            HUDMockAssets.githubMark
                .frame(width: 11, height: 11)
                .foregroundColor(stateColor)
            if spec.legacy {
                Text(verbatim: "PR \(spec.state.label)")
                    .font(PickyHUDTypography.metaMonospacedSemibold)
                    .foregroundColor(stateColor)
            } else {
                Text(verbatim: "#\(spec.number)")
                    .font(PickyHUDTypography.metaMonospacedSemibold)
                    .foregroundColor(stateColor)
                if spec.state != .open {
                    Text(verbatim: spec.state.label)
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(stateColor)
                }
                if spec.state == .open || spec.state == .draft {
                    if spec.review != .none {
                        Image(systemName: spec.review.symbol)
                            .font(PickyHUDTypography.metaSemibold)
                            .foregroundColor(spec.review.color)
                    }
                    if spec.unresolved > 0 {
                        HStack(spacing: 2) {
                            Image(systemName: "text.bubble")
                                .font(PickyHUDTypography.metaSemibold)
                            Text(verbatim: "\(spec.unresolved)")
                                .font(PickyHUDTypography.metaMonospacedSemibold)
                        }
                        .foregroundColor(DS.Colors.textSecondary)
                    }
                    if spec.ci != .none {
                        HStack(spacing: 2) {
                            Image(systemName: spec.ci.symbol)
                                .font(PickyHUDTypography.badgeIconBold)
                            Text(verbatim: "CI")
                                .font(PickyHUDTypography.metaSemibold)
                        }
                        .foregroundColor(spec.ci.color)
                    }
                }
            }
        }
        .lineLimit(1)
        .padding(.horizontal, 5)
        .padding(.vertical, 2)
        .background(Capsule().fill(stateColor.opacity(colorScheme == .dark ? 0.10 : 0.05)))
        .overlay(Capsule().stroke(stateColor.opacity(0.32), lineWidth: 0.5))
        .overlay(alignment: .topTrailing) {
            if spec.unread {
                Circle().fill(DS.Colors.accent).frame(width: 6, height: 6)
                    .overlay(Circle().stroke(DS.Colors.surface1, lineWidth: 1.5))
                    .offset(x: 2, y: -2)
            }
        }
        .fixedSize()
    }
}

/// The context line as production lays it out: summary, diff chip, PR chip, review icon, chevron.
struct MockContextLine: View {
    let chip: ChipSpec?

    var body: some View {
        HStack(spacing: DS.Spacing.space1) {
            Image(systemName: "point.3.connected.trianglepath.dotted")
                .font(PickyHUDTypography.metaSemibold)
            Text(verbatim: "api - feat/payment-cache-flag")
                .font(PickyHUDTypography.metaMedium)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            HStack(spacing: DS.Spacing.space1) {
                Text(verbatim: "+42").foregroundColor(DS.Colors.successText)
                Text(verbatim: "−8").foregroundColor(DS.Colors.destructiveText)
            }
            .font(PickyHUDTypography.metaMonospacedSemibold)
            .padding(.horizontal, DS.Spacing.space1)
            .fixedSize()
            if let chip { ProposedPRChip(spec: chip) }
            Image(systemName: "doc.text.magnifyingglass")
                .font(PickyHUDTypography.metaSemibold)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
            Image(systemName: "chevron.down")
                .font(PickyHUDTypography.metaSemibold)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
        }
        .foregroundColor(DS.Colors.textSecondary)
    }
}

struct MockCardTop: View {
    let title: String
    let chip: ChipSpec?
    var caption: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if let caption {
                Text(verbatim: caption)
                    .font(PickyHUDTypography.metaMedium)
                    .foregroundColor(DS.Colors.textTertiary)
            }
            HStack(spacing: DS.Spacing.space2) {
                Circle().fill(DS.Colors.successText).frame(width: 7, height: 7)
                Text(verbatim: title)
                    .font(PickyHUDTypography.title)
                    .foregroundColor(DS.Colors.textPrimary)
                Spacer(minLength: 0)
            }
            MockContextLine(chip: chip)
        }
        .padding(DS.Spacing.space3)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }
}

// MARK: - Popover

struct Reviewer: Identifiable {
    enum Request { case none, canRequestAgain, requested, requestedNow }
    var id: String { login }
    let login: String
    let state: ReviewState
    var request: Request = .none
    var note: String? = nil
}
struct ReviewThread: Identifiable {
    var id: String { location }
    let location: String
    let author: String
    let excerpt: String
    let replies: Int
    var outdated = false
}
struct Check: Identifiable { var id: String { name }; let name: String; let state: CIState; var duration = "" }

enum FollowMode: String, CaseIterable { case ask = "물어보고 대응", act = "알아서 대응" }
enum EventState { case manual, asking, acting }

enum MergeTone { case ready, blocked, behind, waiting
    var symbol: String { switch self {
        case .ready: "checkmark.seal"
        case .blocked: "hand.raised"
        case .behind: "arrow.triangle.branch"
        case .waiting: "clock" } }
    var color: Color { switch self {
        case .ready: DS.Colors.successText
        case .blocked, .behind: DS.Colors.warningText
        case .waiting: DS.Colors.info } }
}

enum MergeArea {
    case none
    /// Merge is the primary action. `confirming` swaps the row for the inline confirmation.
    case merge(method: String, confirming: Bool)
    /// Requirements not met: the merge button is disabled; auto-merge is offered when only checks are pending.
    case blocked(auto: Bool)
    /// GitHub auto-merge is on for this PR.
    case autoMergeOn(by: String)
    case updateBranch
    case failed(title: String, detail: String)
    case working(String)
}

struct PopoverSpec {
    var chip: ChipSpec
    let title: String
    var reviewers: [Reviewer] = []
    var threads: [ReviewThread] = []
    var threadSummary: String? = nil
    var moreThreads = 0
    var checkSummary: String? = nil
    var checks: [Check] = []
    var mergeLine: (String, MergeTone)? = nil
    var mergeArea: MergeArea = .none
    var autoManage = false
    var mode: FollowMode = .ask
    var masterOff = false
    var event: (String, String, EventState)? = nil
    var followNote: String? = nil
    var showFollow = true
}

struct ProposedPRPopover: View {
    let spec: PopoverSpec

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            header
            if let event = spec.event { eventBox(event) }
            if spec.chip.state == .open || spec.chip.state == .draft {
                divider
                section("리뷰", trailing: spec.chip.review.label, trailingColor: spec.chip.review.color) {
                    ForEach(spec.reviewers) { reviewerRow($0) }
                }
                if let summary = spec.threadSummary {
                    divider
                    section("해결 안 된 대화", trailing: summary, trailingColor: DS.Colors.textSecondary) {
                        ForEach(spec.threads) { threadRow($0) }
                        if spec.moreThreads > 0 {
                            textAction("\(spec.moreThreads)개 더 보기", symbol: nil)
                        }
                    }
                }
                divider
                section("CI", trailing: spec.checkSummary, trailingColor: spec.chip.ci.color) {
                    ForEach(spec.checks) { checkRow($0) }
                }
                divider
                mergeSection
            }
            if spec.showFollow {
                divider
                followSection
            }
            divider
            HStack(spacing: DS.Spacing.space3) {
                textAction("GitHub에서 열기", symbol: "arrow.up.right")
                Text(verbatim: "PR과의 연결 끊기")
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                Spacer(minLength: 0)
                Text(verbatim: "1분 전 확인")
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
            }
        }
        .padding(DS.Spacing.space3)
        .frame(width: 320, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: 12, y: 8) // elevation.transient
    }

    private var divider: some View { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }

    private var header: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Text(verbatim: "#\(spec.chip.number)")
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(spec.chip.state.color)
                Text(verbatim: spec.title)
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: DS.Spacing.space2) {
                Text(verbatim: spec.chip.state.label)
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(spec.chip.state.color)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, 1)
                    .background(Capsule().fill(spec.chip.state.color.opacity(0.10)))
                Text(verbatim: "orbitlab/api · feat/payment-cache-flag → main")
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
    }

    private func eventBox(_ event: (String, String, EventState)) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Circle().fill(DS.Colors.accent).frame(width: 6, height: 6)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: event.0)
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(verbatim: event.1)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            switch event.2 {
            case .manual:
                HStack(spacing: DS.Spacing.space2) {
                    Spacer(minLength: 0)
                    pill("나중에", .secondary)
                    pill("Pickle에게 맡기기", .primary)
                }
            case .asking, .acting:
                HStack(spacing: DS.Spacing.space2) {
                    ProgressView().controlSize(.mini)
                    Text(verbatim: event.2 == .asking
                         ? "Pickle이 확인하고 있어요. 대응 방법을 정하면 카드에서 물어봐요."
                         : "Pickle이 대응하고 있어요. 고친 뒤 push하고 리뷰를 다시 요청해요.")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    textAction("대화 보기", symbol: nil)
                }
            }
        }
        .padding(DS.Spacing.space3)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.accentSubtle))
    }

    private func section<Content: View>(_ title: String, trailing: String?, trailingColor: Color, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack {
                Text(verbatim: title)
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

    private func reviewerRow(_ r: Reviewer) -> some View {
        let pending = r.request == .requested || r.request == .requestedNow
        return HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: pending ? "clock" : r.state.symbol)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(pending ? DS.Colors.textTertiary : r.state.color)
                .frame(width: 14)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "@\(r.login)")
                    .font(PickyHUDTypography.labelMedium)
                    .foregroundColor(DS.Colors.textPrimary)
                if let note = r.note {
                    Text(verbatim: note)
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                }
            }
            Spacer(minLength: 0)
            switch r.request {
            case .canRequestAgain:
                Text(verbatim: r.state.label)
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(r.state.color)
                compactButton("다시 요청", symbol: "arrow.clockwise")
            case .requestedNow:
                Text(verbatim: "다시 요청했어요")
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(DS.Colors.textSecondary)
            case .requested:
                Text(verbatim: "리뷰 요청됨")
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(DS.Colors.textTertiary)
            case .none:
                Text(verbatim: r.state.label)
                    .font(PickyHUDTypography.statusMedium)
                    .foregroundColor(r.state.color)
            }
        }
    }

    private func threadRow(_ t: ReviewThread) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: "text.bubble")
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(DS.Colors.textTertiary)
                .frame(width: 14)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: DS.Spacing.space1) {
                    Text(verbatim: t.location)
                        .font(PickyHUDTypography.labelMonospacedMedium)
                        .foregroundColor(DS.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.head)
                    if t.outdated {
                        Text(verbatim: "지난 코드")
                            .font(PickyHUDTypography.metaSemibold)
                            .foregroundColor(DS.Colors.textTertiary)
                            .padding(.horizontal, DS.Spacing.space1)
                            .background(Capsule().fill(DS.Colors.surface3))
                            .fixedSize()
                    }
                }
                Text(verbatim: "@\(t.author) · \(t.excerpt)")
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer(minLength: 0)
            if t.replies > 0 {
                Text(verbatim: "답글 \(t.replies)")
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .fixedSize()
            }
        }
    }

    private func checkRow(_ c: Check) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: c.state.symbol)
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(c.state.color)
                .frame(width: 14)
            Text(verbatim: c.name)
                .font(PickyHUDTypography.labelMedium)
                .foregroundColor(DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            Text(verbatim: c.duration)
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
            if c.state == .failed {
                Image(systemName: "arrow.up.right")
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.accentText)
            }
        }
    }

    @ViewBuilder private var mergeSection: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if let merge = spec.mergeLine {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Image(systemName: merge.1.symbol)
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(merge.1.color)
                        .frame(width: 14)
                    Text(verbatim: merge.0)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            switch spec.mergeArea {
            case .none:
                EmptyView()
            case .merge(let method, let confirming):
                if confirming {
                    confirmBox(method: method)
                } else {
                    HStack(spacing: DS.Spacing.space2) {
                        Spacer(minLength: 0)
                        splitButton(method, primary: true)
                    }
                }
            case .blocked(let auto):
                HStack(spacing: DS.Spacing.space2) {
                    Spacer(minLength: 0)
                    if auto { pill("자동 병합 켜기", .secondary) }
                    splitButton("스쿼시 병합", primary: false, enabled: false)
                }
                if auto { autoMergeCaption }
            case .autoMergeOn(let by):
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Image(systemName: "arrow.triangle.merge")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.info)
                        .frame(width: 14)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: "자동 병합 켜짐 · @\(by)가 켰어요")
                            .font(PickyHUDTypography.labelSemibold)
                            .foregroundColor(DS.Colors.textPrimary)
                        autoMergeCaption
                    }
                    Spacer(minLength: 0)
                    pill("끄기", .secondary)
                }
            case .updateBranch:
                HStack(spacing: DS.Spacing.space2) {
                    Spacer(minLength: 0)
                    splitButton("스쿼시 병합", primary: false, enabled: false)
                    splitButton("브랜치 최신화", primary: true)
                }
            case .working(let text):
                HStack(spacing: DS.Spacing.space2) {
                    ProgressView().controlSize(.mini)
                    Text(verbatim: text)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                }
            case .failed(let title, let detail):
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.destructiveText)
                        .frame(width: 14)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: title)
                            .font(PickyHUDTypography.labelSemibold)
                            .foregroundColor(DS.Colors.textPrimary)
                        Text(verbatim: detail)
                            .font(PickyHUDTypography.status)
                            .foregroundColor(DS.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(DS.Spacing.space2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.destructive.opacity(0.08)))
                HStack(spacing: DS.Spacing.space2) {
                    Spacer(minLength: 0)
                    splitButton("스쿼시 병합", primary: false)
                }
            }
        }
    }

    private var autoMergeCaption: some View {
        Text(verbatim: "필수 리뷰와 필수 CI를 통과하면 GitHub가 병합해요. 필수가 아닌 CI는 기다리지 않아요.")
            .font(PickyHUDTypography.status)
            .foregroundColor(DS.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func confirmBox(method: String) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(verbatim: "#\(spec.chip.number)을 main에 \(method)할까요?")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textPrimary)
            Text(verbatim: "지금 보이는 커밋(a1b2c3d)까지만 병합해요. 그사이 새 커밋이 올라오면 멈춰요.")
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: "checkmark.square.fill")
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.accentText)
                Text(verbatim: "병합 후 원격 브랜치 삭제")
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textPrimary)
            }
            HStack(spacing: DS.Spacing.space2) {
                Spacer(minLength: 0)
                pill("취소", .secondary)
                pill(method, .primary)
            }
        }
        .padding(DS.Spacing.space3)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    private var followSection: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "이 PR 자동관리")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(spec.masterOff ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                    Text(verbatim: spec.followNote ?? "리뷰가 달리거나 CI가 실패하면 Pickle에 알려줘요.")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Toggle("이 PR 자동관리", isOn: .constant(spec.autoManage && !spec.masterOff))
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .tint(DS.Colors.accent)
                    .disabled(spec.masterOff || spec.chip.state == .merged || spec.chip.state == .closed)
            }
            if spec.masterOff {
                HStack(spacing: DS.Spacing.space1) {
                    Text(verbatim: "통합에서 PR 지켜보기가 꺼져 있어요.")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                    textAction("통합 열기", symbol: nil)
                }
            } else if spec.autoManage, spec.chip.state == .open || spec.chip.state == .draft {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Picker("대응 방식", selection: .constant(spec.mode)) {
                        ForEach(FollowMode.allCases, id: \.self) { Text(verbatim: $0.rawValue).tag($0) }
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .controlSize(.small)
                    .fixedSize()
                    Text(verbatim: spec.mode == .ask
                         ? "Pickle이 리뷰나 실패 기록을 읽고, 고치기 전에 어떻게 할지 물어봐요."
                         : "Pickle이 고치고 커밋·push한 뒤 리뷰를 다시 요청해요. 병합은 하지 않아요.")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    enum PillRole { case primary, secondary }

    private func pill(_ title: String, _ role: PillRole, enabled: Bool = true) -> some View {
        Text(verbatim: title)
            .font(PickyHUDTypography.labelSemibold)
            .foregroundColor(role == .primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space1)
            .background(Capsule().fill(role == .primary ? DS.Colors.accent : DS.Colors.surface1))
            .overlay(Capsule().stroke(role == .primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
            .opacity(enabled ? 1 : 0.45)
    }

    /// A button with a method menu on its right part, like NSPopUpButton's pull-down: the left part runs the
    /// shown method, the chevron picks another (merge commit / squash / rebase, or merge / rebase for updating).
    private func splitButton(_ title: String, primary: Bool, enabled: Bool = true) -> some View {
        let fg = primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary
        return HStack(spacing: 0) {
            Text(verbatim: title)
                .font(PickyHUDTypography.labelSemibold)
                .padding(.leading, DS.Spacing.space3)
                .padding(.trailing, DS.Spacing.space2)
            Rectangle().fill(fg.opacity(0.3)).frame(width: 1, height: 14)
            Image(systemName: "chevron.down")
                .font(PickyHUDTypography.metaSemibold)
                .padding(.horizontal, DS.Spacing.space2)
        }
        .foregroundColor(fg)
        .padding(.vertical, DS.Spacing.space1)
        .background(Capsule().fill(primary ? DS.Colors.accent : DS.Colors.surface1))
        .overlay(Capsule().stroke(primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
        .opacity(enabled ? 1 : 0.45)
    }

    private func compactButton(_ title: String, symbol: String) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            Image(systemName: symbol).font(PickyHUDTypography.metaSemibold)
            Text(verbatim: title).font(PickyHUDTypography.statusSemibold)
        }
        .foregroundColor(DS.Colors.accentText)
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, 2)
        .background(Capsule().stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    private func textAction(_ title: String, symbol: String?) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            Text(verbatim: title).font(PickyHUDTypography.statusSemibold)
            if let symbol { Image(systemName: symbol).font(PickyHUDTypography.metaSemibold) }
        }
        .foregroundColor(DS.Colors.accentText)
    }
}

enum HUDMockAssets {
    static let pickyApp: Bundle? = {
        let dd = ProcessInfo.processInfo.environment["PICKY_DERIVED_DATA_PATH"]
            ?? (NSHomeDirectory() + "/Library/Caches/Picky/AgentDD")
        return Bundle(path: dd + "/Build/Products/Debug/Picky.app")
    }()
    static var githubMark: some View {
        Group {
            if let image = pickyApp?.image(forResource: "github-logo") {
                Image(nsImage: image).renderingMode(.template).resizable().scaledToFit()
            } else {
                Image(systemName: "chevron.left.forwardslash.chevron.right")
            }
        }
    }
}

// MARK: - Scenes

enum SceneKind {
    case chips([(String, ChipSpec)])
    case popover(card: String, PopoverSpec)
    case unlinked
}

/// After "PR과의 연결 끊기": the chip is gone, the PR stays as a plain link in the context details with "다시 연결",
/// and an undo toast shows for a few seconds. The details panel and toast are redrawn with production tokens.
struct UnlinkedSceneView: View {
    var body: some View {
        VStack(alignment: .trailing, spacing: DS.Spacing.space2) {
            MockCardTop(title: "결제 캐시 플래그 정리", chip: nil)
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                Text(verbatim: "링크")
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                HStack(spacing: DS.Spacing.space2) {
                    HUDMockAssets.githubMark
                        .frame(width: 11, height: 11)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(verbatim: "#812 결제 캐시 플래그 정리")
                        .font(PickyHUDTypography.labelMedium)
                        .foregroundColor(DS.Colors.textPrimary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Text(verbatim: "다시 연결")
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundColor(DS.Colors.accentText)
                }
            }
            .padding(DS.Spacing.space3)
            .frame(width: 320, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2))
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
            .padding(.trailing, DS.Spacing.space6)
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: "link")
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "PR #812 연결을 끊었어요")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(verbatim: "같은 브랜치라도 다시 연결하지 않아요")
                        .font(PickyHUDTypography.minimumMedium)
                        .foregroundColor(DS.Colors.textTertiary)
                }
                Text(verbatim: "되돌리기")
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textOnAccent)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, DS.Spacing.space1)
                    .background(Capsule().fill(DS.Colors.accent))
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 15, style: .continuous).fill(DS.Colors.surface1))
            .overlay(RoundedRectangle(cornerRadius: 15, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
            .shadow(color: .black.opacity(0.18), radius: 12, y: 8)
            .padding(.top, DS.Spacing.space3)
        }
    }
}

struct HUDScene {
    let id: String
    let title: String
    let note: String
    let kind: SceneKind
}

struct HUDSceneView: View {
    let scene: HUDScene
    let width: CGFloat

    var body: some View {
        Group {
            switch scene.kind {
            case .chips(let rows):
                VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        MockCardTop(title: "결제 캐시 플래그 정리", chip: row.1, caption: row.0)
                    }
                }
            case .unlinked:
                UnlinkedSceneView()
            case .popover(let card, let spec):
                VStack(alignment: .trailing, spacing: DS.Spacing.space2) {
                    MockCardTop(title: card, chip: spec.chip)
                    ProposedPRPopover(spec: spec)
                        .padding(.trailing, DS.Spacing.space6)
                }
            }
        }
        .padding(DS.Spacing.space4)
        .frame(width: width, alignment: .topLeading)
        .background(DS.Colors.surface3)
    }
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)

        let blockedChip = ChipSpec(number: 812, state: .open, review: .changesRequested, ci: .failed, unresolved: 4)
        let threads = [
            ReviewThread(location: "src/payment/cache.ts:42", author: "lee-lead", excerpt: "플래그를 끄기 전에 캐시를 비워야 하지 않을까요?", replies: 1),
            ReviewThread(location: "src/payment/cache.test.ts:88", author: "lee-lead", excerpt: "만료 경계 케이스 테스트가 빠졌어요.", replies: 0),
            ReviewThread(location: "src/config/flags.ts:17", author: "kim-reviewer", excerpt: "이름을 payment_cache_v1로 맞춰 주세요.", replies: 0, outdated: true),
        ]
        let reviewers = [
            Reviewer(login: "kim-reviewer", state: .approved, request: .canRequestAgain, note: "리뷰 뒤에 새 커밋이 있어요"),
            Reviewer(login: "lee-lead", state: .changesRequested, request: .canRequestAgain, note: "리뷰 뒤에 새 커밋이 있어요"),
            Reviewer(login: "park-qa", state: .waiting, request: .requested),
        ]
        let failingChecks = [
            Check(name: "lint (ubuntu-latest)", state: .failed, duration: "1분 12초"),
            Check(name: "e2e-tests", state: .running, duration: "4분째"),
            Check(name: "통과한 CI 10개", state: .passed),
        ]
        let blocked = PopoverSpec(
            chip: blockedChip, title: "결제 캐시 플래그 정리",
            reviewers: reviewers, checkSummary: "12개 중 1개 실패", checks: failingChecks,
            mergeLine: ("변경 요청과 실패한 CI 때문에 아직 병합할 수 없어요.", .blocked),
            mergeArea: .blocked(auto: false)
        )
        var blockedWithThreads = blocked
        blockedWithThreads.threads = threads
        blockedWithThreads.threadSummary = "4개 · 전체 9개"
        blockedWithThreads.moreThreads = 1
        func eventSpec(_ state: EventState, autoManage: Bool, mode: FollowMode = .ask) -> PopoverSpec {
            var spec = blocked
            spec.chip = ChipSpec(number: 812, state: .open, review: .changesRequested, ci: .failed, unread: true, unresolved: 4)
            spec.event = ("@lee-lead가 변경을 요청했어요", "코멘트 3개 · 2분 전", state)
            spec.reviewers = [
                Reviewer(login: "kim-reviewer", state: .approved),
                Reviewer(login: "lee-lead", state: .changesRequested),
                Reviewer(login: "park-qa", state: .waiting, request: .requested),
            ]
            spec.autoManage = autoManage
            spec.mode = mode
            return spec
        }
        let eventOff = eventSpec(.manual, autoManage: false)
        let eventAsk = eventSpec(.asking, autoManage: true, mode: .ask)
        let eventAct = eventSpec(.acting, autoManage: true, mode: .act)
        var requested = blocked
        requested.reviewers = [
            Reviewer(login: "kim-reviewer", state: .approved, request: .requestedNow),
            Reviewer(login: "lee-lead", state: .changesRequested, request: .requestedNow),
            Reviewer(login: "park-qa", state: .waiting, request: .requested),
        ]
        requested.checkSummary = "12개 중 1개 진행 중"
        requested.chip = ChipSpec(number: 812, state: .open, review: .waiting, ci: .running, unresolved: 2)
        requested.checks = [Check(name: "e2e-tests", state: .running, duration: "1분째"), Check(name: "통과한 CI 11개", state: .passed)]
        requested.mergeLine = ("리뷰와 CI를 기다리고 있어요.", .waiting)
        requested.mergeArea = .blocked(auto: true)
        var autoOn = requested
        autoOn.mergeArea = .autoMergeOn(by: "Jonghakseo")
        autoOn.mergeLine = ("리뷰와 CI를 기다리고 있어요.", .waiting)
        let readyChip = ChipSpec(number: 809, state: .open, review: .approved, ci: .passed)
        let approvedWithThreads = ChipSpec(number: 809, state: .open, review: .approved, ci: .passed, unresolved: 1)
        let ready = PopoverSpec(
            chip: readyChip, title: "리마인더 첨부 보관 위치 변경",
            reviewers: [Reviewer(login: "kim-reviewer", state: .approved), Reviewer(login: "lee-lead", state: .approved)],
            checkSummary: "12개 모두 통과", checks: [Check(name: "통과한 CI 12개", state: .passed)],
            mergeLine: ("병합할 수 있어요.", .ready),
            mergeArea: .merge(method: "스쿼시 병합", confirming: false)
        )
        var confirm = ready
        confirm.mergeArea = .merge(method: "스쿼시 병합", confirming: true)
        confirm.showFollow = false
        var behind = ready
        behind.mergeLine = ("기준 브랜치(main)에 새 커밋이 있어요. 이 저장소는 최신화해야 병합할 수 있어요.", .behind)
        behind.mergeArea = .updateBranch
        var failed = ready
        failed.mergeLine = nil
        failed.mergeArea = .failed(title: "병합하지 못했어요", detail: "확인한 뒤에 새 커밋이 올라왔어요. 바뀐 내용을 보고 다시 병합하세요.")
        failed.showFollow = false
        var masterSpec = blocked
        masterSpec.masterOff = true
        let merged = PopoverSpec(
            chip: .init(number: 801, state: .merged, review: .approved, ci: .passed),
            title: "독 레이아웃 이동 기준 정리",
            followNote: "병합됐어요. 11월 16일까지는 사람이 남긴 새 코멘트만 표시해요."
        )

        let scenes: [HUDScene] = [
            .init(id: "11-chips", title: "요약 줄의 PR 칩", note: "번호는 PR 상태 색, 이어서 리뷰, 해결 안 된 대화 수, CI를 보여 줍니다. 대화 수는 0이면 빠집니다. 변경 요청은 실패가 아니라 사용자 개입이 필요한 상태라 주의색, CI 진행 중은 실행 색입니다. 파란 점은 이 Pickle이 아직 읽지 않은 새 리뷰입니다.", kind: .chips([
                ("지금 (production): 상태 글자만", .init(number: 812, state: .open, review: .none, ci: .none, legacy: true)),
                ("리뷰 대기 · CI 진행 중", .init(number: 812, state: .open, review: .waiting, ci: .running)),
                ("변경 요청 · 해결 안 된 대화 4개 · CI 실패 · 새 리뷰", .init(number: 812, state: .open, review: .changesRequested, ci: .failed, unread: true, unresolved: 4)),
                ("승인 · CI 통과", readyChip),
                ("승인됐지만 해결 안 된 대화 1개", approvedWithThreads),
                ("초안 · CI 통과", .init(number: 815, state: .draft, review: .none, ci: .passed)),
                ("병합됨", .init(number: 801, state: .merged, review: .approved, ci: .passed)),
            ])),
            .init(id: "12-blocked", title: "병합 막힘 · 리뷰 다시 요청", note: "해결 안 된 대화를 3개까지 파일:줄, 작성자, 첫 코멘트로 보여 주고 누르면 GitHub의 그 대화를 엽니다. 리뷰 뒤에 새 커밋이 있으면 리뷰어 행에 '다시 요청'이 나옵니다. 병합할 수 없으면 병합 버튼을 비활성 보조 버튼으로 내리고 이유를 위에 씁니다. 이 상태에는 주 버튼이 없습니다.", kind: .popover(card: "결제 캐시 플래그 정리", blockedWithThreads)),
            .init(id: "13-requested", title: "다시 요청한 뒤 · 리뷰와 CI 대기", note: "요청은 gh pr edit --add-reviewer로 보내고 행에 결과를 남깁니다. 필수 조건이 남아 있으면 GitHub 자동 병합(auto-merge)을 켤 수 있고, 무엇을 기다리는지 버튼 아래에 적습니다.", kind: .popover(card: "결제 캐시 플래그 정리", requested)),
            .init(id: "13b-auto-merge-on", title: "자동 병합 켜짐", note: "누가 켰는지와 기다리는 조건을 보여 주고 [끄기](gh pr merge --disable-auto)를 둡니다.", kind: .popover(card: "결제 캐시 플래그 정리", autoOn)),
            .init(id: "14-event-off", title: "새 리뷰 · 자동관리 꺼짐 (기본)", note: "Picky가 표시만 하고 모델은 쓰지 않습니다. 맡기기를 누를 때만 이 Pickle에게 리뷰 링크를 보냅니다.", kind: .popover(card: "결제 캐시 플래그 정리", eventOff)),
            .init(id: "15-event-ask", title: "새 리뷰 · 자동관리 켬 + 물어보고 대응", note: "Pickle이 바로 깨어나 리뷰를 읽고, 어떻게 고칠지 카드에서 묻습니다. 답하기 전에는 고치지 않습니다.", kind: .popover(card: "결제 캐시 플래그 정리", eventAsk)),
            .init(id: "16-event-act", title: "새 리뷰 · 자동관리 켬 + 알아서 대응", note: "Pickle이 고치고 커밋·push한 뒤 리뷰를 다시 요청합니다. 병합, PR 닫기, force push는 하지 않고, 범위 밖 요구는 묻습니다.", kind: .popover(card: "결제 캐시 플래그 정리", eventAct)),
            .init(id: "17-ready", title: "병합할 수 있음", note: "병합이 주 버튼입니다. 오른쪽 화살표로 병합 방식을 고르고, 기본값은 저장소가 정한 방식입니다.", kind: .popover(card: "리마인더 첨부 보관 위치 변경", ready)),
            .init(id: "18-confirm", title: "병합 확인", note: "같은 자리에서 한 번 더 확인합니다. 보던 커밋으로 고정해(--match-head-commit) 그사이 올라온 커밋은 병합하지 않습니다.", kind: .popover(card: "리마인더 첨부 보관 위치 변경", confirm)),
            .init(id: "19-behind", title: "브랜치 최신화가 필요할 때", note: "최신화가 다음 행동이라 주 버튼이고, 병합은 비활성 보조 버튼으로 내립니다. gh pr update-branch로 원격 브랜치를 갱신합니다. 기본은 병합 커밋이고 리베이스는 화살표 메뉴에 둡니다. 뒤이어 맥락 줄의 pull 버튼(↓)이 나타납니다.", kind: .popover(card: "리마인더 첨부 보관 위치 변경", behind)),
            .init(id: "20-failed", title: "병합 실패", note: "실패한 작업을 제목에, 원인과 다음 행동을 아래 줄에 씁니다. 병합 버튼은 보조로 내려 다시 확인을 먼저 하게 합니다.", kind: .popover(card: "리마인더 첨부 보관 위치 변경", failed)),
            .init(id: "21-master-off", title: "통합에서 지켜보기를 끈 경우", note: "새 활동 점과 자동관리가 멈추고, 자동관리 스위치는 잠기며 통합 카드로 가는 링크를 보여 줍니다. 병합·최신화·리뷰 요청은 지켜보기와 상관없이 됩니다.", kind: .popover(card: "결제 캐시 플래그 정리", masterSpec)),
            .init(id: "23-unlinked", title: "연결을 끊은 뒤", note: "칩이 사라지고, PR은 맥락 상세의 링크로 남아 '다시 연결'할 수 있습니다. 몇 초 동안 되돌리기 토스트를 보여 줍니다(토스트는 PickyHUDNoticeMetrics 값으로 다시 그림).", kind: .unlinked),
            .init(id: "22-merged", title: "병합됨", note: "리뷰·CI·병합 구역을 빼고, 자동관리 스위치를 잠근 채 사람 코멘트를 받는 기한만 남깁니다.", kind: .popover(card: "독 레이아웃 이동 기준 정리", merged)),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in scenes {
                for light in [false, true] {
                    try render(scene, light: light, output: output, manifest: &manifest)
                }
            }
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production DS, PickyHUDTypography, DS.Integration.GitHub colors; context line redrawn",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ scene: HUDScene, light: Bool, output: URL, manifest: inout [[String: Any]]) throws {
        let width: CGFloat = 446 + 32
        let view = HUDSceneView(scene: scene, width: width)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let size = host.fittingSize
        guard abs(size.width - width) < 1, size.height > 0 else { throw NSError(domain: "Invalid geometry \(size)", code: 1) }
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let name = "\(scene.id)-\(light ? "light" : "dark").png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": scene.id, "title": scene.title, "note": scene.note, "file": name,
            "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
            "scale": 1, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
