// Text that appears inside guide frames (spoken requests, replies, typed
// input). Catalog titles and captions live in `docs/guides/{ko,en}/`.
import Foundation

enum GuideCopy {
    static var voiceTranslate: String { tr("이 페이지 한국어로 보여줘", "Show this page in English") }
    static var voiceDelegate: String { tr("로그인 테스트 깨진 거 Pickle에게 맡겨줘", "Hand the broken login tests to a Pickle") }
    static var replyTranslate: String {
        tr("화면 위에 한국어 번역을 올렸어요. 결제 주기 문구는 길어서 풀어서 적었어요.",
           "I put English translations on screen. The billing line was dense, so I spelled it out.")
    }
    static var replyDelegate: String {
        tr("**Pickle**에게 맡겼어요. 끝나면 알려드릴게요.", "I handed it to a **Pickle**. I'll tell you when it's done.")
    }
    static var quickInputDraft: String { tr("결제 조건 쉽게 설명해줘", "Explain the billing terms") }
    static var replyQuick: String {
        tr("연간 결제예요. 중간에 상위 요금제로 바꾸면 남은 기간만큼 일할 계산한 차액만 내요.",
           "You pay yearly. If you upgrade mid-term, you pay only the prorated difference for the days left.")
    }

    static var voicePrompts: [(String, String)] { [("voice-translate", voiceTranslate), ("voice-delegate", voiceDelegate)] }
    static var replies: [(String, String)] {
        [("reply-translate", replyTranslate), ("reply-delegate", replyDelegate), ("reply-quick", replyQuick)]
    }

    static func count(_ text: String, words: Bool) -> Int {
        words ? text.split(separator: " ", omittingEmptySubsequences: false).count : text.count
    }
}
