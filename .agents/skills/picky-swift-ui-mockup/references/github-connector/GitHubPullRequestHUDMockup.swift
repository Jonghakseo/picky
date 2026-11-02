import AppKit
import SwiftUI
@testable import Picky

// Proposal only (docs/github-connector-plan.md section 5.5). Production code is unchanged.
// The conversation card's context line is redrawn with production HUD tokens (DS, PickyHUDTypography,
// DS.Integration.GitHub PR colors): the live PickyConversationContextLineView needs the Host's git and
// PR answers, which an offscreen harness does not have. Only the PR chip and its popover are proposed.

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
        case .changesRequested: DS.Colors.destructiveText } }
    var label: String { switch self {
        case .none: ""
        case .waiting: "리뷰 대기"
        case .approved: "승인됨"
        case .changesRequested: "변경 요청" } }
}
enum CIState { case none, running, passed, failed
    var color: Color { switch self {
        case .none: DS.Colors.textTertiary
        case .running: DS.Colors.cautionText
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
    /// The production badge today: the state word only.
    var legacy = false
}

/// The proposed summary-line chip: number in the PR state color, then review and CI as glyphs.
/// Merged and closed PRs drop the glyphs; their outcome is the state itself.
struct ProposedPRChip: View {
    let spec: ChipSpec
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let stateColor = spec.state.color
        HStack(spacing: 5) {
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
            }
            if !spec.legacy, spec.state == .merged || spec.state == .closed || spec.state == .draft {
                Text(verbatim: spec.state.label)
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(stateColor)
            }
            if !spec.legacy, spec.state == .open || spec.state == .draft {
                if spec.review != .none {
                    Text(Image(systemName: spec.review.symbol))
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(spec.review.color)
                }
                if spec.ci != .none {
                    HStack(spacing: 2) {
                        Text(Image(systemName: spec.ci.symbol))
                            .font(.system(size: 8.5, weight: .bold))
                        Text(verbatim: "CI")
                            .font(PickyHUDTypography.metaSemibold)
                    }
                    .foregroundColor(spec.ci.color)
                }
            }
        }
        .lineLimit(1)
        .padding(.horizontal, 6)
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
    var branch = "feat/payment-cache-flag"

    var body: some View {
        HStack(spacing: DS.Spacing.space1) {
            Image(systemName: "point.3.connected.trianglepath.dotted")
                .font(PickyHUDTypography.metaSemibold)
            Text(verbatim: "api - \(branch)")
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
        VStack(alignment: .leading, spacing: 6) {
            if let caption {
                Text(verbatim: caption)
                    .font(PickyHUDTypography.metaMedium)
                    .foregroundColor(DS.Colors.textTertiary)
            }
            HStack(spacing: 6) {
                Circle().fill(DS.Colors.successText).frame(width: 7, height: 7)
                Text(verbatim: title)
                    .font(PickyHUDTypography.bodySemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                Spacer(minLength: 0)
            }
            MockContextLine(chip: chip)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }
}

// MARK: - Popover

struct Reviewer: Identifiable { var id: String { login }; let login: String; let state: ReviewState; var requested = false }
struct Check: Identifiable { var id: String { name }; let name: String; let state: CIState; var duration = "" }

enum FollowMode: String, CaseIterable { case notify = "알리기만", ask = "물어보고 대응", act = "바로 대응" }

struct PopoverSpec {
    let chip: ChipSpec
    let title: String
    var reviewers: [Reviewer] = []
    var checkSummary: String? = nil
    var checks: [Check] = []
    var mergeLine: (String, CIState)? = nil
    var following = true
    var mode: FollowMode = .ask
    var masterOff = false
    var event: (String, String)? = nil
    var followNote: String? = nil
}

struct ProposedPRPopover: View {
    let spec: PopoverSpec

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if let event = spec.event { eventBox(event) }
            if spec.chip.state == .open || spec.chip.state == .draft {
                divider
                section("리뷰", trailing: spec.chip.review.label, trailingColor: spec.chip.review.color) {
                    ForEach(spec.reviewers) { reviewerRow($0) }
                }
                divider
                section("CI", trailing: spec.checkSummary, trailingColor: spec.chip.ci.color) {
                    ForEach(spec.checks) { checkRow($0) }
                }
                if let merge = spec.mergeLine {
                    HStack(spacing: 5) {
                        Text(Image(systemName: merge.1 == .passed ? "checkmark.seal" : "lock"))
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(merge.1.color)
                        Text(verbatim: merge.0)
                            .font(PickyHUDTypography.labelMedium)
                            .foregroundColor(DS.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            divider
            followSection
            divider
            HStack(spacing: 6) {
                footerButton("GitHub에서 열기", symbol: "arrow.up.right")
                Spacer(minLength: 0)
                Text(verbatim: "1분 전 확인")
                    .font(PickyHUDTypography.metaMedium)
                    .foregroundColor(DS.Colors.textTertiary)
            }
        }
        .padding(DS.Spacing.md)
        .frame(width: 312, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(DS.Colors.surface2))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
    }

    private var divider: some View { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: "#\(spec.chip.number)")
                    .font(PickyHUDTypography.labelMonospacedSemibold)
                    .foregroundColor(spec.chip.state.color)
                Text(verbatim: spec.title)
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 6) {
                Text(verbatim: spec.chip.state.label)
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(spec.chip.state.color)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Capsule().fill(spec.chip.state.color.opacity(0.12)))
                Text(verbatim: "orbitlab/api · feat/payment-cache-flag → main")
                    .font(PickyHUDTypography.metaMedium)
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
    }

    private func eventBox(_ event: (String, String)) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 6) {
                Circle().fill(DS.Colors.accent).frame(width: 6, height: 6).padding(.top, 5)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: event.0)
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(verbatim: event.1)
                        .font(PickyHUDTypography.metaMedium)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: 6) {
                Spacer(minLength: 0)
                pillButton("나중에", primary: false)
                pillButton("Pickle에게 대응 맡기기", primary: true)
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(DS.Colors.accentSubtle))
    }

    private func section<Content: View>(_ title: String, trailing: String?, trailingColor: Color, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 5) {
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

    private func reviewerRow(_ r: Reviewer) -> some View {
        HStack(spacing: 6) {
            Text(Image(systemName: r.requested ? "clock" : r.state.symbol))
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(r.requested ? DS.Colors.textTertiary : r.state.color)
                .frame(width: 14)
            Text(verbatim: "@\(r.login)")
                .font(PickyHUDTypography.labelMedium)
                .foregroundColor(DS.Colors.textPrimary)
            Spacer(minLength: 0)
            Text(verbatim: r.requested ? "리뷰 요청됨" : r.state.label)
                .font(PickyHUDTypography.metaMedium)
                .foregroundColor(r.requested ? DS.Colors.textTertiary : r.state.color)
        }
    }

    private func checkRow(_ c: Check) -> some View {
        HStack(spacing: 6) {
            Text(Image(systemName: c.state.symbol))
                .font(.system(size: 9, weight: .bold))
                .foregroundColor(c.state.color)
                .frame(width: 14)
            Text(verbatim: c.name)
                .font(PickyHUDTypography.labelMedium)
                .foregroundColor(DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            Text(verbatim: c.duration)
                .font(PickyHUDTypography.metaMedium)
                .foregroundColor(DS.Colors.textTertiary)
            if c.state == .failed {
                Text(Image(systemName: "arrow.up.right"))
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(DS.Colors.accentText)
            }
        }
    }

    private var followSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "이 PR 따라가기")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(spec.masterOff ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                    Text(verbatim: spec.followNote ?? "리뷰나 CI 결과가 오면 이 Pickle에게 알려요.")
                        .font(PickyHUDTypography.metaMedium)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Toggle("이 PR 따라가기", isOn: .constant(spec.following && !spec.masterOff))
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .tint(DS.Colors.accent)
                    .disabled(spec.masterOff || spec.chip.state == .merged || spec.chip.state == .closed)
            }
            if spec.masterOff {
                HStack(spacing: 4) {
                    Text(verbatim: "통합에서 PR 따라가기가 꺼져 있어요.")
                        .font(PickyHUDTypography.metaMedium)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(verbatim: "통합 열기")
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(DS.Colors.accentText)
                }
            } else if spec.following, spec.chip.state == .open || spec.chip.state == .draft {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: "리뷰가 오면")
                        .font(PickyHUDTypography.metaSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    HStack(spacing: 2) {
                        ForEach(FollowMode.allCases, id: \.self) { mode in
                            Text(verbatim: mode.rawValue)
                                .font(PickyHUDTypography.metaSemibold)
                                .foregroundColor(mode == spec.mode ? DS.Colors.textPrimary : DS.Colors.textSecondary)
                                .lineLimit(1)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 4)
                                .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
                                    .fill(mode == spec.mode ? DS.Colors.surface1 : Color.clear))
                                .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous)
                                    .stroke(mode == spec.mode ? DS.Colors.borderSubtle : Color.clear, lineWidth: 1))
                        }
                    }
                    .padding(2)
                    .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(DS.Colors.surface3))
                }
            }
        }
    }

    private func pillButton(_ title: String, primary: Bool) -> some View {
        Text(verbatim: title)
            .font(PickyHUDTypography.labelSemibold)
            .foregroundColor(primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .background(Capsule().fill(primary ? DS.Colors.accent : DS.Colors.surface1))
            .overlay(Capsule().stroke(primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
    }

    private func footerButton(_ title: String, symbol: String) -> some View {
        HStack(spacing: 4) {
            Text(verbatim: title).font(PickyHUDTypography.labelSemibold)
            Text(Image(systemName: symbol)).font(.system(size: 9, weight: .semibold))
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
                Text(Image(systemName: "chevron.left.forwardslash.chevron.right"))
            }
        }
    }
}

// MARK: - Scenes

enum SceneKind {
    case chips([(String, ChipSpec?)])
    case popover(card: String, PopoverSpec)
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
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        MockCardTop(title: "결제 캐시 플래그 정리", chip: row.1, caption: row.0)
                    }
                }
            case .popover(let card, let spec):
                VStack(alignment: .trailing, spacing: 6) {
                    MockCardTop(title: card, chip: spec.chip)
                    ProposedPRPopover(spec: spec)
                        .padding(.trailing, 28)
                }
            }
        }
        .padding(16)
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

        let reviewers = [
            Reviewer(login: "kim-reviewer", state: .approved),
            Reviewer(login: "lee-lead", state: .changesRequested),
            Reviewer(login: "park-qa", state: .waiting, requested: true),
        ]
        let failingChecks = [
            Check(name: "lint (ubuntu-latest)", state: .failed, duration: "1분 12초"),
            Check(name: "e2e-tests", state: .running, duration: "4분째"),
            Check(name: "통과한 체크 10개", state: .passed),
        ]
        let openSpec = PopoverSpec(
            chip: .init(number: 812, state: .open, review: .changesRequested, ci: .failed),
            title: "결제 캐시 플래그 정리",
            reviewers: reviewers,
            checkSummary: "12개 중 1개 실패",
            checks: failingChecks,
            mergeLine: ("변경 요청과 실패한 체크 때문에 아직 병합할 수 없어요.", .failed)
        )
        var eventSpec = openSpec
        eventSpec.event = ("@lee-lead가 변경을 요청했어요", "코멘트 3개 · 2분 전. 이 Pickle이 아직 읽지 않았어요.")
        var offSpec = openSpec
        offSpec.following = false
        offSpec.followNote = "꺼 두면 이 PR의 리뷰와 CI 결과를 이 Pickle에게 알리지 않아요."
        var masterSpec = openSpec
        masterSpec.masterOff = true
        let readySpec = PopoverSpec(
            chip: .init(number: 809, state: .open, review: .approved, ci: .passed),
            title: "우편함 첨부 보관 위치 변경",
            reviewers: [Reviewer(login: "kim-reviewer", state: .approved), Reviewer(login: "lee-lead", state: .approved)],
            checkSummary: "12개 모두 통과",
            checks: [Check(name: "통과한 체크 12개", state: .passed)],
            mergeLine: ("병합할 수 있어요.", .passed),
            mode: .notify
        )
        let mergedSpec = PopoverSpec(
            chip: .init(number: 801, state: .merged, review: .approved, ci: .passed),
            title: "독 레이아웃 이동 기준 정리",
            following: true,
            followNote: "병합돼서 따라가기를 마쳤어요. 11월 16일까지는 사람이 남긴 새 코멘트만 알려요."
        )

        let scenes: [HUDScene] = [
            .init(id: "11-chips", title: "요약 줄의 PR 칩", note: "번호는 PR 상태 색, 이어서 리뷰와 CI를 아이콘으로 보여 줍니다. 파란 점은 이 Pickle이 아직 읽지 않은 새 리뷰입니다. 맥락 줄은 production 토큰으로 다시 그렸고 칩만 제안입니다.", kind: .chips([
                ("지금 (production): 상태 글자만", .init(number: 812, state: .open, review: .none, ci: .none, legacy: true)),
                ("리뷰 대기 · CI 진행 중", .init(number: 812, state: .open, review: .waiting, ci: .running)),
                ("변경 요청 · CI 실패 · 새 리뷰", .init(number: 812, state: .open, review: .changesRequested, ci: .failed, unread: true)),
                ("승인 · CI 통과", .init(number: 809, state: .open, review: .approved, ci: .passed)),
                ("초안 · CI 통과", .init(number: 815, state: .draft, review: .none, ci: .passed)),
                ("병합됨", .init(number: 801, state: .merged, review: .approved, ci: .passed)),
            ])),
            .init(id: "12-popover", title: "칩을 누르면: 리뷰·CI·따라가기", note: "칩은 GitHub로 바로 가지 않고 팝오버를 엽니다. 따라가기와 대응 방식은 이 Pickle에만 적용됩니다.", kind: .popover(card: "결제 캐시 플래그 정리", openSpec)),
            .init(id: "13-popover-event", title: "새 리뷰가 왔을 때 (물어보고 대응)", note: "맡기기를 누르면 이 Pickle에게 후속 메시지로 리뷰 링크만 보냅니다. 본문은 Pickle이 gh로 직접 읽습니다.", kind: .popover(card: "결제 캐시 플래그 정리", eventSpec)),
            .init(id: "14-popover-off", title: "이 Pickle만 따라가기 끔", note: "다른 Pickle의 따라가기와 통합 카드 설정은 그대로입니다.", kind: .popover(card: "결제 캐시 플래그 정리", offSpec)),
            .init(id: "15-popover-master-off", title: "통합에서 전체를 끈 경우", note: "Pickle별 스위치는 잠기고 통합 카드로 가는 링크를 보여 줍니다.", kind: .popover(card: "결제 캐시 플래그 정리", masterSpec)),
            .init(id: "16-popover-ready", title: "승인 · CI 통과", note: "대응 방식을 '알리기만'으로 둔 Pickle의 예입니다.", kind: .popover(card: "우편함 첨부 보관 위치 변경", readySpec)),
            .init(id: "17-popover-merged", title: "병합됨", note: "리뷰·CI 구역을 빼고, 따라가기가 끝났다는 사실과 사람 코멘트를 받는 기한만 남깁니다.", kind: .popover(card: "독 레이아웃 이동 기준 정리", mergedSpec)),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in scenes {
                for light in [false, true] {
                    try render(scene, light: light, fontScale: 1, output: output, manifest: &manifest)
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

    @MainActor static func render(_ scene: HUDScene, light: Bool, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let width: CGFloat = 446 + 32
        let view = HUDSceneView(scene: scene, width: width)
            .environment(\.pickyAppFontScale, fontScale)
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
        let suffix = fontScale == 1 ? "" : "-130"
        let name = "\(scene.id)-\(light ? "light" : "dark")\(suffix).png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": scene.id + suffix, "title": scene.title + (fontScale == 1 ? "" : " (글자 130%)"), "note": scene.note, "file": name,
            "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
            "scale": fontScale, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
