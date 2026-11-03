//
//  PickyTranscriptionVocabulary.swift
//  Picky
//
//  User-editable spelling hints for prompt-capable STT providers.
//

import Foundation

/// Builds the ordered, de-duplicated spelling hints sent to prompt-capable STT
/// providers: the main-agent name, then the user's "frequently used words",
/// then (when allowed) the terms read from the frontmost app/window.
///
/// Providers cap the number of prompt terms, so this type owns the cap. The
/// name and anything the user typed sit ahead of screen terms and survive it.
struct PickyTranscriptionVocabulary: Equatable {
    /// The default before Korean got 피키 and 피클; settings files may still hold it.
    static let legacyDefaultTermsText = "Picky, Pickle"
    /// The terms the frequent-words field starts with. Korean speech spells the
    /// product names 피키 and 피클, so a Korean interface adds them.
    static var defaultTermsText: String {
        LocaleManager.nonisolatedEffectiveLocale.identifier.lowercased().hasPrefix("ko")
            ? "Picky, Pickle, 피키, 피클"
            : "Picky, Pickle"
    }
    /// Providers send at most this many terms in the transcription prompt.
    static let maximumKeytermCount = 40

    let userTerms: [String]
    let includesContextTerms: Bool

    init(termsText: String, includesContextTerms: Bool) {
        self.userTerms = Self.parseTerms(termsText)
        self.includesContextTerms = includesContextTerms
    }

    init(settings: PickySettings) {
        self.init(termsText: settings.sttVocabulary, includesContextTerms: settings.sttIncludesContextTerms)
    }

    /// Accepts commas (ASCII, full-width, ideographic) and newlines as separators.
    static func parseTerms(_ text: String) -> [String] {
        let separators = CharacterSet(charactersIn: ",，、;\n\r")
        var seen = Set<String>()
        return text
            .components(separatedBy: separators)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
    }

    /// `sttIncludesContextTerms` only controls `hints.contextTerms`. The
    /// main-agent name is user-chosen, so it is never switched off with them.
    func keyterms(for hints: BuddyTranscriptionHints) -> [String] {
        Self.mergedKeyterms(
            [hints.mainAgentDisplayName],
            userTerms,
            includesContextTerms ? hints.contextTerms : []
        )
    }

    /// Providers built without user settings (tests, previews) still get the
    /// name and every screen term.
    static func keyterms(for hints: BuddyTranscriptionHints, vocabulary: PickyTranscriptionVocabulary?) -> [String] {
        if let vocabulary { return vocabulary.keyterms(for: hints) }
        return mergedKeyterms([hints.mainAgentDisplayName], [], hints.contextTerms)
    }

    private static func mergedKeyterms(_ groups: [String]...) -> [String] {
        var seen = Set<String>()
        var merged: [String] = []
        for term in groups.joined() {
            let trimmed = term.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, seen.insert(trimmed.lowercased()).inserted else { continue }
            merged.append(trimmed)
            if merged.count == maximumKeytermCount { break }
        }
        return merged
    }
}
