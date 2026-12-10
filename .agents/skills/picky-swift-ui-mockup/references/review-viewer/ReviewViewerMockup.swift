import AppKit
import SwiftUI
@testable import Picky

// Proposal only: three exclusive versions of one change to the Pickle review window (the HUD's Changes and Files viewers).
// Production code is unchanged. Nothing here adds a capability: every version shows the same data and sends the same message.
//
// The one question: where does the reviewer see what will be sent, write the overall note, and send?
//   Today  a bar under the viewer, always two rows: a one-line field for the overall note, the send button, and a hint.
//   A      one row under the viewer; the overall note is written in the send sheet.
//   B      at the bottom of the left sidebar, under the file tree; the viewer gets the full height.
//   C      a panel on the right that also lists the comments; the viewer gets the full height and gives up width.
//
// Reused production pieces
//   PickyReviewSegmentedControl, PickyReviewBranchButton, PickyReviewFilterField, PickyReviewSendButton,
//   PickyReviewTextButtonStyle, PickyReviewSidebarRowStyle, PickyReviewStatusSymbol, PickyReviewPromptBuilder.summary; the
//   models PickyReviewHunk and PickyReviewDiffLine; the policies PickyReviewLinePairing and PickyReviewInlineDiff; the
//   tree-sitter highlighter (PickyReviewSyntaxEngine, PickyReviewSyntaxLayout); the metrics, fonts, and colors the AppKit
//   tables draw with (PickyReviewMetrics, PickyReviewDiffGutter, PickyReviewFonts, PickyReviewPalette); DS tokens and
//   PickyHUDTypography.
// Redrawn with those tokens because production draws them in AppKit cells or needs a live PickyReviewStore: the toolbar
//   composition, the timeline rows, the tree rows, the diff rows, the comment card, and the send sheet.

typealias G = PickyReviewDiffGutter
typealias FG = PickyReviewFileGutter
typealias M = PickyReviewMetrics
typealias Pal = PickyReviewPalette

/// SwiftUI font from the NSFont the AppKit review cells draw with.
func F(_ font: NSFont) -> Font { Font(font as CTFont) }

// MARK: - Code coloring

@MainActor enum Syntax {
    static func highlight(_ text: String, language: PickyReviewSyntaxLanguage) -> [PickyReviewSyntaxSpan] {
        let engine = PickyReviewSyntaxEngine.shared
        return engine.queue.sync { engine.highlight(text, language: language) }
    }

    static func fileSpans(_ lines: [String], language: PickyReviewSyntaxLanguage = .typescript) -> [Int: [PickyReviewSyntaxSpan]] {
        let side = PickyReviewSyntaxLayout.joined(lines.enumerated().map { (index: $0.offset, text: $0.element) })
        return PickyReviewSyntaxLayout.distribute(highlight(side.text, language: language), over: side.lines)
    }

    static func lineSpans(_ text: String, language: PickyReviewSyntaxLanguage = .typescript) -> [PickyReviewSyntaxSpan] {
        fileSpans([text], language: language)[0] ?? []
    }
}

@MainActor enum Code {
    /// One line of code as the AppKit cells draw it: syntax colors over the body color, changed words tinted.
    static func attributed(_ text: String, spans: [PickyReviewSyntaxSpan]?, emphasis: [NSRange] = [], emphasisColor: NSColor? = nil) -> AttributedString {
        let ns = text as NSString
        let count = ns.length
        guard count > 0 else { return AttributedString(" ") }
        var tokens = [PickyReviewSyntaxToken?](repeating: nil, count: count)
        for span in spans ?? [] {
            let lower = max(0, span.range.location)
            let upper = min(count, NSMaxRange(span.range))
            if lower < upper { for index in lower..<upper { tokens[index] = span.token } }
        }
        var emphasized = [Bool](repeating: false, count: count)
        for range in emphasis {
            let lower = max(0, range.location)
            let upper = min(count, NSMaxRange(range))
            if lower < upper { for index in lower..<upper { emphasized[index] = true } }
        }
        var result = AttributedString()
        var start = 0
        while start < count {
            var end = start + 1
            while end < count, tokens[end] == tokens[start], emphasized[end] == emphasized[start] { end += 1 }
            var piece = AttributedString(ns.substring(with: NSRange(location: start, length: end - start)))
            let color = tokens[start].flatMap { Pal.syntaxColors[$0] } ?? Pal.textBody
            piece.foregroundColor = Color(nsColor: color)
            if emphasized[start], let emphasisColor { piece.backgroundColor = Color(nsColor: emphasisColor) }
            result += piece
            start = end
        }
        return result
    }
}

// MARK: - Fixture hunks

@MainActor struct Hunk {
    let model: PickyReviewHunk
    let hiddenAbove: Int?
    let title: String
    let spans: [Int: [PickyReviewSyntaxSpan]]
    let emphasis: [Int: [NSRange]]

    init(_ header: String, title: String, hidden: Int? = nil, language: PickyReviewSyntaxLanguage? = .typescript, _ lines: [PickyReviewDiffLine]) {
        let model = PickyReviewHunk(header: header, lines: lines)
        self.model = model
        hiddenAbove = hidden
        self.title = title
        if let language {
            spans = PickyReviewSyntaxLayout.hunkLineSpans(model) { Syntax.highlight($0, language: language) }
        } else {
            spans = [:]
        }
        var emphasis: [Int: [NSRange]] = [:]
        for (index, partner) in PickyReviewLinePairing.partners(model) where model.lines[index].kind == .deletion {
            if let changes = PickyReviewInlineDiff.changes(old: model.lines[index].text, new: model.lines[partner].text) {
                emphasis[index] = changes.old
                emphasis[partner] = changes.new
            }
        }
        self.emphasis = emphasis
    }
}

func c(_ old: Int, _ new: Int, _ text: String) -> PickyReviewDiffLine { .init(kind: .context, oldNumber: old, newNumber: new, text: text) }
func d(_ old: Int, _ text: String) -> PickyReviewDiffLine { .init(kind: .deletion, oldNumber: old, newNumber: 0, text: text) }
func a(_ new: Int, _ text: String) -> PickyReviewDiffLine { .init(kind: .addition, oldNumber: 0, newNumber: new, text: text) }
@MainActor enum Fx {
    static let windowSize = CGSize(width: 1_180, height: 760) // design-token-exception: production review window default (PickyReviewWindowPresenter.initialFrame)
    static let narrowWindowSize = CGSize(width: 760, height: 600) // design-token-exception: production minimum window width, fixture height
    static let panelWidth: CGFloat = 280 // design-token-exception: fixture width of version C's panel, a little under the 300pt sidebar
    static let repository = "shop"
    static let branch = "fix/login-tests"
    static let overall = "쿠키 이름을 바꾼 이유와, 이미 로그인한 사용자가 한 번 더 로그인해야 한다는 점을 PR 설명에도 적어 주세요. 테스트 이름도 새 쿠키 이름에 맞춰 주세요."

    struct Comment: Identifiable {
        let path: String
        let line: Int
        let text: String
        var id: String { "\(path):\(line)" }
    }

    static let comments: [Comment] = [
        .init(path: "tests/e2e/login.spec.ts", line: 20, text: "여기도 문자열 대신 SESSION_COOKIE 상수를 써 주세요."),
        .init(path: "tests/fixtures/session.ts", line: 3, text: "쿠키 이름이 바뀐 건 릴리즈 노트에도 적어 주세요."),
    ]

    static let session = Hunk("@@ -2,5 +2,6 @@", title: "", [
        c(2, 2, "import type { Request, Response } from \"express\";"),
        c(3, 3, "import { store } from \"./store\";"),
        c(4, 4, ""),
        d(5, "export const SESSION_COOKIE = \"sid\";"),
        a(5, "export const SESSION_COOKIE = \"shop_sid\";"),
        a(6, "const ONE_WEEK_SECONDS = 7 * 24 * 60 * 60;"),
        c(6, 7, ""),
    ])
    static let login = Hunk("@@ -16,8 +16,8 @@", title: "test(\"signs in with email and password\", async ({ page }) => {", hidden: 15, [
        c(16, 16, "  await page.getByLabel(\"Email\").fill(\"you@example.com\");"),
        c(17, 17, "  await page.getByLabel(\"Password\").fill(\"correct-horse\");"),
        c(18, 18, "  await page.getByRole(\"button\", { name: \"Sign in\" }).click();"),
        c(19, 19, ""),
        d(20, "  const cookie = (await page.context().cookies()).find((c) => c.name === \"sid\");"),
        a(20, "  const cookie = (await page.context().cookies()).find((c) => c.name === \"shop_sid\");"),
        c(21, 21, "  expect(cookie?.httpOnly).toBe(true);"),
        c(22, 22, "  await expect(page).toHaveURL(\"/account\");"),
        c(23, 23, "});"),
    ])
    static let fixture = Hunk("@@ -1,5 +1,5 @@", title: "", [
        c(1, 1, "import { createSession } from \"../../src/auth/session\";"),
        c(2, 2, ""),
        d(3, "export const SESSION_COOKIE = \"sid\";"),
        a(3, "export const SESSION_COOKIE = \"shop_sid\";"),
        c(4, 4, ""),
        c(5, 5, "export async function signedInCookie(userId: string) {"),
    ])
}

/// The two moments every version is drawn in: before anything is written, and with two comments, an overall note, and one
/// file marked as viewed.
@MainActor struct ReviewState {
    let isReviewing: Bool

    static let fresh = ReviewState(isReviewing: false)
    static let reviewing = ReviewState(isReviewing: true)

    var comments: [Fx.Comment] { isReviewing ? Fx.comments : [] }
    var overall: String { isReviewing ? Fx.overall : "" }
    var viewedCount: Int { isReviewing ? 1 : 0 }
    var canSend: Bool { isReviewing }
    /// Version C: the title of the toolbar segment that shows or hides the panel.
    var panelTitle: String { comments.isEmpty ? "코멘트" : "코멘트 \(comments.count)" }
    /// The sentence production's send bar shows.
    var summary: String { PickyReviewPromptBuilder.summary(pendingCount: comments.count, hasOverallComment: !overall.isEmpty) }
}

// MARK: - Window

struct ReviewToolbar: View {
    let detail: String
    let mode: PickyReviewMode
    /// Version C only: the segment that shows or hides the review panel.
    var panelToggle: (title: String, isOpen: Bool)?

    var body: some View {
        HStack(spacing: DS.Spacing.space3) {
            VStack(alignment: .leading, spacing: 2) { // design-token-exception: production title/detail gap (PickyReviewToolbar)
                Text(verbatim: "\(Fx.repository) \u{00B7} \(Fx.branch)")
                    .font(PickyHUDTypography.bodySemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                Text(verbatim: detail)
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textSecondary)
                    .lineLimit(1)
            }
            Spacer(minLength: DS.Spacing.space3)
            PickyReviewSegmentedControl(
                segments: [
                    .init(id: PickyReviewMode.changes.rawValue, title: L10n.t("hud.review.mode.changes")),
                    .init(id: PickyReviewMode.files.rawValue, title: L10n.t("hud.review.mode.files")),
                ],
                selectedID: mode.rawValue,
                accessibilityLabel: L10n.t("hud.review.mode.accessibilityLabel"),
                onSelect: { _ in }
            )
            if mode == .changes {
                PickyReviewSegmentedControl(
                    segments: [
                        .init(id: "unified", title: L10n.t("hud.review.layout.unified"), systemImage: "text.alignleft"),
                        .init(id: "split", title: L10n.t("hud.review.layout.split"), systemImage: "rectangle.split.2x1"),
                    ],
                    selectedID: "unified",
                    accessibilityLabel: L10n.t("hud.review.layout.accessibilityLabel"),
                    onSelect: { _ in }
                )
            }
            PickyReviewSegmentedControl(
                segments: [.init(id: "wrap", title: L10n.t("hud.review.wrap"), systemImage: "arrow.turn.down.left")],
                selectedID: "",
                accessibilityLabel: L10n.t("hud.review.wrap"),
                onSelect: { _ in }
            )
            if let panelToggle {
                PickyReviewSegmentedControl(
                    segments: [.init(id: "panel", title: panelToggle.title)],
                    selectedID: panelToggle.isOpen ? "panel" : "",
                    accessibilityLabel: panelToggle.title,
                    onSelect: { _ in }
                )
            }
            Button(action: {}) {
                Image(systemName: "arrow.clockwise")
                    .font(PickyHUDTypography.supportingSemibold)
                    .frame(width: PickyComposerToolbarMetrics.controlSize, height: PickyComposerToolbarMetrics.controlSize)
            }
            .buttonStyle(PickyReviewSidebarRowStyle(isSelected: false))
            .foregroundColor(DS.Colors.textSecondary)
        }
        .padding(.horizontal, DS.Spacing.space4)
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface2)
    }
}

/// Production's send bar (PickyReviewSendBar): the summary, a one-line field, the send button, and the hint under them.
struct ReviewSendBar: View {
    let state: ReviewState

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: DS.Spacing.space2) {
                Label(state.summary, systemImage: "text.bubble")
                    .font(PickyHUDTypography.supportingMedium)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize()
                PickyReviewFilterField(text: .constant(state.overall), placeholderKey: "hud.review.send.confirm.overallHeading", systemImage: nil)
                PickyReviewSendButton(isEnabled: state.canSend, action: {})
            }
            Text(L10n.t("hud.review.hint"))
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
        }
        .padding(.horizontal, DS.Spacing.space4)
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface1)
    }
}

struct ReviewWindow: View {
    let state: ReviewState
    var size = Fx.windowSize
    var panelToggle: (title: String, isOpen: Bool)?
    /// Version B: under the file tree.
    var sidebarFooter: AnyView?
    /// Today and version A: under the viewer.
    var bottom: AnyView?
    /// Version C: right of the viewer.
    var panel: AnyView?

    var body: some View {
        VStack(spacing: 0) {
            ReviewToolbar(detail: L10n.t("hud.review.scope.uncommitted.detail"), mode: .changes, panelToggle: panelToggle)
            Divider()
            HStack(spacing: 0) {
                ReviewSidebar(timeline: Side.timeline, fileCount: 3, viewedCount: state.viewedCount, tree: Side.tree(state), footer: sidebarFooter)
                    .frame(width: PickyReviewSidebarWidthPolicy.defaultWidth)
                    .frame(minHeight: 0, maxHeight: .infinity, alignment: .top)
                    .clipped()
                    .background(DS.Colors.surface2.opacity(0.6))
                Divider()
                VStack(spacing: 0) {
                    DiffPane(state: state)
                        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .top)
                        .clipped()
                    if let bottom {
                        Divider()
                        bottom
                    }
                }
                .frame(minWidth: 0, maxWidth: .infinity)
                if let panel {
                    Divider()
                    panel
                }
            }
        }
        .frame(width: size.width, height: size.height)
        .background(DS.Colors.surface1)
    }
}

@MainActor enum Side {
    static let timeline: [TimelineRowSpec] = [
        .init(id: "wt", kind: .workingTree, title: L10n.t("hud.review.timeline.workingTree"),
              meta: Meta.files(3) + Meta.separator + Meta.stats(4, 3), selected: true),
        .init(id: "c1", kind: .commit, title: "test: cover the signed-in redirect",
              meta: Text(verbatim: "9d2e7f1").font(PickyHUDTypography.metaMonospacedMedium).foregroundColor(DS.Colors.textTertiary)
                + Meta.separator + Meta.plain("1시간 전") + Meta.separator + Meta.stats(12, 0)),
    ]

    static func tree(_ state: ReviewState) -> [TreeRowSpec] {
        let comments = state.comments.isEmpty ? 0 : 1
        return [
            .init(id: "src", depth: 0, name: "src/auth", isFolder: true),
            .init(id: "session", depth: 1, name: "session.ts", status: .modified, viewed: state.viewedCount > 0, selected: true),
            .init(id: "tests", depth: 0, name: "tests", isFolder: true),
            .init(id: "e2e", depth: 1, name: "e2e", isFolder: true),
            .init(id: "login", depth: 2, name: "login.spec.ts", status: .modified, comments: comments),
            .init(id: "fixtures", depth: 1, name: "fixtures", isFolder: true),
            .init(id: "fixture", depth: 2, name: "session.ts", status: .modified, comments: comments),
        ]
    }
}

// MARK: - Sidebar

struct TimelineRowSpec: Identifiable {
    enum Kind { case workingTree, commit }
    let id: String
    let kind: Kind
    let title: String
    let meta: Text
    var selected = false
}

struct TreeRowSpec: Identifiable {
    let id: String
    let depth: Int
    let name: String
    var isFolder = false
    var status: PickyReviewFileStatus?
    var comments = 0
    var viewed = false
    var selected = false
}

@MainActor enum Meta {
    static let separator = Text(verbatim: " · ").foregroundColor(DS.Colors.textTertiary)
    static func stats(_ additions: Int, _ deletions: Int) -> Text {
        Text(verbatim: "+\(additions)").foregroundColor(DS.Colors.successText)
            + Text(verbatim: " \u{2212}\(deletions)").foregroundColor(DS.Colors.destructiveText)
    }
    static func files(_ count: Int) -> Text {
        Text(L10n.t("hud.review.sidebar.fileCount", Int64(count))).foregroundColor(DS.Colors.textTertiary)
    }
    static func plain(_ text: String) -> Text { Text(verbatim: text).foregroundColor(DS.Colors.textTertiary) }
}

struct ReviewSidebar: View {
    let timeline: [TimelineRowSpec]
    let fileCount: Int
    let viewedCount: Int
    let tree: [TreeRowSpec]
    /// Version B only: what sits at the bottom of the column, under the file tree.
    var footer: AnyView?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                PickyReviewBranchButton(name: Fx.branch, isOpen: false, action: {})
                VStack(spacing: 0) {
                    ForEach(Array(timeline.enumerated()), id: \.element.id) { index, row in
                        TimelineRow(spec: row, isFirst: index == 0)
                    }
                    TimelineFooter(text: L10n.t("hud.review.timeline.base", "origin/main"))
                }
                .padding(.vertical, DS.Spacing.space2)
            }
            .padding([.horizontal, .top], DS.Spacing.space3)
            .padding(.bottom, DS.Spacing.space2)
            Divider().padding(.horizontal, DS.Spacing.space3)
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                HStack(spacing: DS.Spacing.space2) {
                    Text(L10n.t("hud.review.sidebar.fileCount", Int64(fileCount)))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(L10n.t("hud.review.sidebar.viewedProgress", Int64(viewedCount), Int64(fileCount)))
                        .font(PickyHUDTypography.metaMedium)
                        .foregroundColor(DS.Colors.textTertiary)
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.down.right.and.arrow.up.left")
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                        .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                }
                GeometryReader { proxy in
                    ZStack(alignment: .leading) {
                        Capsule().fill(DS.Colors.surface3)
                        Capsule().fill(DS.Colors.success)
                            .frame(width: proxy.size.width * CGFloat(viewedCount) / CGFloat(max(fileCount, 1)))
                    }
                }
                .frame(height: 3)
                PickyReviewFilterField(text: .constant(""))
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(tree) { TreeRow(spec: $0) }
                }
            }
            .padding(DS.Spacing.space3)
            Spacer(minLength: 0)
            if let footer {
                Divider().padding(.horizontal, DS.Spacing.space3)
                footer
            }
        }
    }
}

struct TimelineRow: View {
    let spec: TimelineRowSpec
    let isFirst: Bool

    private static let railX: CGFloat = 15 // design-token-exception: production rail center (PickyReviewTimelineList.railX)

    var body: some View {
        let selected = spec.selected
        HStack(alignment: .center, spacing: DS.Spacing.space2) {
            Color.clear.frame(width: 14, height: 1)
            VStack(alignment: .leading, spacing: 2) { // design-token-exception: production row text gap
                Text(verbatim: spec.title)
                    .font(spec.selected ? PickyHUDTypography.supportingMedium : PickyHUDTypography.supporting)
                    .foregroundColor(spec.selected ? DS.Colors.textPrimary : DS.Colors.textBody)
                    .lineLimit(1)
                spec.meta
                    .font(PickyHUDTypography.meta)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 7) // design-token-exception: production two-line row padding (PickyReviewTimelineList.row)
        .padding(.horizontal, DS.Spacing.space2)
        .background(alignment: .leading) { rail(selected: selected) }
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                .fill(selected ? DS.Colors.accentSubtle : .clear)
        )
    }

    private func rail(selected: Bool) -> some View {
        Canvas { context, size in
            let x = Self.railX - DS.Spacing.space2
            let width: CGFloat = 1.5
            let nodeY: CGFloat = 15
            let lineColor = DS.Colors.borderStrong
            if !isFirst {
                context.fill(Path(CGRect(x: x - width / 2, y: 0, width: width, height: nodeY)), with: .color(lineColor))
            }
            context.fill(Path(CGRect(x: x - width / 2, y: nodeY, width: width, height: size.height - nodeY)), with: .color(lineColor))
            do {
                let radius: CGFloat = 4.5
                let ring = Path(ellipseIn: CGRect(x: x - radius - 2, y: nodeY - radius - 2, width: radius * 2 + 4, height: radius * 2 + 4))
                let circle = Path(ellipseIn: CGRect(x: x - radius, y: nodeY - radius, width: radius * 2, height: radius * 2))
                context.fill(ring, with: .color(DS.Colors.surface2))
                let color = selected ? DS.Colors.accent : DS.Colors.textTertiary
                if spec.kind == .commit {
                    context.fill(circle, with: .color(color))
                } else {
                    context.stroke(circle, with: .color(color), style: StrokeStyle(lineWidth: 1.5, dash: [2, 1.6]))
                }
            }
        }
        .frame(width: 14)
        .padding(.leading, DS.Spacing.space2)
    }
}

struct TimelineFooter: View {
    let text: String

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Color.clear.frame(width: 14, height: 1)
            Text(verbatim: text)
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 26)
        .background(alignment: .leading) {
            Canvas { context, _ in
                let x: CGFloat = 15 - DS.Spacing.space2
                context.fill(Path(CGRect(x: x - 0.75, y: 0, width: 1.5, height: 13)), with: .color(DS.Colors.borderStrong))
                let radius: CGFloat = 3.5
                context.fill(Path(ellipseIn: CGRect(x: x - radius - 2, y: 13 - radius - 2, width: radius * 2 + 4, height: radius * 2 + 4)), with: .color(DS.Colors.surface2))
                context.stroke(Path(ellipseIn: CGRect(x: x - radius, y: 13 - radius, width: radius * 2, height: radius * 2)), with: .color(DS.Colors.textTertiary), lineWidth: 1.25)
            }
            .frame(width: 14)
            .padding(.leading, DS.Spacing.space2)
        }
    }
}

struct TreeRow: View {
    let spec: TreeRowSpec

    var body: some View {
        Button(action: {}) {
            HStack(spacing: 6) { // design-token-exception: production item spacing (PickyReviewSidebar.itemSpacing)
                if spec.isFolder {
                    Image(systemName: "chevron.down")
                        .font(PickyHUDTypography.minimumSemibold)
                        .foregroundColor(DS.Colors.textTertiary)
                        .frame(width: 10)
                    Image(systemName: "folder.fill")
                        .font(PickyHUDTypography.supporting)
                        .foregroundColor(DS.Colors.textTertiary)
                } else {
                    Color.clear.frame(width: 10)
                    if let status = spec.status {
                        Image(systemName: PickyReviewStatusSymbol.name(status))
                            .font(PickyHUDTypography.supporting)
                            .foregroundColor(Color(nsColor: Pal.statusText(status)))
                    }
                }
                Text(verbatim: spec.name)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(spec.viewed ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                    .lineLimit(1)
                    .fixedSize()
                Spacer(minLength: DS.Spacing.space2)
                if spec.comments > 0 {
                    HStack(spacing: 2) { // design-token-exception: production badge gap
                        Image(systemName: "text.bubble")
                        Text(verbatim: "\(spec.comments)")
                    }
                    .font(PickyHUDTypography.metaMedium)
                    .foregroundColor(DS.Colors.textSecondary)
                }
                if !spec.isFolder {
                    Image(systemName: spec.viewed ? "checkmark.square.fill" : "square")
                        .font(PickyHUDTypography.supporting)
                        .foregroundColor(spec.viewed ? DS.Colors.success : DS.Colors.borderStrong)
                        .frame(width: DS.Spacing.space5, height: DS.Spacing.space5)
                }
            }
            .padding(.leading, CGFloat(spec.depth) * DS.Spacing.space4 + DS.Spacing.space1)
            .padding(.trailing, DS.Spacing.space2)
            .frame(height: 26)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: spec.selected))
    }
}

// MARK: - Diff rows

struct FileHeaderRow: View {
    let path: String
    let status: PickyReviewFileStatus
    let additions: Int
    let deletions: Int
    var comments = 0
    /// A file marked as viewed collapses (PickyReviewStore.toggleViewed).
    var viewed = false

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: viewed ? "chevron.right" : "chevron.down")
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(DS.Colors.textSecondary)
                .frame(width: 10)
            Image(systemName: PickyReviewStatusSymbol.name(status))
                .font(PickyHUDTypography.supporting)
                .foregroundColor(Color(nsColor: Pal.statusText(status)))
            Text(verbatim: path)
                .font(F(PickyReviewFonts.path))
                .foregroundColor(viewed ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.head)
            Spacer(minLength: DS.Spacing.space3)
            if comments > 0 {
                HStack(spacing: 2) { // design-token-exception: production badge gap
                    Image(systemName: "text.bubble")
                    Text(verbatim: "\(comments)")
                }
                .font(PickyHUDTypography.metaMonospacedMedium)
                .foregroundColor(DS.Colors.textSecondary)
            }
            (Text(verbatim: "+\(additions)").foregroundColor(DS.Colors.successText)
                + Text(verbatim: " \u{2212}\(deletions)").foregroundColor(DS.Colors.destructiveText))
                .font(PickyHUDTypography.metaMonospacedMedium)
            Image(systemName: "doc.text")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textSecondary)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: viewed ? "checkmark.square.fill" : "square")
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(viewed ? DS.Colors.success : DS.Colors.borderStrong)
                Text(L10n.t("hud.review.viewed"))
                    .font(F(PickyReviewFonts.label))
                    .foregroundColor(DS.Colors.textSecondary)
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .frame(height: M.fileHeaderHeight)
        .background(DS.Colors.surface2)
        .overlay(alignment: .top) { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }
        .overlay(alignment: .bottom) { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }
    }
}

struct HunkHeaderRow: View {
    let hidden: Int?
    let title: String

    var body: some View {
        HStack(spacing: 0) {
            Image(systemName: "ellipsis")
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
                .frame(width: G.numberWidth * 2)
            Color.clear.frame(width: G.textX - G.numberWidth * 2)
            if let hidden {
                Text(L10n.t("hud.review.hiddenLines.count", Int64(hidden)))
                    .font(F(PickyReviewFonts.meta))
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize()
                    .padding(.trailing, DS.Spacing.space3)
            }
            Text(verbatim: title)
                .font(F(PickyReviewFonts.code))
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
                .fixedSize()
            Spacer(minLength: 0)
        }
        .frame(height: M.hunkHeight)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        .background(DS.Colors.surface2)
        .clipped()
    }
}

struct DiffLineRow: View {
    let line: PickyReviewDiffLine
    let spans: [PickyReviewSyntaxSpan]?
    var emphasis: [NSRange] = []
    var inDraft = false

    var body: some View {
        HStack(spacing: 0) {
            number(line.oldNumber)
            number(line.newNumber)
            Color.clear.frame(width: DS.Spacing.space1)
            marker.frame(width: M.markerWidth, alignment: .leading)
            Text(Code.attributed(line.text, spans: spans, emphasis: emphasis, emphasisColor: line.kind == .addition ? Pal.additionEmphasis : Pal.deletionEmphasis))
                .font(F(PickyReviewFonts.code))
                .lineLimit(1)
                .fixedSize()
            Spacer(minLength: 0)
        }
        .frame(height: M.lineHeight)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        .background(background)
        .overlay(alignment: .leading) {
            if inDraft { Rectangle().fill(DS.Colors.accent).frame(width: 3) }
        }
        .clipped()
    }

    private func number(_ value: Int) -> some View {
        Text(verbatim: value > 0 ? "\(value)" : "")
            .font(F(PickyReviewFonts.lineNumber))
            .foregroundColor(DS.Colors.textTertiary)
            .padding(.trailing, DS.Spacing.space1)
            .frame(width: G.numberWidth, alignment: .trailing)
    }

    @ViewBuilder private var marker: some View {
        switch line.kind {
        case .addition: Text(verbatim: "+").font(F(PickyReviewFonts.code)).foregroundColor(DS.Colors.successText)
        case .deletion: Text(verbatim: "\u{2212}").font(F(PickyReviewFonts.code)).foregroundColor(DS.Colors.destructiveText)
        case .context: Color.clear
        }
    }

    @ViewBuilder private var background: some View {
        ZStack {
            switch line.kind {
            case .addition: DS.Colors.diffAdditionBackground
            case .deletion: DS.Colors.diffDeletionBackground
            case .context: Color.clear
            }
            if inDraft { DS.Colors.accentSubtle }
        }
    }
}

/// A hunk and whatever sits under its lines (comment cards, the editor).
struct HunkView: View {
    let hunk: Hunk
    var inserts: [Int: AnyView] = [:]
    var draftLines: Set<Int> = []
    var lines: Range<Int>?
    var showsHeader = true

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if showsHeader { HunkHeaderRow(hidden: hunk.hiddenAbove, title: hunk.title) }
            ForEach(Array(lines ?? hunk.model.lines.indices), id: \.self) { index in
                DiffLineRow(line: hunk.model.lines[index], spans: hunk.spans[index], emphasis: hunk.emphasis[index] ?? [], inDraft: draftLines.contains(index))
                if let insert = inserts[index] { insert }
            }
        }
    }
}

struct FileGap: View {
    var body: some View { Color.clear.frame(height: M.gapHeight) }
}

/// Where a card sits under a code line: from just before the code column, at most the production card width.
struct CardSlot<Content: View>: View {
    var leading: CGFloat = G.textX - DS.Spacing.space2
    @ViewBuilder let content: Content

    var body: some View {
        content
            .frame(maxWidth: M.commentCardMaxWidth, alignment: .leading)
            .padding(.leading, leading)
            .padding(.trailing, M.trailingInset)
            .padding(.top, DS.Spacing.space1)
            .padding(.bottom, DS.Spacing.space1)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
    }
}

/// The production comment card's shell (PickyReviewCommentCell): surface fill, hairline, surface radius.
struct CardShell<Content: View>: View {
    var border: Color = DS.Colors.borderSubtle
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) { content }
            .padding(DS.Spacing.space3)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface1))
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(border))
    }
}

struct QuietAction: View {
    let title: String
    var color: Color = DS.Colors.textSecondary

    var body: some View {
        Button(title) {}
            .buttonStyle(PickyReviewTextButtonStyle(color: color))
            .fixedSize()
    }
}

// MARK: - The viewer's content (the same in every version)

/// An unsent comment as production draws it (PickyReviewCommentCell).
struct CommentCard: View {
    let comment: Fx.Comment

    var body: some View {
        CardSlot {
            CardShell {
                HStack(spacing: DS.Spacing.space2) {
                    Text(L10n.t("hud.review.comment.mine"))
                        .font(F(PickyReviewFonts.labelSemibold))
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(L10n.t("hud.review.comment.line", Int64(comment.line)))
                        .font(F(PickyReviewFonts.meta))
                        .foregroundColor(DS.Colors.textTertiary)
                    Spacer(minLength: DS.Spacing.space2)
                    Text(L10n.t("hud.review.comment.edit")).font(F(PickyReviewFonts.label)).foregroundColor(DS.Colors.textSecondary)
                    Text(L10n.t("hud.review.comment.delete")).font(F(PickyReviewFonts.label)).foregroundColor(DS.Colors.textSecondary)
                }
                Text(verbatim: comment.text)
                    .font(F(PickyReviewFonts.commentBody))
                    .foregroundColor(DS.Colors.textBody)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct DiffPane: View {
    let state: ReviewState

    var body: some View {
        let hasComments = !state.comments.isEmpty
        let sessionViewed = state.viewedCount > 0
        VStack(alignment: .leading, spacing: 0) {
            FileHeaderRow(path: "src/auth/session.ts", status: .modified, additions: 2, deletions: 1, viewed: sessionViewed)
            if !sessionViewed { HunkView(hunk: Fx.session) }
            FileGap()
            FileHeaderRow(path: "tests/e2e/login.spec.ts", status: .modified, additions: 1, deletions: 1, comments: hasComments ? 1 : 0)
            HunkView(hunk: Fx.login, inserts: hasComments ? [5: AnyView(CommentCard(comment: Fx.comments[0]))] : [:])
            FileGap()
            FileHeaderRow(path: "tests/fixtures/session.ts", status: .modified, additions: 1, deletions: 1, comments: hasComments ? 1 : 0)
            HunkView(hunk: Fx.fixture, inserts: hasComments ? [3: AnyView(CommentCard(comment: Fx.comments[1]))] : [:])
            FileGap()
        }
    }
}

// MARK: - Pieces the versions share

/// A text box that grows with its text, in the chrome of the review window's fields (PickyReviewFilterField). Production
/// would use PickyGrowingTextEditor; the picture only needs the box and the words.
struct OverallNoteArea: View {
    let text: String
    let minHeight: CGFloat
    var isFocused = false

    var body: some View {
        Text(verbatim: text.isEmpty ? L10n.t("hud.review.send.confirm.overallHeading") : text)
            .font(PickyHUDTypography.supporting)
            .foregroundColor(text.isEmpty ? DS.Colors.textTertiary : DS.Colors.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(DS.Spacing.space2)
            .frame(minWidth: 0, maxWidth: .infinity, minHeight: minHeight, alignment: .topLeading)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(isFocused ? DS.Colors.accent : DS.Colors.borderSubtle))
    }
}

struct SummaryLabel: View {
    let state: ReviewState
    var font = PickyHUDTypography.supportingMedium

    var body: some View {
        Label(state.summary, systemImage: "text.bubble")
            .font(font)
            .foregroundColor(DS.Colors.textSecondary)
            .lineLimit(1)
    }
}

struct HintText: View {
    var body: some View {
        Text(L10n.t("hud.review.hint"))
            .font(PickyHUDTypography.meta)
            .foregroundColor(DS.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Version A: one row under the viewer

/// One row. It says what will be sent and holds the one button; the overall note is written in the send sheet.
struct VersionABar: View {
    let state: ReviewState

    var body: some View {
        HStack(spacing: DS.Spacing.space3) {
            if state.canSend {
                SummaryLabel(state: state)
                Spacer(minLength: DS.Spacing.space3)
                PickyReviewSendButton(isEnabled: true, action: {})
            } else {
                // Nothing to send yet: the hint takes the summary's place, and no disabled button is drawn.
                Label(L10n.t("hud.review.hint"), systemImage: "text.bubble")
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
                Spacer(minLength: DS.Spacing.space3)
                Button(L10n.t("hud.review.send.overallOnly")) {}
                    .buttonStyle(PickyReviewTextButtonStyle(color: DS.Colors.textSecondary))
                    .fixedSize()
            }
        }
        .frame(height: PickyComposerToolbarMetrics.controlSize)
        .padding(.horizontal, DS.Spacing.space4)
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface1)
    }
}

/// PickyReviewSendSheet with the overall note written here instead of shown read-only.
struct VersionASendSheet: View {
    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            Text(L10n.t("hud.review.send.confirm.title"))
                .font(PickyHUDTypography.title)
                .foregroundColor(DS.Colors.textPrimary)
            Text(L10n.t("hud.review.send.confirm.idle"))
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textSecondary)
            Text(L10n.t("hud.review.send.confirm.commentsHeading", Int64(Fx.comments.count)))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textSecondary)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(Fx.comments.enumerated()), id: \.element.id) { index, comment in
                    if index > 0 { Divider() }
                    row(comment)
                }
            }
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
            Text(L10n.t("hud.review.send.confirm.overallHeading"))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textSecondary)
            OverallNoteArea(text: Fx.overall, minHeight: PickyComposerToolbarMetrics.controlSize * 3, isFocused: true)
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: "chevron.right").font(PickyHUDTypography.metaSemibold)
                Text(L10n.t("hud.review.send.confirm.showMessage")).font(PickyHUDTypography.supportingMedium)
            }
            .foregroundColor(DS.Colors.textSecondary)
            HStack(spacing: DS.Spacing.space2) {
                Spacer()
                SheetButton(title: L10n.t("hud.review.draft.cancel"), primary: false)
                SheetButton(title: L10n.t("hud.review.send.confirm.comments", Int64(Fx.comments.count)), primary: true)
            }
        }
        .padding(DS.Spacing.space5)
        .frame(width: 560) // design-token-exception: production sheet width (PickyReviewSendSheet)
        .background(DS.Colors.surface1)
    }

    private func row(_ comment: Fx.Comment) -> some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2) {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                Text(verbatim: comment.path)
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                Text(L10n.t("hud.review.comment.line", Int64(comment.line)))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                Text(verbatim: comment.text)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textBody)
                    .lineLimit(2)
            }
            Spacer(minLength: DS.Spacing.space2)
            Text(L10n.t("hud.review.comment.delete")).font(PickyHUDTypography.labelMedium).foregroundColor(DS.Colors.textSecondary)
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
    }
}

/// The sheet's system buttons, drawn: the offscreen host has no key window to give the default button its color.
struct SheetButton: View {
    let title: String
    let primary: Bool

    var body: some View {
        Text(verbatim: title)
            .font(primary ? PickyHUDTypography.labelSemibold : PickyHUDTypography.labelMedium)
            .foregroundColor(primary ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
            .padding(.horizontal, DS.Spacing.space3)
            .frame(height: PickyComposerToolbarMetrics.controlSize - DS.Spacing.space1)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).fill(primary ? DS.Colors.accent : DS.Colors.surface3))
            .fixedSize()
    }
}

// MARK: - Version B: at the bottom of the sidebar

/// The sidebar then reads top to bottom in the order of the work: what to look at, which files, what to send.
struct VersionBSendCard: View {
    let state: ReviewState

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            SummaryLabel(state: state)
            if !state.canSend { HintText() }
            OverallNoteArea(text: state.overall, minHeight: PickyComposerToolbarMetrics.controlSize * 2)
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                PickyReviewSendButton(isEnabled: state.canSend, action: {})
            }
        }
        .padding(DS.Spacing.space3)
    }
}

// MARK: - Version C: a panel on the right

/// Everything that will be sent, readable without opening the send sheet: the comments (a click goes to the line), the
/// overall note, and the button.
struct VersionCPanel: View {
    let state: ReviewState

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SummaryLabel(state: state, font: PickyHUDTypography.labelSemibold)
                .padding([.horizontal, .top], DS.Spacing.space3)
                .padding(.bottom, DS.Spacing.space2)
            if state.comments.isEmpty {
                HintText()
                    .padding(.horizontal, DS.Spacing.space3)
            } else {
                VStack(alignment: .leading, spacing: 1) { // design-token-exception: production row spacing of the sidebar tree (PickyReviewSidebar.rowSpacing)
                    ForEach(state.comments) { row($0) }
                }
                .padding(.horizontal, DS.Spacing.space1)
            }
            Spacer(minLength: 0)
            Divider().padding(.horizontal, DS.Spacing.space3)
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                if !state.overall.isEmpty {
                    // The placeholder names the box while it is empty; a caption does once it holds text.
                    Text(L10n.t("hud.review.send.confirm.overallHeading"))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                }
                OverallNoteArea(text: state.overall, minHeight: PickyComposerToolbarMetrics.controlSize * 3)
                HStack(spacing: 0) {
                    Spacer(minLength: 0)
                    PickyReviewSendButton(isEnabled: state.canSend, action: {})
                }
            }
            .padding(DS.Spacing.space3)
        }
        .frame(width: Fx.panelWidth)
        .frame(minHeight: 0, maxHeight: .infinity, alignment: .top)
        .background(DS.Colors.surface2.opacity(0.6))
    }

    private func row(_ comment: Fx.Comment) -> some View {
        Button(action: {}) {
            VStack(alignment: .leading, spacing: 2) { // design-token-exception: path/body gap as the send sheet rows
                HStack(spacing: DS.Spacing.space1 + 2) {
                    Text(verbatim: comment.path)
                        .font(PickyHUDTypography.labelMonospacedSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.head)
                    Text(L10n.t("hud.review.comment.line", Int64(comment.line)))
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                        .fixedSize()
                    Spacer(minLength: 0)
                }
                Text(verbatim: comment.text)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textBody)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space2 - 2)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: false))
    }
}

// MARK: - Render

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let view: AnyView
    var appearances: [Bool] = [false, true] // false = dark
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let fresh = ReviewState.fresh
            let reviewing = ReviewState.reviewing
            let specs: [SceneSpec] = [
                .init(id: "0-today-1-fresh", title: "지금 · 코멘트를 달기 전",
                      note: "뷰어 아래 바가 늘 두 줄입니다. 보낼 게 없는데도 빈 입력 칸과 꺼진 버튼이 있고, 안내 문장은 코멘트를 단 뒤에도 그대로 남습니다.",
                      view: AnyView(ReviewWindow(state: fresh, bottom: AnyView(ReviewSendBar(state: fresh))))),
                .init(id: "0-today-2-reviewing", title: "지금 · 코멘트 2개와 전체 의견을 쓴 상태",
                      note: "전체 의견 칸이 한 줄이라 줄을 바꿔 쓸 수 없고, 긴 의견은 끝이 잘려 보입니다(예시는 두 문장인데 뒤 문장이 잘렸습니다). 단 코멘트를 한꺼번에 보려면 '피클에 보내기'를 눌러 확인 창을 열어야 합니다.",
                      view: AnyView(ReviewWindow(state: reviewing, bottom: AnyView(ReviewSendBar(state: reviewing))))),
                .init(id: "a-1-fresh", title: "A · 아래 한 줄 · 코멘트를 달기 전",
                      note: "바가 한 줄로 줄어듭니다. 보낼 게 없으면 안내 문장이 요약 자리에 오고, 꺼진 버튼 대신 '전체 의견만 보내기'가 있습니다. 사이드바와 뷰어는 지금 그대로입니다.",
                      view: AnyView(ReviewWindow(state: fresh, bottom: AnyView(VersionABar(state: fresh))))),
                .init(id: "a-2-reviewing", title: "A · 아래 한 줄 · 코멘트 2개와 전체 의견",
                      note: "무엇을 보낼지 한 문장과 버튼 하나만 남습니다. 전체 의견은 바에 없고, 보낼 때 여는 확인 창에서 씁니다(다음 장면).",
                      view: AnyView(ReviewWindow(state: reviewing, bottom: AnyView(VersionABar(state: reviewing))))),
                .init(id: "a-3-sheet", title: "A · 확인 창에서 전체 의견 쓰기",
                      note: "지금은 읽기만 하던 전체 의견 자리가 여러 줄 입력 칸이 됩니다. 코멘트 목록과 버튼은 지금과 같습니다. 대신 전체 의견만 보낼 때도 이 창을 한 번 거칩니다.",
                      view: AnyView(VersionASendSheet())),
                .init(id: "b-1-fresh", title: "B · 왼쪽 사이드바 아래 · 코멘트를 달기 전",
                      note: "보내기 영역이 파일 목록 아래로 옵니다. 사이드바를 위에서 아래로 읽으면 검토 순서(볼 범위, 파일, 보내기)가 되고, 뷰어는 창 끝까지 코드를 보여 줍니다. 안내 문장은 보낼 게 없을 때만 나옵니다.",
                      view: AnyView(ReviewWindow(state: fresh, sidebarFooter: AnyView(VersionBSendCard(state: fresh))))),
                .init(id: "b-2-reviewing", title: "B · 왼쪽 사이드바 아래 · 코멘트 2개와 전체 의견",
                      note: "전체 의견이 여러 줄로 다 보입니다. 대신 파일 목록이 쓸 높이가 그만큼 줄어서, 파일이 많으면 목록을 더 스크롤합니다.",
                      view: AnyView(ReviewWindow(state: reviewing, sidebarFooter: AnyView(VersionBSendCard(state: reviewing))))),
                .init(id: "c-1-fresh", title: "C · 오른쪽 검토 패널 · 코멘트를 달기 전",
                      note: "보낼 내용이 오른쪽 패널에 모입니다. 툴바의 '코멘트' 단추로 패널을 접고 폅니다. 뷰어는 창 끝까지 내려가지만 폭이 280pt 줄어서 긴 줄이 더 잘립니다.",
                      view: AnyView(ReviewWindow(state: fresh, panelToggle: (fresh.panelTitle, true), panel: AnyView(VersionCPanel(state: fresh))))),
                .init(id: "c-2-reviewing", title: "C · 오른쪽 검토 패널 · 코멘트 2개와 전체 의견",
                      note: "단 코멘트가 확인 창을 열지 않아도 목록으로 보이고, 누르면 그 줄로 갑니다. 전체 의견도 여러 줄로 보입니다. 세 버전 중 바뀌는 범위가 가장 큽니다.",
                      view: AnyView(ReviewWindow(state: reviewing, panelToggle: (reviewing.panelTitle, true), panel: AnyView(VersionCPanel(state: reviewing))))),
                .init(id: "c-3-narrow", title: "C · 좁은 창 (760pt) · 패널을 접은 상태",
                      note: "창이 좁으면 패널을 펼 자리가 없습니다(사이드바 300 + 뷰어 최소 420 + 패널 280 = 1000pt). 접힌 채로 시작하고 툴바 단추에 개수만 보입니다. 이 폭에서 패널을 어떻게 열지는 정해야 합니다.",
                      view: AnyView(ReviewWindow(state: reviewing, size: Fx.narrowWindowSize, panelToggle: (reviewing.panelTitle, false))),
                      appearances: [true]),
            ]
            for spec in specs {
                for light in spec.appearances { try render(spec, light: light, output: output, manifest: &manifest) }
            }
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyReviewSegmentedControl, PickyReviewBranchButton, PickyReviewFilterField, PickyReviewSendButton, PickyReviewTextButtonStyle, PickyReviewSidebarRowStyle, review models and policies, tree-sitter highlighter; rows, headers, cards, and sheet redrawn with PickyReviewMetrics/Fonts/Palette and DS tokens",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, output: URL, manifest: inout [[String: Any]]) throws {
        let base = spec.view
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: base)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let fit = host.fittingSize
        let size = CGSize(width: ceil(fit.width), height: ceil(fit.height))
        guard size.width > 0, size.height > 0 else { throw NSError(domain: "Invalid geometry \(spec.id) \(size)", code: 1) }
        let view = base.frame(width: size.width, height: size.height, alignment: .topLeading)
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let name = "\(spec.id)-\(light ? "light" : "dark").png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": "\(spec.id)-\(light ? "light" : "dark")", "title": spec.title, "note": spec.note, "file": name,
                         "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
                         "scale": 1, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
