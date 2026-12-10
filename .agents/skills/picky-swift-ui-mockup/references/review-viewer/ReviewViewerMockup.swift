import AppKit
import SwiftUI
@testable import Picky

// Proposal only: three improvements to the Pickle review window (the HUD's Changes and Files viewers). Production code is unchanged.
//
//   1. 보낸 뒤 바뀐 것만 보기: after "피클에 보내기", the working tree is remembered, the timeline gets a "검토 보낸 뒤" row, and
//      the viewer shows what changed since then with each sent comment's state (its lines changed / unchanged).
//   2. 코멘트 의도: a comment is a 수정 요청, a 질문 (answer only, no code change), or a 코드 제안 (the replacement lines), and the
//      message to the Pickle says which is which.
//   3. 파일 뷰어 제자리 비교: a change marker opens the previous lines in place, the header counts the changes, and a ruler on
//      the right shows where the changes and comments are in the whole file.
//
// Reused production pieces
//   PickyReviewSegmentedControl, PickyReviewBranchButton, PickyReviewFilterField, PickyReviewSendButton,
//   PickyReviewTextButtonStyle, PickyReviewSidebarRowStyle, PickyReviewStatusSymbol; the models PickyReviewHunk,
//   PickyReviewDiffLine, PickyReviewFileDiff; the policies PickyReviewLinePairing, PickyReviewInlineDiff,
//   PickyReviewChangeMarks; the tree-sitter highlighter (PickyReviewSyntaxEngine, PickyReviewSyntaxLayout); the metrics, fonts,
//   and colors the AppKit tables draw with (PickyReviewMetrics, PickyReviewDiffGutter, PickyReviewFileGutter, PickyReviewFonts,
//   PickyReviewPalette); DS tokens and PickyHUDTypography.
// Redrawn with those tokens because production draws them in AppKit cells or needs a live PickyReviewStore: the toolbar
//   composition, the timeline rows, the tree rows, the diff and file rows, the file header, the comment card, the inline
//   editor, and the send sheet. Hidden-line expand buttons in hunk rows are drawn as the plain `•••` mark.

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
    static let paneWidth: CGFloat = 880 // design-token-exception: window 1180 minus the default 300pt sidebar
    static let narrowPaneWidth: CGFloat = 460 // design-token-exception: 760pt minimum window minus the 300pt sidebar
    static let repository = "shop"
    static let branch = "fix/login-tests"

    // Round 1: what the Pickle changed before the review (HEAD → the working tree when the review was sent).
    static let loginRound1 = Hunk("@@ -16,8 +16,8 @@", title: "test(\"signs in with email and password\", async ({ page }) => {", hidden: 15, [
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
    static let fixtureRound1 = Hunk("@@ -1,5 +1,5 @@", title: "", [
        c(1, 1, "import { createSession } from \"../../src/auth/session\";"),
        c(2, 2, ""),
        d(3, "export const SESSION_COOKIE = \"sid\";"),
        a(3, "export const SESSION_COOKIE = \"shop_sid\";"),
        c(4, 4, ""),
        c(5, 5, "export async function signedInCookie(userId: string) {"),
    ])

    // Round 2: what changed after the review was sent (the remembered working tree → now).
    static let changelog = Hunk("@@ -1,4 +1,8 @@", title: "", language: nil, [
        c(1, 1, "# Changelog"),
        c(2, 2, ""),
        a(3, "## Unreleased"),
        a(4, ""),
        a(5, "- The session cookie is now `shop_sid` (was `sid`). Signed-in users sign in once more after updating."),
        a(6, ""),
        c(3, 7, "## 2.14.0 — 2026-11-28"),
        c(4, 8, ""),
    ])
    static let sessionSinceReview = Hunk("@@ -32,4 +32,4 @@", title: "export function writeSessionCookie(res: Response, session: Session): void {", hidden: 31, [
        c(32, 32, "    sameSite: \"lax\","),
        c(33, 33, "    path: \"/\","),
        d(34, "    maxAge: ONE_WEEK_SECONDS,"),
        a(34, "    maxAge: ONE_WEEK_SECONDS * 1000,"),
        c(35, 35, "  });"),
    ])
    static let loginSinceReviewImport = Hunk("@@ -1,3 +1,4 @@", title: "", [
        c(1, 1, "import { test, expect } from \"@playwright/test\";"),
        a(2, "import { SESSION_COOKIE } from \"../fixtures/session\";"),
        c(2, 3, ""),
        c(3, 4, "test(\"signs in with email and password\", async ({ page }) => {"),
    ])
    static let loginSinceReviewCookie = Hunk("@@ -19,3 +20,3 @@", title: "test(\"signs in with email and password\", async ({ page }) => {", hidden: 15, [
        c(19, 20, ""),
        d(20, "  const cookie = (await page.context().cookies()).find((c) => c.name === \"shop_sid\");"),
        a(21, "  const cookie = (await page.context().cookies()).find((c) => c.name === SESSION_COOKIE);"),
        c(21, 22, "  expect(cookie?.httpOnly).toBe(true);"),
    ])
    // The whole uncommitted change (HEAD → now), first hunk of src/auth/session.ts.
    static let sessionFromHead = Hunk("@@ -2,5 +2,6 @@", title: "", [
        c(2, 2, "import type { Request, Response } from \"express\";"),
        c(3, 3, "import { store } from \"./store\";"),
        c(4, 4, ""),
        d(5, "export const SESSION_COOKIE = \"sid\";"),
        a(5, "export const SESSION_COOKIE = \"shop_sid\";"),
        a(6, "const ONE_WEEK_SECONDS = 7 * 24 * 60 * 60;"),
        c(6, 7, ""),
    ])

    // The Files viewer's file: src/auth/session.ts as it is now, and its diff against HEAD.
    static let sessionFile: [String] = [
        "import { randomBytes } from \"node:crypto\";",
        "import type { Request, Response } from \"express\";",
        "import { store } from \"./store\";",
        "",
        "export const SESSION_COOKIE = \"shop_sid\";",
        "const ONE_WEEK_SECONDS = 7 * 24 * 60 * 60;",
        "",
        "export interface Session {",
        "  id: string;",
        "  userId: string;",
        "  expiresAt: Date;",
        "}",
        "",
        "export function newSessionId(): string {",
        "  return randomBytes(24).toString(\"base64url\");",
        "}",
        "",
        "export async function createSession(userId: string): Promise<Session> {",
        "  const session: Session = {",
        "    id: newSessionId(),",
        "    userId,",
        "    expiresAt: new Date(Date.now() + ONE_WEEK_SECONDS * 1000),",
        "  };",
        "  await store.put(session.id, session);",
        "  return session;",
        "}",
        "",
        "export function writeSessionCookie(res: Response, session: Session): void {",
        "  res.cookie(SESSION_COOKIE, session.id, {",
        "    httpOnly: true,",
        "    secure: process.env.NODE_ENV === \"production\",",
        "    sameSite: \"lax\",",
        "    path: \"/\",",
        "    maxAge: ONE_WEEK_SECONDS * 1000,",
        "  });",
        "}",
        "",
        "export async function readSession(req: Request): Promise<Session | null> {",
        "  const id = req.cookies?.[SESSION_COOKIE];",
        "  if (typeof id !== \"string\" || id.length === 0) {",
        "    return null;",
        "  }",
        "  const session = await store.get(id);",
        "  if (!session || session.expiresAt.getTime() <= Date.now()) {",
        "    return null;",
        "  }",
        "  return session;",
        "}",
        "",
        "export async function endSession(req: Request, res: Response): Promise<void> {",
        "  const id = req.cookies?.[SESSION_COOKIE];",
        "  if (id) await store.delete(id);",
        "  res.clearCookie(SESSION_COOKIE, { path: \"/\" });",
        "}",
    ]
    static let sessionFileDiff = PickyReviewFileDiff(path: "src/auth/session.ts", status: .modified, hunks: [
        PickyReviewHunk(header: "@@ -2,5 +2,6 @@", lines: [
            c(2, 2, sessionFile[1]), c(3, 3, sessionFile[2]), c(4, 4, ""),
            d(5, "export const SESSION_COOKIE = \"sid\";"), a(5, sessionFile[4]), a(6, sessionFile[5]),
            c(6, 7, ""),
        ]),
        PickyReviewHunk(header: "@@ -20,3 +21,3 @@", lines: [
            c(20, 21, sessionFile[20]), d(21, "    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),"), a(22, sessionFile[21]), c(22, 23, sessionFile[22]),
        ]),
        PickyReviewHunk(header: "@@ -32,3 +33,3 @@", lines: [
            c(32, 33, sessionFile[32]), d(33, "    maxAge: 7 * 24 * 60 * 60,"), a(34, sessionFile[33]), c(34, 35, sessionFile[34]),
        ]),
        PickyReviewHunk(header: "@@ -42,3 +43,3 @@", lines: [
            c(42, 43, sessionFile[42]), d(43, "  if (!session || session.expiresAt.getTime() < Date.now()) {"), a(44, sessionFile[43]), c(44, 45, sessionFile[44]),
        ]),
        PickyReviewHunk(header: "@@ -51,4 +52,2 @@", lines: [
            c(51, 52, sessionFile[51]),
            d(52, "  // Older builds wrote \"sid\"; clear it until every client has the new name."),
            d(53, "  res.clearCookie(\"sid\", { path: \"/\" });"),
            c(54, 53, sessionFile[52]),
        ]),
    ])
    static let sessionMarks = PickyReviewChangeMarks.compute(sessionFileDiff)
    static let sessionSpans = Syntax.fileSpans(sessionFile)
}

// MARK: - Window chrome (toolbar, send bar)

struct ReviewToolbar: View {
    let detail: String
    let mode: PickyReviewMode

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

struct ReviewSendBar: View {
    let summary: String
    let canSend: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: DS.Spacing.space2) {
                Label(summary, systemImage: "text.bubble")
                    .font(PickyHUDTypography.supportingMedium)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize()
                PickyReviewFilterField(text: .constant(""), placeholderKey: "hud.review.overall.placeholder", systemImage: nil)
                PickyReviewSendButton(isEnabled: canSend, action: {})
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

struct ReviewWindow<Sidebar: View, Pane: View>: View {
    let detail: String
    var mode = PickyReviewMode.changes
    let summary: String
    let canSend: Bool
    @ViewBuilder let sidebar: Sidebar
    @ViewBuilder let pane: Pane

    var body: some View {
        VStack(spacing: 0) {
            ReviewToolbar(detail: detail, mode: mode)
            Divider()
            HStack(spacing: 0) {
                sidebar
                    .frame(width: PickyReviewSidebarWidthPolicy.defaultWidth)
                    .frame(minHeight: 0, maxHeight: .infinity, alignment: .top)
                    .clipped()
                    .background(DS.Colors.surface2.opacity(0.6))
                Divider()
                VStack(spacing: 0) {
                    pane
                        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .top)
                        .clipped()
                    Divider()
                    ReviewSendBar(summary: summary, canSend: canSend)
                }
            }
        }
        .frame(width: Fx.windowSize.width, height: Fx.windowSize.height)
        .background(DS.Colors.surface1)
    }
}

// MARK: - Sidebar

struct TimelineRowSpec: Identifiable {
    enum Kind { case workingTree, sinceReview, commit }
    let id: String
    let kind: Kind
    let title: String
    let meta: Text
    var selected = false
    /// The row is part of the selection above it (a quieter fill, square top corners).
    var continuesSelection = false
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
    /// Proposal 1: the file changed after the review was sent.
    var changedSinceReview = false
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

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                PickyReviewBranchButton(name: Fx.branch, isOpen: false, action: {})
                VStack(spacing: 0) {
                    ForEach(Array(timeline.enumerated()), id: \.element.id) { index, row in
                        TimelineRow(spec: row, isFirst: index == 0, nextSelected: index + 1 < timeline.count && timeline[index + 1].continuesSelection)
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
        }
    }
}

struct TimelineRow: View {
    let spec: TimelineRowSpec
    let isFirst: Bool
    let nextSelected: Bool

    private static let railX: CGFloat = 15 // design-token-exception: production rail center (PickyReviewTimelineList.railX)

    var body: some View {
        let selected = spec.selected || spec.continuesSelection
        let radius = DS.CornerRadius.compact
        HStack(alignment: .center, spacing: DS.Spacing.space2) {
            Color.clear.frame(width: 14, height: 1)
            if spec.kind == .sinceReview {
                Image(systemName: "arrow.turn.down.right")
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(spec.selected ? DS.Colors.accentText : DS.Colors.textTertiary)
            }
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
            UnevenRoundedRectangle(
                topLeadingRadius: spec.continuesSelection ? 0 : radius,
                bottomLeadingRadius: nextSelected ? 0 : radius,
                bottomTrailingRadius: nextSelected ? 0 : radius,
                topTrailingRadius: spec.continuesSelection ? 0 : radius,
                style: .continuous
            )
            .fill(spec.selected ? DS.Colors.accentSubtle : spec.continuesSelection ? DS.Colors.accentSubtle.opacity(0.55) : .clear)
        )
    }

    private func rail(selected: Bool) -> some View {
        Canvas { context, size in
            let x = Self.railX - DS.Spacing.space2
            let width: CGFloat = 1.5
            let nodeY: CGFloat = 15
            let lineColor = DS.Colors.borderStrong
            if !isFirst {
                context.fill(Path(CGRect(x: x - width / 2, y: 0, width: width, height: nodeY)), with: .color(selected && spec.continuesSelection ? DS.Colors.accent : lineColor))
            }
            context.fill(Path(CGRect(x: x - width / 2, y: nodeY, width: width, height: size.height - nodeY)), with: .color(selected && nextSelected ? DS.Colors.accent : lineColor))
            switch spec.kind {
            case .sinceReview:
                // A small point on the rail: when the review was sent.
                let radius: CGFloat = 3
                let point = Path(ellipseIn: CGRect(x: x - radius, y: nodeY - radius, width: radius * 2, height: radius * 2))
                context.fill(Path(ellipseIn: CGRect(x: x - radius - 2, y: nodeY - radius - 2, width: radius * 2 + 4, height: radius * 2 + 4)), with: .color(DS.Colors.surface2))
                context.fill(point, with: .color(spec.selected ? DS.Colors.accent : DS.Colors.textTertiary))
            case .workingTree, .commit:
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
                if spec.changedSinceReview {
                    Circle().fill(DS.Colors.accent).frame(width: 6, height: 6)
                }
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
    var viewed = false

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: "chevron.down")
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

struct Chip: View {
    let symbol: String
    let title: String
    var color: Color = DS.Colors.textSecondary

    var body: some View {
        HStack(spacing: 3) { // design-token-exception: icon-label gap of a compact chip, as the timeline's 여기부터 chip
            Image(systemName: symbol).font(PickyHUDTypography.metaBold)
            Text(verbatim: title).font(PickyHUDTypography.metaSemibold)
        }
        .foregroundColor(color)
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: DS.Spacing.space5)
        .background(Capsule().fill(DS.Colors.surface3))
        .fixedSize()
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

// MARK: - Proposal 1: what changed after the review was sent

@MainActor enum P1 {
    static let sentAt = "오후 3:12"

    struct SentComment: Identifiable {
        let id: String
        let path: String
        let line: Int
        let text: String
        let linesChanged: Bool
    }

    static let comments: [SentComment] = [
        .init(id: "fixture", path: "tests/fixtures/session.ts", line: 3, text: "쿠키 이름이 바뀐 건 릴리즈 노트에도 적어 주세요.", linesChanged: false),
        .init(id: "login", path: "tests/e2e/login.spec.ts", line: 20, text: "여기도 문자열 대신 SESSION_COOKIE 상수를 써 주세요.", linesChanged: true),
        .init(id: "session", path: "src/auth/session.ts", line: 34, text: "Express의 maxAge는 밀리초예요. 단위를 확인해 주세요.", linesChanged: true),
    ]

    static func timeline(sinceReviewSelected: Bool) -> [TimelineRowSpec] {
        [
            .init(id: "wt", kind: .workingTree, title: L10n.t("hud.review.timeline.workingTree"),
                  meta: Meta.files(4) + Meta.separator + Meta.stats(12, 8), selected: !sinceReviewSelected),
            .init(id: "since", kind: .sinceReview, title: "검토 보낸 뒤",
                  meta: Meta.plain(sentAt) + Meta.separator + Meta.files(3) + Meta.separator + Meta.stats(7, 2),
                  selected: sinceReviewSelected, continuesSelection: !sinceReviewSelected),
            .init(id: "c1", kind: .commit, title: "test: cover the signed-in redirect",
                  meta: Text(verbatim: "9d2e7f1").font(PickyHUDTypography.metaMonospacedMedium).foregroundColor(DS.Colors.textTertiary)
                    + Meta.separator + Meta.plain("1시간 전") + Meta.separator + Meta.stats(12, 0)),
        ]
    }

    static let fullTree: [TreeRowSpec] = [
        .init(id: "changelog", depth: 0, name: "CHANGELOG.md", status: .modified, changedSinceReview: true),
        .init(id: "src", depth: 0, name: "src/auth", isFolder: true),
        .init(id: "session", depth: 1, name: "session.ts", status: .modified, comments: 1, changedSinceReview: true),
        .init(id: "tests", depth: 0, name: "tests", isFolder: true),
        .init(id: "e2e", depth: 1, name: "e2e", isFolder: true),
        .init(id: "login", depth: 2, name: "login.spec.ts", status: .modified, comments: 1, changedSinceReview: true),
        .init(id: "fixtures", depth: 1, name: "fixtures", isFolder: true),
        .init(id: "fixture", depth: 2, name: "session.ts", status: .modified, comments: 1, viewed: true),
    ]

    static let sinceTree: [TreeRowSpec] = [
        .init(id: "changelog", depth: 0, name: "CHANGELOG.md", status: .modified, selected: true),
        .init(id: "src", depth: 0, name: "src/auth", isFolder: true),
        .init(id: "session", depth: 1, name: "session.ts", status: .modified, comments: 1),
        .init(id: "tests", depth: 0, name: "tests/e2e", isFolder: true),
        .init(id: "login", depth: 1, name: "login.spec.ts", status: .modified, comments: 1),
    ]

    /// The first thing the Changes viewer shows after a review was sent and the folder changed since.
    struct Banner: View {
        var body: some View {
            HStack(alignment: .center, spacing: DS.Spacing.space3) {
                Image(systemName: "text.bubble")
                    .font(PickyHUDTypography.bodySemibold)
                    .foregroundColor(DS.Colors.accentText)
                VStack(alignment: .leading, spacing: 2) { // design-token-exception: title/detail gap as the toolbar
                    Text(verbatim: "\(sentAt)에 검토를 보낸 뒤 파일 3개가 바뀌었어요")
                        .font(PickyHUDTypography.supportingSemibold)
                        .foregroundColor(DS.Colors.textPrimary)
                    Text(verbatim: "코멘트를 단 줄 3곳 중 2곳이 바뀌었고, 1곳은 그대로예요")
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textSecondary)
                }
                Spacer(minLength: DS.Spacing.space3)
                QuietAction(title: "보낸 뒤 바뀐 것만 보기", color: DS.Colors.accentText)
            }
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space2)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .background(DS.Colors.surface2)
            .overlay(alignment: .bottom) { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }
        }
    }

    /// The top of the "검토 보낸 뒤" view: every sent comment, the ones whose lines did not change first.
    struct SentSummary: View {
        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: DS.Spacing.space2) {
                    Text(verbatim: "\(sentAt)에 보낸 코멘트 3개")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    Spacer(minLength: 0)
                    Text(verbatim: "줄이 바뀌었는지만 알려 줘요. 반영됐는지는 직접 확인해 주세요.")
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                        .lineLimit(1)
                }
                .padding(.bottom, DS.Spacing.space2)
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(comments.enumerated()), id: \.element.id) { index, comment in
                        if index > 0 { Divider() }
                        row(comment)
                    }
                }
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle))
            }
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space3)
        }

        private func row(_ comment: SentComment) -> some View {
            HStack(alignment: .center, spacing: DS.Spacing.space3) {
                StatusChip(changed: comment.linesChanged)
                    .frame(width: 76, alignment: .leading) // design-token-exception: one column for both chips so the paths line up
                VStack(alignment: .leading, spacing: 2) { // design-token-exception: path/body gap as the send sheet rows
                    (Text(verbatim: comment.path).font(PickyHUDTypography.labelMonospacedSemibold).foregroundColor(DS.Colors.textPrimary)
                        + Text(verbatim: "  " + L10n.t("hud.review.comment.line", Int64(comment.line))).font(PickyHUDTypography.meta).foregroundColor(DS.Colors.textTertiary))
                        .lineLimit(1)
                        .truncationMode(.head)
                    Text(verbatim: comment.text)
                        .font(PickyHUDTypography.supporting)
                        .foregroundColor(DS.Colors.textBody)
                        .lineLimit(1)
                }
                Spacer(minLength: DS.Spacing.space2)
                if comment.linesChanged {
                    QuietAction(title: "보기")
                } else {
                    QuietAction(title: "다시 요청", color: DS.Colors.accentText)
                    QuietAction(title: "보기")
                }
            }
            .padding(.horizontal, DS.Spacing.space3)
            .padding(.vertical, DS.Spacing.space2)
        }
    }

    struct StatusChip: View {
        let changed: Bool

        var body: some View {
            if changed {
                Chip(symbol: "arrow.triangle.2.circlepath", title: "줄 바뀜")
            } else {
                Chip(symbol: "exclamationmark.circle", title: "그대로", color: DS.Colors.warningText)
            }
        }
    }

    /// A sent comment in the "검토 보낸 뒤" stream, on the lines it was written on.
    struct SentCard: View {
        let comment: SentComment

        var body: some View {
            CardSlot {
                CardShell {
                    HStack(spacing: DS.Spacing.space2) {
                        (Text(L10n.t("hud.review.comment.mine")).font(F(PickyReviewFonts.labelSemibold)).foregroundColor(DS.Colors.textPrimary)
                            + Text(verbatim: "  " + L10n.t("hud.review.comment.line", Int64(comment.line)) + " · \(sentAt)에 보냄")
                            .font(F(PickyReviewFonts.meta)).foregroundColor(DS.Colors.textTertiary))
                            .lineLimit(1)
                        Spacer(minLength: DS.Spacing.space2)
                        StatusChip(changed: comment.linesChanged)
                    }
                    Text(verbatim: comment.text)
                        .font(F(PickyReviewFonts.commentBody))
                        .foregroundColor(DS.Colors.textSecondary)
                }
            }
        }
    }

    /// Today's sent card (PickyReviewCommentCell, isSent): green hairline and "✓ 보냄", on whatever line now has its number.
    struct TodaySentCard: View {
        let comment: SentComment

        var body: some View {
            CardSlot {
                CardShell(border: DS.Colors.successText) {
                    HStack(spacing: DS.Spacing.space2) {
                        (Text(L10n.t("hud.review.comment.mine")).font(F(PickyReviewFonts.labelSemibold)).foregroundColor(DS.Colors.textPrimary)
                            + Text(verbatim: "  " + L10n.t("hud.review.comment.line", Int64(comment.line))).font(F(PickyReviewFonts.meta)).foregroundColor(DS.Colors.textTertiary))
                        Spacer(minLength: DS.Spacing.space2)
                        Text(L10n.t("hud.review.comment.sent"))
                            .font(F(PickyReviewFonts.label))
                            .foregroundColor(DS.Colors.successText)
                    }
                    Text(verbatim: comment.text)
                        .font(F(PickyReviewFonts.commentBody))
                        .foregroundColor(DS.Colors.textSecondary)
                }
            }
        }
    }

    static var fullWindow: some View {
        ReviewWindow(
            detail: L10n.t("hud.review.scope.uncommitted.detail"),
            summary: L10n.t("hud.review.send.summary.none"),
            canSend: false,
            sidebar: { ReviewSidebar(timeline: timeline(sinceReviewSelected: false), fileCount: 4, viewedCount: 1, tree: fullTree) },
            pane: {
                VStack(alignment: .leading, spacing: 0) {
                    Banner()
                    FileHeaderRow(path: "CHANGELOG.md", status: .modified, additions: 4, deletions: 0)
                    HunkView(hunk: Fx.changelog)
                    FileGap()
                    FileHeaderRow(path: "src/auth/session.ts", status: .modified, additions: 5, deletions: 6, comments: 1)
                    HunkView(hunk: Fx.sessionFromHead)
                    FileGap()
                }
            }
        )
    }

    static var sinceWindow: some View {
        ReviewWindow(
            detail: "\(sentAt)에 검토를 보낸 뒤 바뀐 내용",
            summary: L10n.t("hud.review.send.summary.none"),
            canSend: false,
            sidebar: { ReviewSidebar(timeline: timeline(sinceReviewSelected: true), fileCount: 3, viewedCount: 0, tree: sinceTree) },
            pane: {
                VStack(alignment: .leading, spacing: 0) {
                    SentSummary()
                    FileHeaderRow(path: "CHANGELOG.md", status: .modified, additions: 4, deletions: 0)
                    HunkView(hunk: Fx.changelog)
                    FileGap()
                    FileHeaderRow(path: "src/auth/session.ts", status: .modified, additions: 1, deletions: 1, comments: 1)
                    HunkView(hunk: Fx.sessionSinceReview, inserts: [2: AnyView(SentCard(comment: comments[2]))])
                    FileGap()
                    FileHeaderRow(path: "tests/e2e/login.spec.ts", status: .modified, additions: 2, deletions: 1, comments: 1)
                    HunkView(hunk: Fx.loginSinceReviewCookie, inserts: [1: AnyView(SentCard(comment: comments[1]))])
                }
            }
        )
    }

    /// Cards alone, at the pane width: today's sent card and the two proposed states.
    static var cards: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            caption("지금: 보낸 코멘트는 초록 테두리와 '✓ 보냄'만 남아요. 그 뒤 줄이 바뀌었는지는 알 수 없어요.")
            TodaySentCard(comment: comments[1])
            caption("제안: 보낸 시점의 줄에 붙어 있고, 그 줄이 그 뒤 바뀌었는지 보여 줘요.")
            SentCard(comment: comments[1])
            SentCard(comment: comments[0])
        }
        .padding(.vertical, DS.Spacing.space3)
        .frame(width: Fx.paneWidth, alignment: .leading)
    }

    static func caption(_ text: String) -> some View {
        Text(verbatim: text)
            .font(PickyHUDTypography.meta)
            .foregroundColor(DS.Colors.textTertiary)
            .padding(.leading, G.textX - DS.Spacing.space2)
    }
}

// MARK: - Proposal 2: what a comment asks for

@MainActor enum P2 {
    enum Kind: String, CaseIterable {
        case change, question, suggestion

        var title: String {
            switch self {
            case .change: "수정 요청"
            case .question: "질문"
            case .suggestion: "코드 제안"
            }
        }

        var symbol: String {
            switch self {
            case .change: "pencil"
            case .question: "questionmark.bubble"
            case .suggestion: "chevron.left.forwardslash.chevron.right"
            }
        }

        /// What the Pickle does with it, said where the reviewer picks it.
        var consequence: String {
            switch self {
            case .change: "피클이 이 코멘트대로 고쳐요"
            case .question: "피클이 답만 하고 코드는 그대로 둬요"
            case .suggestion: "피클이 이 코드로 바꿔요"
            }
        }
    }

    static let suggested = "  const cookie = (await page.context().cookies()).find((c) => c.name === SESSION_COOKIE);"
    static let original = Fx.loginRound1.model.lines[5].text

    /// The inline editor under line 20. `kind` nil draws today's editor.
    struct Editor: View {
        let kind: Kind?
        var text = ""

        var body: some View {
            CardSlot {
                VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                    HStack(spacing: DS.Spacing.space2) {
                        Text(L10n.t("hud.review.draft.newTitle", L10n.t("hud.review.comment.line", Int64(20))))
                            .font(F(PickyReviewFonts.meta))
                            .foregroundColor(DS.Colors.textSecondary)
                        Spacer(minLength: DS.Spacing.space2)
                        if let kind {
                            PickyReviewSegmentedControl(
                                segments: Kind.allCases.map { PickyReviewSegmentedControl.Segment(id: $0.rawValue, title: $0.title) },
                                selectedID: kind.rawValue,
                                accessibilityLabel: "코멘트 종류",
                                onSelect: { _ in }
                            )
                        }
                    }
                    if kind == .suggestion {
                        suggestionBody
                    } else {
                        field(text, placeholder: nil, minHeight: PickyComposerToolbarMetrics.controlSize * 2)
                    }
                    HStack(spacing: DS.Spacing.space2) {
                        Text(verbatim: hint)
                            .font(F(PickyReviewFonts.meta))
                            .foregroundColor(DS.Colors.textTertiary)
                            .lineLimit(1)
                        Spacer(minLength: DS.Spacing.space2)
                        EditorButton(title: L10n.t("hud.review.draft.cancel"), primary: false)
                        EditorButton(title: L10n.t("hud.review.draft.add"), primary: true)
                    }
                }
                .padding(DS.Spacing.space3)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface1))
                .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.accent))
                .padding(.top, DS.Spacing.space1)
            }
        }

        private var hint: String {
            let keys = L10n.t("hud.review.draft.hint.add")
            guard let kind else { return keys }
            return "\(kind.consequence) · \(keys)"
        }

        private var suggestionBody: some View {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                Text(verbatim: "바꿀 코드 (고른 줄을 고쳐 쓰세요)")
                    .font(F(PickyReviewFonts.meta))
                    .foregroundColor(DS.Colors.textTertiary)
                Text(Code.attributed(suggested, spans: Syntax.lineSpans(suggested)))
                    .font(F(PickyReviewFonts.code))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(DS.Spacing.space2)
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                    .clipped()
                SuggestionPreview()
                field("", placeholder: "이유 (선택)", minHeight: PickyComposerToolbarMetrics.controlSize)
            }
        }

        private func field(_ text: String, placeholder: String?, minHeight: CGFloat) -> some View {
            Text(verbatim: text.isEmpty ? (placeholder ?? " ") : text)
                .font(F(PickyReviewFonts.commentBody))
                .foregroundColor(text.isEmpty ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                .padding(DS.Spacing.space1)
                .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .topLeading)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
        }
    }

    /// The suggested lines against the commented ones, colored like the diff.
    struct SuggestionPreview: View {
        var body: some View {
            let changes = PickyReviewInlineDiff.changes(old: original, new: suggested)
            VStack(alignment: .leading, spacing: 0) {
                previewLine(.deletion, original, changes?.old ?? [])
                previewLine(.addition, suggested, changes?.new ?? [])
            }
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle))
        }

        private func previewLine(_ kind: PickyReviewLineKind, _ text: String, _ emphasis: [NSRange]) -> some View {
            // Wrapped, so the changed words at the end of a long line stay in the card.
            HStack(alignment: .top, spacing: 0) {
                Text(verbatim: kind == .addition ? "+" : "\u{2212}")
                    .font(F(PickyReviewFonts.code))
                    .foregroundColor(kind == .addition ? DS.Colors.successText : DS.Colors.destructiveText)
                    .frame(width: M.markerWidth, height: M.lineHeight)
                Text(Code.attributed(text, spans: Syntax.lineSpans(text), emphasis: emphasis, emphasisColor: kind == .addition ? Pal.additionEmphasis : Pal.deletionEmphasis))
                    .font(F(PickyReviewFonts.code))
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minWidth: 0, maxWidth: .infinity, minHeight: M.lineHeight, alignment: .leading)
            }
            .padding(.trailing, DS.Spacing.space2)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .background(kind == .addition ? DS.Colors.diffAdditionBackground : DS.Colors.diffDeletionBackground)
            .clipped()
        }
    }

    struct EditorButton: View {
        let title: String
        let primary: Bool

        var body: some View {
            Text(verbatim: title)
                .font(F(primary ? PickyReviewFonts.labelSemibold : PickyReviewFonts.label))
                .foregroundColor(primary ? DS.Colors.textOnAccent : DS.Colors.textSecondary)
                .padding(.horizontal, DS.Spacing.space3)
                .frame(height: PickyComposerToolbarMetrics.controlSize)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).fill(primary ? DS.Colors.accent : .clear))
                .fixedSize()
        }
    }

    /// A saved comment that says what it asks for.
    struct KindCard: View {
        let kind: Kind
        let line: Int
        let text: String

        var body: some View {
            CardSlot {
                CardShell {
                    HStack(spacing: DS.Spacing.space2) {
                        Chip(symbol: kind.symbol, title: kind.title)
                        Text(verbatim: L10n.t("hud.review.comment.line", Int64(line)))
                            .font(F(PickyReviewFonts.meta))
                            .foregroundColor(DS.Colors.textTertiary)
                        Spacer(minLength: DS.Spacing.space2)
                        Text(L10n.t("hud.review.comment.edit")).font(F(PickyReviewFonts.label)).foregroundColor(DS.Colors.textSecondary)
                        Text(L10n.t("hud.review.comment.delete")).font(F(PickyReviewFonts.label)).foregroundColor(DS.Colors.textSecondary)
                    }
                    if kind == .suggestion { SuggestionPreview() }
                    if !text.isEmpty {
                        Text(verbatim: text)
                            .font(F(PickyReviewFonts.commentBody))
                            .foregroundColor(DS.Colors.textBody)
                    }
                }
            }
        }
    }

    static func editorPane(kind: Kind?, text: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            FileHeaderRow(path: "tests/e2e/login.spec.ts", status: .modified, additions: 1, deletions: 1)
            HunkView(hunk: Fx.loginRound1, inserts: [5: AnyView(Editor(kind: kind, text: text))], draftLines: [5], lines: 2..<9)
            FileGap()
        }
        .frame(width: Fx.paneWidth)
        .background(DS.Colors.surface1)
    }

    static var cardsPane: some View {
        VStack(alignment: .leading, spacing: 0) {
            FileHeaderRow(path: "tests/e2e/login.spec.ts", status: .modified, additions: 1, deletions: 1, comments: 2)
            HunkView(hunk: Fx.loginRound1, inserts: [
                5: AnyView(KindCard(kind: .suggestion, line: 20, text: "상수를 쓰면 쿠키 이름이 다시 바뀌어도 테스트를 안 고쳐도 돼요.")),
                6: AnyView(KindCard(kind: .question, line: 21, text: "httpOnly만 보면 충분한가요? secure도 확인해야 하지 않나요?")),
            ], lines: 3..<9)
            FileGap()
            FileHeaderRow(path: "tests/fixtures/session.ts", status: .modified, additions: 1, deletions: 1, comments: 1)
            HunkView(hunk: Fx.fixtureRound1, inserts: [
                3: AnyView(KindCard(kind: .change, line: 3, text: "쿠키 이름이 바뀐 건 릴리즈 노트에도 적어 주세요.")),
            ])
            FileGap()
        }
        .frame(width: Fx.paneWidth)
        .background(DS.Colors.surface1)
    }

    /// PickyReviewSendSheet with the comments' kinds and the message that tells the Pickle what to do with each.
    struct SendSheet: View {
        var body: some View {
            VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                Text(L10n.t("hud.review.send.confirm.title"))
                    .font(PickyHUDTypography.title)
                    .foregroundColor(DS.Colors.textPrimary)
                Text(L10n.t("hud.review.send.confirm.idle"))
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textSecondary)
                HStack(spacing: DS.Spacing.space2) {
                    Text(L10n.t("hud.review.send.confirm.commentsHeading", Int64(3)))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(verbatim: "수정 요청 1 · 질문 1 · 코드 제안 1")
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                }
                VStack(alignment: .leading, spacing: 0) {
                    row(.suggestion, "tests/e2e/login.spec.ts", 20, "상수를 쓰면 쿠키 이름이 다시 바뀌어도 테스트를 안 고쳐도 돼요.")
                    Divider()
                    row(.question, "tests/e2e/login.spec.ts", 21, "httpOnly만 보면 충분한가요? secure도 확인해야 하지 않나요?")
                    Divider()
                    row(.change, "tests/fixtures/session.ts", 3, "쿠키 이름이 바뀐 건 릴리즈 노트에도 적어 주세요.")
                }
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                HStack(spacing: DS.Spacing.space1) {
                    Image(systemName: "chevron.down").font(PickyHUDTypography.metaSemibold)
                    Text(L10n.t("hud.review.send.confirm.showMessage")).font(PickyHUDTypography.supportingMedium)
                }
                .foregroundColor(DS.Colors.textSecondary)
                Text(verbatim: message)
                    .font(PickyHUDTypography.supportingMonospaced)
                    .foregroundColor(DS.Colors.textBody)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(DS.Spacing.space3)
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                HStack(spacing: DS.Spacing.space2) {
                    Spacer()
                    EditorButton(title: L10n.t("hud.review.draft.cancel"), primary: false)
                    EditorButton(title: L10n.t("hud.review.send.confirm.comments", Int64(3)), primary: true)
                }
            }
            .padding(DS.Spacing.space5)
            .frame(width: 560) // design-token-exception: production sheet width (PickyReviewSendSheet)
            .background(DS.Colors.surface1)
        }

        private func row(_ kind: Kind, _ path: String, _ line: Int, _ text: String) -> some View {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    HStack(spacing: DS.Spacing.space2) {
                        Chip(symbol: kind.symbol, title: kind.title)
                        (Text(verbatim: path).font(PickyHUDTypography.supportingMonospacedSemibold).foregroundColor(DS.Colors.textPrimary)
                            + Text(verbatim: "  " + L10n.t("hud.review.comment.line", Int64(line))).font(PickyHUDTypography.meta).foregroundColor(DS.Colors.textTertiary))
                            .lineLimit(1)
                    }
                    Text(verbatim: text)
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

        private var message: String {
            """
            변경사항 검토 코멘트 3개예요. 수정 요청과 코드 제안은 반영하고, 질문에는 코드를 바꾸지 말고 답만 해 주세요.
            검토 범위: 마지막 커밋(HEAD) 이후 바뀐 내용

            ## tests/e2e/login.spec.ts
            - [코드 제안] 20번째 줄: 상수를 쓰면 쿠키 이름이 다시 바뀌어도 테스트를 안 고쳐도 돼요.
              > const cookie = … c.name === "shop_sid");
              바꿀 코드:
              const cookie = … c.name === SESSION_COOKIE);
            - [질문] 21번째 줄: httpOnly만 보면 충분한가요? secure도 확인해야 하지 않나요?
              > expect(cookie?.httpOnly).toBe(true);

            ## tests/fixtures/session.ts
            - [수정 요청] 3번째 줄: 쿠키 이름이 바뀐 건 릴리즈 노트에도 적어 주세요.
              > export const SESSION_COOKIE = "shop_sid";
            """
        }
    }
}

// MARK: - Proposal 3: the Files viewer compares in place

@MainActor enum P3 {
    static let blockCount = Fx.sessionMarks.blockStarts.count

    struct FileLineRow: View {
        let number: Int
        var mark: PickyReviewChangeMarks.Mark?
        var removedBefore = 0
        /// Proposal: the block whose previous lines are open is shown like the diff's added lines.
        var isOpenBlock = false
        var emphasis: [NSRange] = []

        var body: some View {
            HStack(spacing: 0) {
                Color.clear.frame(width: FG.markerBarWidth)
                Text(verbatim: "\(number)")
                    .font(F(PickyReviewFonts.lineNumber))
                    .foregroundColor(mark == nil ? DS.Colors.textTertiary : DS.Colors.textSecondary)
                    .padding(.trailing, DS.Spacing.space1)
                    .frame(width: FG.numberWidth, alignment: .trailing)
                Color.clear.frame(width: FG.textX - FG.markerBarWidth - FG.numberWidth)
                Text(Code.attributed(Fx.sessionFile[number - 1], spans: Fx.sessionSpans[number - 1], emphasis: emphasis, emphasisColor: Pal.additionEmphasis))
                    .font(F(PickyReviewFonts.code))
                    .lineLimit(1)
                    .fixedSize()
                Spacer(minLength: 0)
            }
            .frame(height: M.lineHeight)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .background(isOpenBlock ? DS.Colors.diffAdditionBackground : Color.clear)
            .overlay(alignment: .leading) {
                if let mark {
                    Rectangle()
                        .fill(mark == .added ? DS.Colors.success : DS.Colors.warning)
                        .frame(width: isOpenBlock ? FG.markerBarWidth + 1 : FG.markerBarWidth)
                }
            }
            .overlay(alignment: .topLeading) {
                if removedBefore > 0 {
                    Path { path in
                        path.move(to: .zero)
                        path.addLine(to: CGPoint(x: DS.Spacing.space2, y: 0))
                        path.addLine(to: CGPoint(x: 0, y: DS.Spacing.space2))
                        path.closeSubpath()
                    }
                    .fill(DS.Colors.destructive)
                    .frame(width: DS.Spacing.space2, height: DS.Spacing.space2)
                }
            }
            .clipped()
        }
    }

    /// The previous lines of one change block, opened from its marker.
    struct Peek: View {
        let title: String
        let detail: String
        let lines: [(number: Int, text: String, emphasis: [NSRange])]

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                // Narrow viewers drop the detail first, then turn the actions into icons; the title stays on one line.
                ViewThatFits(in: .horizontal) {
                    header(showsDetail: true, iconActions: false)
                    header(showsDetail: false, iconActions: false)
                    header(showsDetail: false, iconActions: true)
                }
                .frame(height: M.hunkHeight + DS.Spacing.space1)
                .background(DS.Colors.surface2)
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    HStack(spacing: 0) {
                        Color.clear.frame(width: FG.markerBarWidth)
                        Text(verbatim: "\(line.number)")
                            .font(F(PickyReviewFonts.lineNumber))
                            .foregroundColor(DS.Colors.textTertiary)
                            .padding(.trailing, DS.Spacing.space1)
                            .frame(width: FG.numberWidth, alignment: .trailing)
                        Text(verbatim: "\u{2212}")
                            .font(F(PickyReviewFonts.code))
                            .foregroundColor(DS.Colors.destructiveText)
                            .frame(width: FG.textX - FG.markerBarWidth - FG.numberWidth)
                        Text(Code.attributed(line.text, spans: Syntax.lineSpans(line.text), emphasis: line.emphasis, emphasisColor: Pal.deletionEmphasis))
                            .font(F(PickyReviewFonts.code))
                            .lineLimit(1)
                            .fixedSize()
                        Spacer(minLength: 0)
                    }
                    .frame(height: M.lineHeight)
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                    .background(DS.Colors.diffDeletionBackground)
                    .clipped()
                }
            }
            .overlay(alignment: .top) { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }
            .overlay(alignment: .bottom) { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }
        }

        private func header(showsDetail: Bool, iconActions: Bool) -> some View {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: "clock.arrow.circlepath")
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .frame(width: FG.textX - DS.Spacing.space2, alignment: .trailing)
                Text(verbatim: title)
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                    .lineLimit(1)
                    .fixedSize()
                if showsDetail {
                    Text(verbatim: detail)
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                        .fixedSize()
                }
                Spacer(minLength: DS.Spacing.space2)
                if iconActions {
                    iconButton("text.bubble", color: DS.Colors.accentText)
                    iconButton("plusminus", color: DS.Colors.textSecondary)
                } else {
                    QuietAction(title: "이 변경에 코멘트", color: DS.Colors.accentText)
                    QuietAction(title: L10n.t("hud.review.openInChanges"))
                }
                iconButton("xmark", color: DS.Colors.textSecondary)
            }
            .padding(.trailing, DS.Spacing.space2)
        }

        private func iconButton(_ symbol: String, color: Color) -> some View {
            Image(systemName: symbol)
                .font(PickyHUDTypography.metaSemibold)
                .foregroundColor(color)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
        }
    }

    /// Where the changes, comments, and the visible part are in the whole file.
    struct Ruler: View {
        let visible: ClosedRange<Int>
        let current: Int?
        let comments: [Int]

        static let width = DS.Spacing.space4

        var body: some View {
            Canvas { context, size in
                let total = CGFloat(Fx.sessionFile.count)
                func y(_ line: Int) -> CGFloat { (CGFloat(line - 1) / total) * size.height }
                let lineHeight = max(3, size.height / total)
                context.fill(Path(CGRect(x: 0, y: 0, width: size.width, height: size.height)), with: .color(DS.Colors.surface2))
                context.fill(Path(CGRect(x: 0, y: 0, width: 1, height: size.height)), with: .color(DS.Colors.borderSubtle))
                // The part on screen, like a scroller knob behind the marks.
                let window = CGRect(x: 1, y: y(visible.lowerBound), width: size.width - 1, height: y(visible.upperBound + 1) - y(visible.lowerBound))
                context.fill(Path(window), with: .color(DS.Colors.textTertiary.opacity(0.22)))
                for (line, mark) in Fx.sessionMarks.marks {
                    let rect = CGRect(x: 4, y: y(line), width: 6, height: lineHeight)
                    context.fill(Path(rect), with: .color(mark == .added ? DS.Colors.success : DS.Colors.warning))
                }
                for (line, _) in Fx.sessionMarks.removalsBefore {
                    var wedge = Path()
                    wedge.move(to: CGPoint(x: 4, y: y(line) - 4))
                    wedge.addLine(to: CGPoint(x: 11, y: y(line)))
                    wedge.addLine(to: CGPoint(x: 4, y: y(line) + 4))
                    wedge.closeSubpath()
                    context.fill(wedge, with: .color(DS.Colors.destructive))
                }
                if let current {
                    context.stroke(Path(CGRect(x: 1.5, y: y(current) - 2, width: size.width - 3, height: lineHeight + 4)), with: .color(DS.Colors.textSecondary), lineWidth: 1)
                }
                for line in comments {
                    context.fill(Path(ellipseIn: CGRect(x: size.width - 5, y: y(line) + 1, width: 4, height: 4)), with: .color(DS.Colors.textPrimary))
                }
            }
            .frame(width: Self.width)
        }
    }

    struct Header: View {
        let proposal: Bool
        var current = 3

        var body: some View {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: PickyReviewStatusSymbol.name(.modified))
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(Color(nsColor: Pal.statusText(.modified)))
                Text(verbatim: "src/auth/session.ts")
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.head)
                Text(L10n.t("hud.review.file.lineCount", Int64(Fx.sessionFile.count)))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .fixedSize()
                Spacer(minLength: DS.Spacing.space2)
                if proposal {
                    HStack(spacing: 0) {
                        icon("chevron.up")
                        Text(verbatim: "변경 \(current)/\(blockCount)")
                            .font(PickyHUDTypography.metaMedium)
                            .monospacedDigit()
                            .foregroundColor(DS.Colors.textSecondary)
                            .fixedSize()
                        icon("chevron.down")
                    }
                } else {
                    icon("chevron.up")
                    icon("chevron.down")
                }
                Button(L10n.t("hud.review.openInChanges")) {}
                    .buttonStyle(PickyReviewTextButtonStyle())
                    .fixedSize()
                Rectangle().fill(DS.Colors.borderSubtle).frame(width: 1, height: DS.Spacing.space4)
                icon("arrow.up.forward.app")
                icon("folder")
            }
            .padding(.horizontal, DS.Spacing.space3)
            .frame(height: M.fileHeaderHeight)
            .background(DS.Colors.surface2)
        }

        private func icon(_ symbol: String) -> some View {
            Image(systemName: symbol)
                .font(PickyHUDTypography.supportingSemibold)
                .foregroundColor(DS.Colors.textSecondary)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
        }
    }

    enum Open { case none, maxAge, removed }

    struct Pane: View {
        let proposal: Bool
        let open: Open
        let firstLine: Int
        /// The last line on screen once the opened lines and the comment take their room, for the ruler.
        var visibleThrough = 45
        var width = Fx.paneWidth
        var height: CGFloat = 600 // design-token-exception: fixture viewport height (a 760pt window minus toolbar and send bar)

        private var lastLine: Int {
            let rows = Int((height - M.fileHeaderHeight) / M.lineHeight)
            return min(Fx.sessionFile.count, firstLine + rows - 1)
        }

        var body: some View {
            VStack(spacing: 0) {
                Header(proposal: proposal, current: open == .removed ? 5 : 3)
                Divider()
                HStack(spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(firstLine...lastLine, id: \.self) { number in
                            row(number)
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .top)
                    .clipped()
                    if proposal {
                        Ruler(visible: firstLine...min(visibleThrough, lastLine), current: open == .removed ? 53 : 34, comments: [44])
                    }
                }
            }
            .frame(width: width, height: height)
            .background(DS.Colors.surface1)
        }

        @ViewBuilder private func row(_ number: Int) -> some View {
            let marks = Fx.sessionMarks
            let isMaxAge = proposal && open == .maxAge && number == 34
            FileLineRow(
                number: number,
                mark: marks.marks[number],
                removedBefore: marks.removalsBefore[number] ?? 0,
                isOpenBlock: isMaxAge,
                emphasis: isMaxAge ? maxAgeChanges.new : []
            )
            if isMaxAge {
                Peek(title: "마지막 커밋(HEAD)의 내용", detail: "1줄 바뀜",
                     lines: [(33, "    maxAge: 7 * 24 * 60 * 60,", maxAgeChanges.old)])
            }
            if proposal, open == .removed, number == 52 {
                Peek(title: "마지막 커밋(HEAD)에서 지워진 줄", detail: "2줄 삭제됨", lines: [
                    (52, "  // Older builds wrote \"sid\"; clear it until every client has the new name.", []),
                    (53, "  res.clearCookie(\"sid\", { path: \"/\" });", []),
                ])
            }
            if number == 44 {
                CardSlot(leading: FG.textX - DS.Spacing.space2) {
                    CardShell {
                        (Text(L10n.t("hud.review.comment.mine")).font(F(PickyReviewFonts.labelSemibold)).foregroundColor(DS.Colors.textPrimary)
                            + Text(verbatim: "  " + L10n.t("hud.review.comment.line", Int64(44))).font(F(PickyReviewFonts.meta)).foregroundColor(DS.Colors.textTertiary))
                        Text(verbatim: "만료 시각과 정확히 같을 때도 끝난 걸로 보는 게 맞나요?")
                            .font(F(PickyReviewFonts.commentBody))
                            .foregroundColor(DS.Colors.textBody)
                    }
                }
            }
        }

        private var maxAgeChanges: (old: [NSRange], new: [NSRange]) {
            let changes = PickyReviewInlineDiff.changes(old: "    maxAge: 7 * 24 * 60 * 60,", new: Fx.sessionFile[33])
            return (changes?.old ?? [], changes?.new ?? [])
        }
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
            let specs: [SceneSpec] = [
                .init(id: "p1-01-full-banner", title: "안 1 · 다시 열었을 때: 보낸 뒤 바뀐 것 알림",
                      note: "검토를 보낸 뒤 피클이 고친 상태로 창을 다시 엽니다. 타임라인의 '커밋 안 된 변경' 아래에 '검토 보낸 뒤' 줄이 생기고(보낼 때 작업 트리를 기억해 둔 지점), 보기 맨 위 안내가 몇 개 파일이 바뀌었는지와 코멘트 단 줄이 바뀌었는지를 한 줄로 알려 줍니다. 파일 목록의 파란 점은 보낸 뒤 바뀐 파일입니다(새로고침 버튼의 '새 변경사항' 점과 같은 문법).",
                      view: AnyView(P1.fullWindow)),
                .init(id: "p1-02-full-since", title: "안 1 · '검토 보낸 뒤'를 고른 상태",
                      note: "보낸 시점부터 지금까지 바뀐 것만 보입니다(파일 3개, +7 −2). 맨 위에는 보낸 코멘트 3개가 줄이 그대로인 것부터 나열되고, '다시 요청'은 원래 코멘트를 인용한 새 코멘트를 만듭니다. 스트림 안의 보낸 코멘트는 보낸 시점의 줄(이 보기의 왼쪽 면)에 붙어 있어서, 피클이 위에 줄을 넣어 줄 번호가 밀려도 엉뚱한 줄에 붙지 않습니다.",
                      view: AnyView(P1.sinceWindow)),
                .init(id: "p1-03-cards", title: "안 1 · 보낸 코멘트 카드: 지금과 제안",
                      note: "'줄 바뀜'은 반영됐다는 뜻이 아니라 그 줄이 바뀌었다는 사실만 말합니다. 그대로인 줄은 경고색 글자와 아이콘으로 구분하고, 채움은 중립 칩을 씁니다.",
                      view: AnyView(P1.cards.background(DS.Colors.surface1))),
                .init(id: "p2-00-editor-today", title: "안 2 · 지금: 코멘트 입력",
                      note: "모든 코멘트가 같은 종류라, 보내는 메시지는 '각 코멘트를 반영해 주세요'로 시작합니다. 질문만 하려 해도 피클이 코드를 고칠 수 있습니다.",
                      view: AnyView(P2.editorPane(kind: nil, text: "여기도 문자열 대신 SESSION_COOKIE 상수를 써 주세요."))),
                .init(id: "p2-01-editor-change", title: "안 2 · 입력 칸에 종류 고르기 (수정 요청, 기본값)",
                      note: "입력 칸 오른쪽 위에 툴바와 같은 세그먼트로 수정 요청 · 질문 · 코드 제안을 고릅니다. 아래 안내 줄 앞부분이 고른 종류에 따라 '피클이 무엇을 하는지'를 말합니다. 기본값은 지금 동작과 같은 수정 요청입니다.",
                      view: AnyView(P2.editorPane(kind: .change, text: "여기도 문자열 대신 SESSION_COOKIE 상수를 써 주세요."))),
                .init(id: "p2-02-editor-question", title: "안 2 · 질문",
                      note: "질문은 메시지에서 '코드는 바꾸지 말고 답만'으로 따로 묶입니다.",
                      view: AnyView(P2.editorPane(kind: .question, text: "httpOnly만 보면 충분한가요? secure도 확인해야 하지 않나요?"))),
                .init(id: "p2-03-editor-suggestion", title: "안 2 · 코드 제안",
                      note: "고른 줄이 그대로 채워진 코드 칸을 고쳐 씁니다. 아래 미리보기가 diff와 같은 색으로 바뀌는 부분을 보여 주고, 이유는 선택입니다. 여러 줄을 끌어 고르면 그 줄들이 모두 채워집니다.",
                      view: AnyView(P2.editorPane(kind: .suggestion, text: ""))),
                .init(id: "p2-04-cards", title: "안 2 · 저장된 코멘트",
                      note: "카드 머리에 종류 칩이 붙고, 코드 제안 카드는 미리보기를 그대로 보여 줍니다.",
                      view: AnyView(P2.cardsPane)),
                .init(id: "p2-05-send-sheet", title: "안 2 · 보내기 확인",
                      note: "종류별 개수와 각 코멘트의 칩을 보여 주고, 피클이 받을 메시지는 종류별로 할 일을 첫 줄에 적은 뒤 [코드 제안]·[질문]·[수정 요청] 꼬리표를 붙입니다.",
                      view: AnyView(P2.SendSheet())),
                .init(id: "p3-01-files-today", title: "안 3 · 지금: 파일 뷰어",
                      note: "바뀐 줄은 왼쪽 색 막대, 지워진 자리는 빨간 쐐기로만 보입니다. 무엇이 바뀌었는지 보려면 '변경사항에서 보기'로 넘어가야 하고, 파일 전체에서 변경이 어디 몰려 있는지는 보이지 않습니다.",
                      view: AnyView(P3.Pane(proposal: false, open: .none, firstLine: 24))),
                .init(id: "p3-02-files-peek", title: "안 3 · 색 막대를 눌러 이전 내용 펼치기",
                      note: "34번째 줄의 막대를 누르면 바로 아래에 마지막 커밋의 줄이 diff 색으로 펼쳐지고, 지금 줄은 추가 줄처럼 바뀐 글자가 강조됩니다. 펼친 곳에서 바로 코멘트를 달거나 변경사항 보기로 넘어갑니다. 머리의 '변경 3/5'는 위아래 버튼이 몇 번째 변경에 있는지 알려 주고, 오른쪽 막대는 파일 전체에서 변경(색)·지운 자리(쐐기)·코멘트(점)·보이는 범위(회색 상자)를 보여 줍니다.",
                      view: AnyView(P3.Pane(proposal: true, open: .maxAge, firstLine: 24))),
                .init(id: "p3-03-files-removed", title: "안 3 · 쐐기를 눌러 지워진 줄 보기",
                      note: "줄이 지워지기만 한 곳은 쐐기를 누르면 지워진 줄이 그 자리(52번째 줄과 53번째 줄 사이)에 펼쳐집니다. 머리의 위치는 '변경 5/5'로 바뀌고, 오른쪽 막대의 테두리 상자도 맨 아래 쐐기로 옮겨 갑니다.",
                      view: AnyView(P3.Pane(proposal: true, open: .removed, firstLine: 38, visibleThrough: 54)),
                      appearances: [false]),
                .init(id: "p3-04-files-narrow", title: "안 3 · 좁은 창 (760pt, 보기 460pt)",
                      note: "좁으면 머리의 경로가 앞에서부터 줄어듭니다. 펼친 영역은 '1줄 바뀜' 설명이 먼저 빠지고, 그래도 모자라면 두 버튼이 아이콘으로 바뀝니다(제목은 한 줄 유지).",
                      view: AnyView(P3.Pane(proposal: true, open: .maxAge, firstLine: 26, visibleThrough: 44, width: Fx.narrowPaneWidth, height: 520)), // design-token-exception: fixture viewport height of the 480pt-high minimum window
                      appearances: [true]),
            ]
            for spec in specs {
                for light in spec.appearances { try render(spec, light: light, output: output, manifest: &manifest) }
            }
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyReviewSegmentedControl, PickyReviewBranchButton, PickyReviewFilterField, PickyReviewSendButton, PickyReviewTextButtonStyle, PickyReviewSidebarRowStyle, review models and policies, tree-sitter highlighter; rows, headers, cards, editor, and sheet redrawn with PickyReviewMetrics/Fonts/Palette and DS tokens",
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
