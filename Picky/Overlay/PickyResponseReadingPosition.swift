//
//  PickyResponseReadingPosition.swift
//  Picky
//
//  Where the voice is inside the reply the cursor bubble shows, and the policy
//  that finds that sentence in the bubble's rendered paragraphs.
//

import Foundation

/// The sentence being read aloud and the sentences of the same reply queued after
/// it, as the text handed to speech (Markdown source, one narration sentence each).
struct PickyResponseReadingPosition: Equatable {
    let current: String
    let upcoming: [String]

    init(current: String, upcoming: [String] = []) {
        self.current = current
        self.upcoming = upcoming
    }
}

enum PickyResponseReadingHighlight {
    /// Character-offset range of the sentence being read inside each paragraph, nil for
    /// a paragraph the sentence does not touch. Returns nil when the sentence cannot be
    /// found or is all the bubble shows, so the caller draws the text unchanged.
    ///
    /// The spoken sentence and the shown text differ in whitespace and Markdown syntax
    /// (the bubble joins sentences with spaces, the final reply replaces them with its
    /// own line breaks), so the comparison looks at letters and digits only. A sentence
    /// that occurs twice is told apart by the sentences queued after it: the bubble's
    /// text ends with the current sentence followed by those.
    static func ranges(
        inParagraphs paragraphs: [String],
        reading: PickyResponseReadingPosition
    ) -> [Range<Int>?]? {
        var keys: [Character] = []
        var origins: [(paragraph: Int, offset: Int)] = []
        for (paragraphIndex, paragraph) in paragraphs.enumerated() {
            for (offset, character) in paragraph.enumerated() where isKey(character) {
                keys.append(character)
                origins.append((paragraphIndex, offset))
            }
        }
        let current = keyCharacters(of: reading.current)
        guard !current.isEmpty, current.count < keys.count else { return nil }

        let upcoming = reading.upcoming.map { keyCharacters(of: $0) }
        var start: Int?
        // Fewer following sentences each round: the bubble cuts long replies, and the
        // final reply can hold text between two sentences that speech skips (a table).
        for followingCount in stride(from: upcoming.count, through: 0, by: -1) {
            let needle = current + upcoming.prefix(followingCount).joined()
            if let found = lastOccurrence(of: needle, in: keys) {
                start = found
                break
            }
        }
        guard let start else { return nil }

        var result = [Range<Int>?](repeating: nil, count: paragraphs.count)
        for origin in origins[start..<(start + current.count)] {
            let existing = result[origin.paragraph]
            let lower = min(existing?.lowerBound ?? origin.offset, origin.offset)
            let upper = max(existing?.upperBound ?? 0, origin.offset + 1)
            result[origin.paragraph] = lower..<upper
        }
        for (index, range) in result.enumerated() {
            guard let range else { continue }
            result[index] = includingAdjacentPunctuation(range, in: Array(paragraphs[index]))
        }
        return result
    }

    private static func keyCharacters(of source: String) -> [Character] {
        PickyBubbleMarkdown.displayString(for: source).filter { isKey($0) }
    }

    private static func isKey(_ character: Character) -> Bool {
        character.isLetter || character.isNumber
    }

    private static func lastOccurrence(of needle: [Character], in haystack: [Character]) -> Int? {
        guard !needle.isEmpty, needle.count <= haystack.count else { return nil }
        var start = haystack.count - needle.count
        while start >= 0 {
            if haystack[start..<(start + needle.count)].elementsEqual(needle) { return start }
            start -= 1
        }
        return nil
    }

    /// The match covers letters and digits. The sentence's own full stop and closing
    /// quote follow it, and an opening quote or bracket precedes it.
    private static func includingAdjacentPunctuation(_ range: Range<Int>, in characters: [Character]) -> Range<Int> {
        var lower = range.lowerBound
        var upper = range.upperBound
        while upper < characters.count, isPunctuation(characters[upper]) { upper += 1 }
        while lower > 0, isPunctuation(characters[lower - 1]), !endsSentence(characters[lower - 1]) { lower -= 1 }
        return lower..<upper
    }

    private static func isPunctuation(_ character: Character) -> Bool {
        !character.isWhitespace && !isKey(character)
    }

    /// Punctuation that belongs to the end of the sentence before, never to the start of this one.
    private static func endsSentence(_ character: Character) -> Bool {
        ".!?。！？…,;:)]}”’".contains(character)
    }
}
