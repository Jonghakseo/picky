import AppKit
import SwiftUI
@testable import Picky

// Proposal only: a cleanup of the PR chip and popover the HUD ships today (2026-11). Production code is unchanged.
// The context line is redrawn with production tokens (DS, PickyHUDTypography, DS.Integration.GitHub colors);
// the live views need the Host's git and PR answers, which an offscreen harness does not have.
//
// What changes against production:
// - chip: the GitHub mark, the number, then at most two signals (threads, then CI or a review verdict). "Review waiting"
//   is the normal state of an open PR and draws nothing; "CI" text goes, the CI glyph alone carries it.
// - popover: the merge status moves to the top as one "what next" line with its button; reviews, threads, and CI fold
//   into one checklist where each row is one line and only a row that needs the user opens; the auto-management
//   settings fold into one row (switch + style), opened on demand; "PR과의 연결 끊기" moves into a ⋯ menu.
// Popover width stays 320pt (PickyGithubPullRequestPopoverContent.width).

// MARK: - Shared bits

enum MockAssets {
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

enum CI { case running, passed, failed
    var symbol: String { switch self { case .running: "circle.dotted"; case .passed: "checkmark"; case .failed: "xmark" } }
    var color: Color { switch self { case .running: DS.Colors.info; case .passed: DS.Colors.successText; case .failed: DS.Colors.destructiveText } }
}
enum Verdict { case waiting, approved, changes
    var symbol: String { switch self { case .waiting: "eye"; case .approved: "checkmark.circle.fill"; case .changes: "arrow.uturn.backward.circle.fill" } }
    var color: Color { switch self { case .waiting: DS.Colors.textSecondary; case .approved: DS.Colors.successText; case .changes: DS.Colors.warningText } }
}

// MARK: - Chip

struct ChipSpec {
    var number = 6313
    var verdict: Verdict = .waiting
    var threads = 0
    var ci: CI? = nil
    var unread = false
    /// Today's chip: every signal, with an eye for "waiting" and the word CI.
    var current = false
}

struct PRChip: View {
    let spec: ChipSpec
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let stateColor = DS.Integration.GitHub.prOpen
        HStack(spacing: DS.Spacing.space1) {
            MockAssets.githubMark.frame(width: 11, height: 11).foregroundColor(stateColor)
            Text(verbatim: "#\(spec.number)")
                .font(PickyHUDTypography.metaMonospacedSemibold)
                .foregroundColor(stateColor)
            if spec.current {
                glyph(spec.verdict.symbol, spec.verdict.color)
                if spec.threads > 0 { threads }
                if let ci = spec.ci {
                    HStack(spacing: 2) {
                        Image(systemName: ci.symbol).font(PickyHUDTypography.badgeIconBold)
                        Text(verbatim: "CI").font(PickyHUDTypography.metaSemibold)
                    }
                    .foregroundColor(ci.color)
                }
            } else {
                // Proposed: the verdict only when it says something, threads, then CI as a glyph.
                if spec.verdict != .waiting { glyph(spec.verdict.symbol, spec.verdict.color) }
                if spec.threads > 0 { threads }
                if let ci = spec.ci, ci != .passed || spec.verdict != .approved {
                    Image(systemName: ci.symbol).font(PickyHUDTypography.badgeIconBold).foregroundColor(ci.color)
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

    private var threads: some View {
        HStack(spacing: 2) {
            Image(systemName: "text.bubble").font(PickyHUDTypography.metaSemibold)
            Text(verbatim: "\(spec.threads)").font(PickyHUDTypography.metaMonospacedSemibold)
        }
        .foregroundColor(DS.Colors.textSecondary)
    }

    private func glyph(_ symbol: String, _ color: Color) -> some View {
        Image(systemName: symbol).font(PickyHUDTypography.metaSemibold).foregroundColor(color)
    }
}

struct ContextLine: View {
    let chip: ChipSpec
    var body: some View {
        HStack(spacing: DS.Spacing.space1) {
            Image(systemName: "point.3.connected.trianglepath.dotted").font(PickyHUDTypography.metaSemibold)
            Text(verbatim: "product - feat/i18n-full-load")
                .font(PickyHUDTypography.metaMedium)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            Text(verbatim: "+516").foregroundColor(DS.Colors.successText)
                .font(PickyHUDTypography.metaMonospacedSemibold)
                .padding(.horizontal, DS.Spacing.space1)
            PRChip(spec: chip)
            Image(systemName: "doc.text.magnifyingglass").font(PickyHUDTypography.metaSemibold)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
            Image(systemName: "chevron.down").font(PickyHUDTypography.metaSemibold)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
        }
        .foregroundColor(DS.Colors.textSecondary)
    }
}

struct CardTop: View {
    let chip: ChipSpec
    var caption: String? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if let caption {
                Text(verbatim: caption).font(PickyHUDTypography.metaMedium).foregroundColor(DS.Colors.textTertiary)
            }
            HStack(spacing: DS.Spacing.space2) {
                Circle().fill(DS.Colors.info).frame(width: 7, height: 7)
                Text(verbatim: "i18n 전체 로드 축소").font(PickyHUDTypography.title).foregroundColor(DS.Colors.textPrimary)
                Spacer(minLength: 0)
            }
            ContextLine(chip: chip)
        }
        .padding(DS.Spacing.space3)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }
}

// MARK: - Popover model

struct Child: Identifiable {
    let id = UUID()
    let symbol: String
    let color: Color
    let text: String
    var mono = false
    var sub: String? = nil
    var trailing: String? = nil
    var link = false
}

struct CheckRow: Identifiable {
    let id = UUID()
    let symbol: String
    let color: Color
    let title: String
    let trailing: String
    var trailingColor: Color = DS.Colors.textSecondary
    var open = false
    var children: [Child] = []
    var action: String? = nil
}

enum ActivityMode { case handling, manual }
struct Activity {
    let title: String
    let counts: String
    let mode: ActivityMode
}

enum NextAction { case none, autoMerge, merge, updateBranch }

struct PopoverSpec {
    var chip: ChipSpec
    var statusSymbol: String
    var statusColor: Color
    var status: String
    var next: NextAction = .none
    var activity: Activity? = nil
    var rows: [CheckRow]
    var autoManage = true
    var style = "물어보고 대응"
    var settingsOpen = false
}

// MARK: - Proposed popover

struct CleanPopover: View {
    let spec: PopoverSpec

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            header
            nextLine
            if let activity = spec.activity { activityBox(activity) }
            checklist
            autoManageRow
            footer
        }
        .padding(DS.Spacing.space3)
        .frame(width: 320, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface2))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: 12, y: 8)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                Text(verbatim: "#\(spec.chip.number)")
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(DS.Integration.GitHub.prOpen)
                Text(verbatim: "[Feature] i18n 전체 번역 로드를 페이지별 조각 지연 로드로 전환")
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(verbatim: "feat/i18n…full-load → development")
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    /// The one answer to "what now": what blocks the merge, and the button that moves it on.
    private var nextLine: some View {
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: spec.statusSymbol)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(spec.statusColor)
                .frame(width: 14)
            Text(verbatim: spec.status)
                .font(PickyHUDTypography.labelMedium)
                .foregroundColor(DS.Colors.textPrimary)
                .lineLimit(1)
            Spacer(minLength: DS.Spacing.space2)
            switch spec.next {
            case .none: EmptyView()
            case .autoMerge: splitButton("자동 병합", primary: spec.activity == nil)
            case .merge: splitButton("스쿼시 병합", primary: true)
            case .updateBranch: splitButton("최신화", primary: true)
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(spec.statusColor.opacity(0.10)))
    }

    private func activityBox(_ activity: Activity) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                if activity.mode == .handling {
                    ProgressView().controlSize(.mini).frame(width: 14)
                } else {
                    Circle().fill(DS.Colors.accent).frame(width: 6, height: 6).frame(width: 14)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: activity.title)
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(verbatim: activity.counts)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                }
                Spacer(minLength: 0)
                if activity.mode == .handling {
                    textAction("대화 보기", symbol: nil)
                }
            }
            if activity.mode == .manual {
                HStack(spacing: DS.Spacing.space2) {
                    Spacer(minLength: 0)
                    pill("나중에", primary: false)
                    pill("피클에게 맡기기", primary: true)
                }
            }
        }
        .padding(DS.Spacing.space3)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
    }

    /// Reviews, threads, and CI as one grouped list: one line each, only a row that needs the user is open.
    private var checklist: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(spec.rows.enumerated()), id: \.element.id) { index, row in
                if index > 0 { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1).padding(.leading, 30) }
                checkRow(row)
            }
        }
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
    }

    private func checkRow(_ row: CheckRow) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: row.symbol)
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(row.color)
                    .frame(width: 14)
                Text(verbatim: row.title)
                    .font(PickyHUDTypography.labelMedium)
                    .foregroundColor(DS.Colors.textPrimary)
                Spacer(minLength: DS.Spacing.space2)
                Text(verbatim: row.trailing)
                    .font(PickyHUDTypography.status)
                    .foregroundColor(row.trailingColor)
                    .lineLimit(1)
                Image(systemName: row.open ? "chevron.down" : "chevron.right")
                    .font(PickyHUDTypography.minimumSemibold)
                    .foregroundColor(DS.Colors.textTertiary)
                    .frame(width: 10)
            }
            if row.open {
                VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                    ForEach(row.children) { child in childRow(child) }
                    if let action = row.action {
                        textAction(action, symbol: nil)
                    }
                }
                .padding(.leading, 22)
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
    }

    private func childRow(_ child: Child) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: child.symbol)
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(child.color)
                .frame(width: 12)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: child.text)
                    .font(child.mono ? PickyHUDTypography.statusMonospacedMedium : PickyHUDTypography.statusMedium)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.head)
                if let sub = child.sub {
                    Text(verbatim: sub)
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if let trailing = child.trailing {
                Text(verbatim: trailing).font(PickyHUDTypography.meta).foregroundColor(DS.Colors.textTertiary)
            }
            if child.link {
                Image(systemName: "arrow.up.right").font(PickyHUDTypography.minimumSemibold).foregroundColor(DS.Colors.accentText)
            }
        }
    }

    /// Auto-management folded into one row; its style and note open below only when asked for.
    private var autoManageRow: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: "sparkles")
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(spec.autoManage ? DS.Colors.accentText : DS.Colors.textTertiary)
                    .frame(width: 14)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: "자동관리")
                        .font(PickyHUDTypography.labelMedium)
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(verbatim: spec.autoManage ? spec.style : "꺼져 있어요")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: DS.Spacing.space2)
                Image(systemName: spec.settingsOpen ? "chevron.down" : "slider.horizontal.3")
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textTertiary)
                toggle(spec.autoManage)
            }
            if spec.settingsOpen {
                VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                    HStack(spacing: DS.Spacing.space2) {
                        Text(verbatim: "대응 방식")
                            .font(PickyHUDTypography.status)
                            .foregroundColor(DS.Colors.textSecondary)
                        Spacer(minLength: 0)
                        HStack(spacing: DS.Spacing.space1) {
                            Text(verbatim: "\(spec.style) (기본)").font(PickyHUDTypography.statusMedium)
                            Image(systemName: "chevron.up.chevron.down").font(PickyHUDTypography.minimumSemibold)
                        }
                        .foregroundColor(DS.Colors.textPrimary)
                        .padding(.horizontal, DS.Spacing.space2)
                        .padding(.vertical, 3)
                        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
                    }
                    Text(verbatim: "리뷰와 코멘트를 읽고, 코드를 고치기 전에 어떻게 할지 물어봐요.")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(verbatim: "이 PR에만 덧붙일 말 (선택)")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(verbatim: "예: e2e 테스트까지 돌려줘")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textTertiary)
                        .padding(.horizontal, DS.Spacing.space2)
                        .padding(.vertical, 5)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
                }
                .padding(.leading, 22)
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface1))
    }

    private var footer: some View {
        HStack(spacing: DS.Spacing.space3) {
            textAction("GitHub에서 열기", symbol: "arrow.up.right")
            Spacer(minLength: 0)
            Text(verbatim: "조금 전 확인")
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
            Image(systemName: "ellipsis")
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(DS.Colors.textSecondary)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                .background(Circle().fill(DS.Colors.surface1))
        }
    }

    // MARK: Controls (drawn statically)

    private func toggle(_ on: Bool) -> some View {
        Capsule()
            .fill(on ? DS.Colors.accent : DS.Colors.surface3)
            .frame(width: 26, height: 15)
            .overlay(alignment: on ? .trailing : .leading) {
                Circle().fill(Color.white).frame(width: 12, height: 12).padding(1.5)
            }
    }

    private func pill(_ title: String, primary: Bool) -> some View {
        Text(verbatim: title)
            .font(PickyHUDTypography.labelSemibold)
            .foregroundColor(primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space1)
            .background(Capsule().fill(primary ? DS.Colors.accent : DS.Colors.surface2))
            .overlay(Capsule().stroke(primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
    }

    private func splitButton(_ title: String, primary: Bool) -> some View {
        let fg = primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary
        return HStack(spacing: 0) {
            Text(verbatim: title)
                .font(PickyHUDTypography.statusSemibold)
                .padding(.leading, DS.Spacing.space2)
                .padding(.trailing, 6)
            Rectangle().fill(fg.opacity(0.3)).frame(width: 1, height: 12)
            Image(systemName: "chevron.down")
                .font(PickyHUDTypography.minimumSemibold)
                .padding(.horizontal, 5)
        }
        .foregroundColor(fg)
        .padding(.vertical, 3)
        .background(Capsule().fill(primary ? DS.Colors.accent : DS.Colors.surface2))
        .overlay(Capsule().stroke(primary ? Color.clear : DS.Colors.borderSubtle, lineWidth: 1))
        .fixedSize()
    }

    private func textAction(_ title: String, symbol: String?) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            Text(verbatim: title).font(PickyHUDTypography.statusSemibold)
            if let symbol { Image(systemName: symbol).font(PickyHUDTypography.metaSemibold) }
        }
        .foregroundColor(DS.Colors.accentText)
    }
}

// MARK: - Scenes

enum SceneKind {
    case chips([(String, ChipSpec)])
    case popover(PopoverSpec)
}

struct Scene {
    let id: String
    let title: String
    let note: String
    let kind: SceneKind
}

struct SceneView: View {
    let scene: Scene
    let width: CGFloat
    var body: some View {
        Group {
            switch scene.kind {
            case .chips(let rows):
                VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in CardTop(chip: row.1, caption: row.0) }
                }
            case .popover(let spec):
                VStack(alignment: .trailing, spacing: DS.Spacing.space2) {
                    CardTop(chip: spec.chip)
                    CleanPopover(spec: spec).padding(.trailing, DS.Spacing.space6)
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

        let threadsOpen = CheckRow(
            symbol: "text.bubble", color: DS.Colors.textSecondary, title: "해결 안 된 대화", trailing: "2개",
            open: true,
            children: [
                Child(symbol: "text.bubble", color: DS.Colors.textTertiary, text: "useHandleGraphqlError.ts", mono: true,
                      sub: "@HiOrbitlab · 번역을 기다리는 시간이 끝나면…", trailing: "지난 코드"),
                Child(symbol: "text.bubble", color: DS.Colors.textTertiary, text: "i18n/store.tsx:97", mono: true,
                      sub: "@HiOrbitlab · 로더가 생기기 전에 못 찾은 번역…"),
            ]
        )
        let waitingReview = CheckRow(symbol: Verdict.waiting.symbol, color: DS.Colors.textSecondary, title: "리뷰", trailing: "@HiOrbitlab 대기 중")
        let ciRunning = CheckRow(symbol: CI.running.symbol, color: CI.running.color, title: "CI", trailing: "8/11 통과 · 3개 진행 중", trailingColor: DS.Colors.info)

        // 1. The screenshot's state, cleaned up.
        let same = PopoverSpec(
            chip: ChipSpec(threads: 2, ci: .running),
            statusSymbol: "clock", statusColor: DS.Colors.info, status: "리뷰와 CI를 기다리는 중",
            next: .autoMerge,
            activity: Activity(title: "피클이 새 리뷰를 확인하고 있어요", counts: "리뷰 1개 · CI 실패 1개 · 15분 전", mode: .handling),
            rows: [waitingReview, threadsOpen, ciRunning]
        )

        // 2. Changes requested and CI failed, auto-management off: the user decides.
        let blocked = PopoverSpec(
            chip: ChipSpec(verdict: .changes, threads: 2, ci: .failed, unread: true),
            statusSymbol: "hand.raised", statusColor: DS.Colors.warningText, status: "변경 요청과 CI 실패로 병합할 수 없어요",
            activity: Activity(title: "@HiOrbitlab 님이 변경을 요청했어요", counts: "리뷰 1개 · 코멘트 2개 · CI 실패 1개", mode: .manual),
            rows: [
                CheckRow(symbol: Verdict.changes.symbol, color: Verdict.changes.color, title: "리뷰", trailing: "변경 요청 1명", trailingColor: DS.Colors.warningText),
                CheckRow(symbol: "text.bubble", color: DS.Colors.textSecondary, title: "해결 안 된 대화", trailing: "2개"),
                CheckRow(symbol: CI.failed.symbol, color: CI.failed.color, title: "CI", trailing: "1개 실패", trailingColor: DS.Colors.destructiveText,
                         open: true,
                         children: [Child(symbol: CI.failed.symbol, color: CI.failed.color, text: "pr-checks", sub: "2분 12초 · 테스트 3개 실패", link: true)]),
            ],
            autoManage: false
        )

        // 3. Approved, CI green: one primary button and nothing open.
        let ready = PopoverSpec(
            chip: ChipSpec(verdict: .approved, ci: .passed),
            statusSymbol: "checkmark.seal", statusColor: DS.Colors.successText, status: "병합할 수 있어요",
            next: .merge,
            rows: [
                CheckRow(symbol: Verdict.approved.symbol, color: Verdict.approved.color, title: "리뷰", trailing: "승인 2명", trailingColor: DS.Colors.successText),
                CheckRow(symbol: CI.passed.symbol, color: CI.passed.color, title: "CI", trailing: "11개 모두 통과", trailingColor: DS.Colors.successText),
            ]
        )

        // 4. Auto-management settings opened from its row.
        var settings = same
        settings.activity = nil
        settings.rows = [waitingReview, CheckRow(symbol: "text.bubble", color: DS.Colors.textSecondary, title: "해결 안 된 대화", trailing: "2개"), ciRunning]
        settings.settingsOpen = true

        let scenes: [Scene] = [
            .init(id: "01-chips", title: "칩: 현재와 제안",
                  note: "로고와 번호 뒤에 신호를 최대 두 개만 둡니다. '리뷰 대기'는 열린 PR의 기본 상태라 눈 아이콘을 빼고, CI는 글자 없이 상태 아이콘만 남깁니다. 파란 점은 팝오버를 열면 꺼집니다.",
                  kind: .chips([
                      ("현재", ChipSpec(threads: 2, ci: .running, unread: true, current: true)),
                      ("제안: 같은 상태", ChipSpec(threads: 2, ci: .running)),
                      ("제안: 변경 요청 + CI 실패 + 새 활동", ChipSpec(verdict: .changes, threads: 2, ci: .failed, unread: true)),
                      ("제안: 승인 + CI 통과", ChipSpec(verdict: .approved, ci: .passed)),
                  ])),
            .init(id: "02-same-state", title: "첨부 화면과 같은 상태",
                  note: "병합 상태를 맨 위 한 줄로 올리고 버튼을 옆에 붙입니다. 리뷰·대화·CI는 한 묶음의 한 줄짜리 행이 되고, 사용자 판단이 필요한 행(해결 안 된 대화)만 펼칩니다. 자동관리는 한 줄, 연결 끊기는 ⋯ 메뉴로 옮깁니다.",
                  kind: .popover(same)),
            .init(id: "03-needs-you", title: "변경 요청 + CI 실패, 자동관리 꺼짐",
                  note: "주 버튼은 '피클에게 맡기기' 하나입니다. 병합 버튼은 막혀 있으니 그리지 않고, 실패한 CI 행만 펼쳐 둡니다.",
                  kind: .popover(blocked)),
            .init(id: "04-ready", title: "승인 + CI 통과",
                  note: "할 일이 병합 하나뿐이라 상태 줄의 버튼만 강조합니다. 펼친 행이 없어 팝오버가 짧습니다.",
                  kind: .popover(ready)),
            .init(id: "05-settings", title: "자동관리 설정 펼침",
                  note: "자동관리 행의 설정 아이콘을 누를 때만 대응 방식과 덧붙일 말이 나옵니다. 평소에는 접혀 있습니다.",
                  kind: .popover(settings)),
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

    @MainActor static func render(_ scene: Scene, light: Bool, output: URL, manifest: inout [[String: Any]]) throws {
        let width: CGFloat = 446 + 32
        let view = SceneView(scene: scene, width: width)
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
