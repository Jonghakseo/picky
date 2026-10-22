import Foundation

enum PickyComposerHistoryDirection: Equatable {
    case older
    case newer
}

/// Where the composer is while browsing submitted messages with the arrow
/// keys. `stashedDraft` is what the user had typed before the first recall,
/// restored when they walk forward past the newest message.
struct PickyComposerHistoryPosition: Equatable {
    let index: Int
    let stashedDraft: String
}

struct PickyComposerHistoryStep: Equatable {
    let draft: String
    let position: PickyComposerHistoryPosition?
}

/// Shell-style history for the conversation composer. ↑ on an empty draft
/// recalls the newest submitted message and keeps walking back; ↓ walks
/// forward and finally restores the original draft. Editing a recalled
/// message ends browsing, and inside a multi-line recall the arrows move the
/// caret until it reaches the first (↑) or last (↓) line. A nil result means
/// the key is not consumed and the text view handles it normally.
enum PickyComposerHistoryNavigationPolicy {
    static func step(
        _ direction: PickyComposerHistoryDirection,
        in context: PickyComposerMessageContext,
        draft: String,
        caretLocation: Int?,
        position: PickyComposerHistoryPosition?
    ) -> PickyComposerHistoryStep? {
        let history = context.submittedUserMessages.map(\.text)
        let browsing = position.flatMap { position in
            history.indices.contains(position.index) && history[position.index] == draft ? position : nil
        }

        switch direction {
        case .older:
            guard let browsing else {
                guard draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      let newest = history.indices.last else { return nil }
                return PickyComposerHistoryStep(
                    draft: history[newest],
                    position: PickyComposerHistoryPosition(index: newest, stashedDraft: draft)
                )
            }
            guard browsing.index > 0,
                  isCaretOnFirstLine(of: draft, caretLocation: caretLocation) else { return nil }
            let older = browsing.index - 1
            return PickyComposerHistoryStep(
                draft: history[older],
                position: PickyComposerHistoryPosition(index: older, stashedDraft: browsing.stashedDraft)
            )

        case .newer:
            guard let browsing,
                  isCaretOnLastLine(of: draft, caretLocation: caretLocation) else { return nil }
            let newer = browsing.index + 1
            guard history.indices.contains(newer) else {
                return PickyComposerHistoryStep(draft: browsing.stashedDraft, position: nil)
            }
            return PickyComposerHistoryStep(
                draft: history[newer],
                position: PickyComposerHistoryPosition(index: newer, stashedDraft: browsing.stashedDraft)
            )
        }
    }

    private static func isCaretOnFirstLine(of text: String, caretLocation: Int?) -> Bool {
        let utf16 = Array(text.utf16)
        let caret = min(max(caretLocation ?? utf16.count, 0), utf16.count)
        return !utf16[..<caret].contains(newline)
    }

    private static func isCaretOnLastLine(of text: String, caretLocation: Int?) -> Bool {
        let utf16 = Array(text.utf16)
        let caret = min(max(caretLocation ?? utf16.count, 0), utf16.count)
        return !utf16[caret...].contains(newline)
    }

    private static let newline: UInt16 = 0x0A
}
