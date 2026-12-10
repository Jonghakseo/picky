// review-window: the review window over a Pickle's uncommitted work with line comments, then the confirmation where the
// overall comment is written and everything is sent as one follow-up. The window is the production `PickyReviewWindowView` reading a fixed diff through the loader
// protocol the Host answers in the app; its native send sheet cannot render offscreen, so the production sheet content is
// drawn in a sheet frame at the top of the window.
import AppKit
import SwiftUI
@testable import Picky

/// The login fix of `StageFixtures`: two test files whose cookie name changed.
nonisolated struct AdvReviewLoader: PickyReviewLoading {
    static let root = "/Users/you/shop"

    static func line(_ kind: PickyReviewLineKind, _ old: Int, _ new: Int, _ text: String) -> PickyReviewDiffLine {
        PickyReviewDiffLine(kind: kind, oldNumber: old, newNumber: new, text: text)
    }

    static var files: [PickyReviewFileDiff] {
        [
            PickyReviewFileDiff(path: "tests/fixtures/session.ts", status: .modified, hunks: [
                PickyReviewHunk(header: "@@ -1,10 +1,10 @@", lines: [
                    line(.context, 1, 1, #"import { createSession } from "../../src/auth/session";"#),
                    line(.context, 2, 2, ""),
                    line(.deletion, 3, 0, #"export const SESSION_COOKIE = "sid";"#),
                    line(.addition, 0, 3, #"export const SESSION_COOKIE = "shop_sid";"#),
                    line(.context, 4, 4, ""),
                    line(.context, 5, 5, "export function signedInCookie(userId: string) {"),
                    line(.context, 6, 6, "  const session = createSession({ userId, ttlMinutes: 30 });"),
                    line(.deletion, 7, 0, "  return `sid=${session.token}; Path=/; HttpOnly`;"),
                    line(.addition, 0, 7, "  return `${SESSION_COOKIE}=${session.token}; Path=/; HttpOnly`;"),
                    line(.context, 8, 8, "}"),
                ]),
            ]),
            PickyReviewFileDiff(path: "tests/e2e/login.spec.ts", status: .modified, hunks: [
                PickyReviewHunk(header: #"@@ -16,9 +16,9 @@ test("signs in with email and password", async ({ page }) => {"#, lines: [
                    line(.context, 16, 16, #"  await page.getByLabel("Email").fill("you@example.com");"#),
                    line(.context, 17, 17, #"  await page.getByLabel("Password").fill("correct-horse");"#),
                    line(.context, 18, 18, #"  await page.getByRole("button", { name: "Sign in" }).click();"#),
                    line(.context, 19, 19, ""),
                    line(.deletion, 20, 0, #"  const cookie = (await page.context().cookies()).find((c) => c.name === "sid");"#),
                    line(.addition, 0, 20, #"  const cookie = (await page.context().cookies()).find((c) => c.name === "shop_sid");"#),
                    line(.context, 21, 21, "  expect(cookie?.httpOnly).toBe(true);"),
                    line(.context, 22, 22, #"  await expect(page).toHaveURL("/account");"#),
                    line(.context, 23, 23, "});"),
                ]),
            ]),
        ]
    }

    func probe(cwd: String) async throws -> PickyReviewRepository? {
        PickyReviewRepository(root: Self.root, isGitRepository: true, branchName: "fix/login-tests", baseRef: "origin/main", baseCommit: "4f1c2ab")
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: Self.files)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] {
        let now = Date()
        return [
            PickyReviewCommit(hash: "9d2e7f1a", shortHash: "9d2e7f1", subject: "test: cover the signed-in redirect", author: "you",
                              date: now.addingTimeInterval(-3_600), isInBase: false, filesChanged: 1, additions: 12, deletions: 0),
            PickyReviewCommit(hash: "4f1c2ab0", shortHash: "4f1c2ab", subject: "feat: rename the session cookie", author: "you",
                              date: now.addingTimeInterval(-86_400), isInBase: true, filesChanged: 3, additions: 9, deletions: 9),
        ]
    }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: Self.files.map(\.path), isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .text(lines: [], isTruncated: false)
    }
}

@MainActor
extension AdvancedGuides {
    static var reviewWindowGuide: GuideDefinition {
        GuideDefinition(id: "review-window", steps: [
            .init(clip: reviewOpenClip),
            .init(clip: reviewWindowClip),
            .init(clip: reviewSendClip),
        ])
    }

    static let reviewSize = CGSize(width: 1120, height: 640)
    static let reviewOrigin = CGPoint(x: 240, y: 120)

    static var reviewComments: [(anchor: PickyReviewLineAnchor, excerpt: String, text: String)] { [
        (PickyReviewLineAnchor(path: "tests/e2e/login.spec.ts", side: .new, startLine: 20, endLine: 20),
         #"  const cookie = (await page.context().cookies()).find((c) => c.name === "shop_sid");"#,
         tr("여기도 문자열 대신 SESSION_COOKIE 상수를 써 주세요.", "Use the SESSION_COOKIE constant here instead of the string.")),
        (PickyReviewLineAnchor(path: "tests/fixtures/session.ts", side: .new, startLine: 3, endLine: 3),
         #"export const SESSION_COOKIE = "shop_sid";"#,
         tr("쿠키 이름이 바뀐 건 릴리즈 노트에도 적어 주세요.", "Mention the cookie rename in the release notes too.")),
    ] }

    static var reviewStore: PickyReviewStore?

    /// Opens the window's store on the uncommitted work, adds the comments, and renders both layers. Async: the window reads
    /// its diff after it opens.
    static func renderReviewLayers() async throws {
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "login", title: tr("로그인 테스트 수정", "Fix login tests"),
                                               cwd: AdvReviewLoader.root, isRunning: { false }, send: { _ in }),
            loader: AdvReviewLoader(),
            layoutPreference: PickyReviewLayoutPreference(load: { .unified }, save: { _ in }))
        await store.open(.changes(.uncommitted)).value
        guard store.diffFiles.count == 2 else { throw StageError.bitmap("review diff did not load: \(store.diffFiles.map(\.path))") }
        for comment in reviewComments {
            guard store.beginDraft(anchor: comment.anchor, excerpt: comment.excerpt, origin: .changes) else {
                throw StageError.bitmap("review draft did not open on \(comment.anchor.path)")
            }
            store.submitDraft(text: comment.text)
        }
        guard store.pendingCommentCount == reviewComments.count else { throw StageError.bitmap("review comments were not added") }
        // The overall comment is written in the send sheet; the bar under the viewer counts it in its summary.
        store.overallComment = tr("테스트는 모두 통과했어요. 상수 이름만 한 번 더 확인해 주세요.",
                                  "The tests pass. Just double-check the constant names.")
        reviewStore = store
        let title = L10n.t("hud.review.window.title", tr("로그인 테스트 수정", "Fix login tests"))
        // 30pt around the window keeps its shadow in the layer.
        try await StageMountedRenderer.render("ar-review", size: CGSize(width: reviewSize.width + 60, height: reviewSize.height + 60)) {
            IntermediateWindow(title: title, size: reviewSize) { PickyReviewWindowView(store: store) }
                .padding(30)
        }
        // The send sheet: the production content on a sheet's surface, as macOS draws it below the title bar.
        // Settled, so the overall comment's box (a text view) has measured its lines.
        try StageLayers.render("ar-review-sheet", pad: 30, settle: true) {
            PickyReviewSendSheet(store: store, isPresented: .constant(true))
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(DS.Colors.surface1))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(DS.Colors.borderStrong, lineWidth: 1))
                .shadow(color: .black.opacity(0.4), radius: 20, x: 0, y: 10)
        }
    }

    // MARK: Clips

    /// The context line's "View changes and files" icon (`doc.text.magnifyingglass`) on the finished login card, in desktop points:
    /// beside the details chevron at the card's right edge, on the line under the title.
    static var reviewIcon: CGPoint { CGPoint(x: DesktopState.cardOrigin.x + StageLayerSet.cardWidth - 52, y: DesktopState.cardOrigin.y + 56) }

    /// The pointer goes to the icon on the Pickle's card and clicks; the review window opens over the desktop. The view cuts to
    /// the window instead of panning, which keeps the GIF small.
    static let reviewOpenClip = GuideClip(duration: 5.0) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.dock = "dock-done"
        s.card = "card-done"
        s.cursor = pointerPath(t, from: CGPoint(x: reviewIcon.x - 260, y: reviewIcon.y + 300), to: reviewIcon, start: 0.5, duration: 1.2)
        if t >= 2.0 && t < 2.45 { s.clickRipple = (reviewIcon, prog(t, 2.0, 0.45)) }
        let opened = t >= 2.4
        if opened {
            s.aboveHUD = [StageOverlay(name: "ar-review", origin: CGPoint(x: reviewOrigin.x - 30, y: reviewOrigin.y - 30))]
            s.cursor = CGPoint(x: reviewOrigin.x + 700, y: reviewOrigin.y + 520)
        }
        let cardCamera = Camera(zoom: 1.6, focus: CGPoint(x: DesktopState.cardOrigin.x + 250, y: 300))
        return GuideFrame(desktop: s, camera: opened ? reviewCamera : cardCamera)
    }

    static var reviewCamera: Camera { Camera(zoom: 1.25, focus: CGPoint(x: reviewOrigin.x + reviewSize.width / 2, y: reviewOrigin.y + 330)) }

    static let reviewWindowClip = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.windows = [StageOverlay(name: "ar-review", origin: CGPoint(x: reviewOrigin.x - 30, y: reviewOrigin.y - 30))]
        return GuideFrame(desktop: s, camera: reviewCamera)
    }

    static let reviewSendClip = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        // The lower right of the sheet's send button, measured on the rendered sheet, so the pointer leaves its label readable.
        s.cursor = CGPoint(x: 1050, y: 549)
        s.windows = [StageOverlay(name: "ar-review", origin: CGPoint(x: reviewOrigin.x - 30, y: reviewOrigin.y - 30))]
        let sheet = StageLayers.load("ar-review-sheet")
        s.aboveHUD = [StageOverlay(name: "ar-review-sheet",
                                   origin: CGPoint(x: reviewOrigin.x + (reviewSize.width - sheet.size.width) / 2,
                                                   y: reviewOrigin.y + IntermediateWindow<EmptyView>.titleBarHeight - 30))]
        return GuideFrame(desktop: s, camera: reviewCamera)
    }
}
