// Every word film D puts on screen that is not the app's own string: the fictional pull request, the conversation, the editor's
// code, and the menu bar. Korean first, English beside it (`FILM_LANG=en`). The English lines must fit where the Korean
// ones do: the dock row shows about 14 characters of the Pickle's name, and the PR window's title one line of about 33.
// Everything here is invented: the shop, the repository, the reviewer, and the code.

enum FilmCopy {
    // MARK: Pull request

    static let repo = "haneulshop/shop-web"
    static let headRef = "fix/checkout-button"
    static let baseRef = "main"
    static let number = 128
    static var prTitle: String { tr("결제 버튼이 눌리지 않는 문제 수정", "Fix unresponsive checkout button") }
    static let reviewer = "moki-park"
    /// The six CI jobs; `e2e (checkout)` is the one that fails.
    static let jobs = ["lint", "typecheck", "test", "build", "e2e (checkout)", "preview"]
    static let failingJob = "e2e (checkout)"
    static let threadPath = "src/checkout/CheckoutButton.tsx"
    static let threadLine = 24
    static var reviewComment: String { tr("장바구니가 비었을 때는 버튼을 계속 꺼 둬야 해요.", "Keep the button disabled while the cart is empty.") }

    // MARK: Pickle

    static var pickleTitle: String { tr("결제 버튼 수정", "Fix checkout") }
    static let cwd = "/Users/you/shop-web"

    // MARK: Conversation

    static var askFix: String { tr("결제 버튼 안 눌리는 거 고쳐줘", "The checkout button doesn't respond. Fix it") }
    static var fixReply: String {
        tr("원인을 찾았어요. 약관 동의 조건이 반대로 들어가 있어서, 동의하면 결제 버튼이 오히려 꺼지고 있었어요.\n\n- 수정: `src/checkout/CheckoutButton.tsx`의 조건을 바로잡았어요\n- 테스트: 동의 전후로 버튼 상태를 확인하는 테스트를 붙였어요",
           "Found it. The terms-agreement condition was inverted, so agreeing turned the checkout button off.\n\n- Fix: corrected the condition in `src/checkout/CheckoutButton.tsx`\n- Test: added a test that checks the button before and after agreeing")
    }
    static var askPR: String { tr("PR 올려줘", "Open a PR") }
    static var prReply: String { tr("PR #128을 올렸어요.", "I opened PR #128.") }
    static var ciReply: String {
        tr("`e2e (checkout)`은 테스트가 약관에 동의하지 않은 채 결제 버튼을 누르고 있어서 깨졌어요.\n\n테스트가 먼저 약관 동의를 체크하도록 고쳤어요. 커밋해서 다시 올렸어요.",
           "`e2e (checkout)` broke because the test pressed the checkout button without agreeing to the terms.\n\nI changed the test to check the agreement box first, then committed and pushed.")
    }
    static var reviewReply: String {
        tr("리뷰를 반영했어요. 장바구니가 비었을 때는 약관에 동의해도 버튼이 꺼져 있게 바꾸고, 그 경우를 확인하는 테스트를 하나 더했어요.\n\n고친 대화에 답글을 남기고 @moki-park 님께 리뷰를 다시 요청했어요.",
           "I applied the review. The button now stays disabled while the cart is empty, even after agreeing to the terms, and I added a test for that case.\n\nI replied on the thread and re-requested review from @moki-park.")
    }
    /// The Pickle's own summary line (the card and the dock's L rows).
    static var summaryOpened: String { tr("PR #128 올림", "Opened PR #128") }
    static var summaryCI: String { tr("e2e 테스트 고쳐서 다시 올림", "Fixed the e2e test and pushed") }
    static var summaryReview: String { tr("리뷰 반영하고 다시 요청함", "Addressed the review, re-requested") }
    static var toolCI: (command: String, title: String) {
        ("pnpm playwright test e2e/checkout.spec.ts", tr("결제 e2e 테스트 실행", "Run the checkout e2e test"))
    }
    static var toolReview: (command: String, title: String) {
        ("pnpm vitest run src/checkout", tr("결제 버튼 테스트 실행", "Run the checkout button tests"))
    }
    /// What the Host's hand-off message carries for the model (the conversation draws the reference line instead, so it is not seen).
    static let handOffInstructionCI = "New activity on pull request haneulshop/shop-web#128: CI failed (e2e (checkout))."
    static let handOffInstructionReview = "New activity on pull request haneulshop/shop-web#128: 1 review from @moki-park, CI passed."

    // MARK: Desktop

    static var editorApp: String { tr("편집기", "Editor") }
    static var editorMenus: [String] { [tr("파일", "File"), tr("편집", "Edit"), tr("선택", "Selection"), tr("보기", "View"), tr("이동", "Go"), tr("윈도우", "Window"), tr("도움말", "Help")] }
    static let editorFile = "src/coupon/applyCoupon.ts"
    static var editorTitle: String { "applyCoupon.ts — shop-web" }

    /// "11월 27일 (금) 오후 4:05". `minutes` counts from 4:00 PM.
    static func clock(minutes: Double) -> String {
        let total = 16 * 60 + Int(minutes.rounded(.down))
        let hour = total / 60, minute = total % 60
        let h12 = hour > 12 ? hour - 12 : hour
        return tr(String(format: "11월 27일 (금) 오후 %d:%02d", h12, minute), String(format: "Fri Nov 27  %d:%02d PM", h12, minute))
    }

    /// The next feature the user writes while the Pickle works. Each stage keeps the lines before it and adds 3 to 5 below.
    static let editorStages: [[String]] = [
        [
            "import type { Cart } from \"../cart/types\";",
            "import { findCoupon } from \"./couponStore\";",
            "",
            "export function applyCoupon(cart: Cart, code: string) {",
        ],
        [
            "  const coupon = findCoupon(code.trim().toUpperCase());",
            "  if (!coupon) {",
            "    return { ok: false, reason: \"not-found\" } as const;",
            "  }",
        ],
        [
            "",
            "  if (coupon.expiresAt < Date.now()) {",
            "    return { ok: false, reason: \"expired\" } as const;",
            "  }",
        ],
        [
            "",
            "  if (cart.subtotal < coupon.minSubtotal) {",
            "    return { ok: false, reason: \"below-minimum\" } as const;",
            "  }",
        ],
        [
            "",
            "  const discount = coupon.type === \"percent\"",
            "    ? Math.floor((cart.subtotal * coupon.value) / 100)",
            "    : coupon.value;",
        ],
        [
            "  const total = Math.max(0, cart.subtotal - discount);",
            "  return { ok: true, discount, total } as const;",
            "}",
        ],
    ]

    static func editorLines(stage: Int) -> [String] {
        editorStages.prefix(stage + 1).flatMap { $0 }
    }
}
