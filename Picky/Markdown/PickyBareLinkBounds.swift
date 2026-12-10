//
//  PickyBareLinkBounds.swift
//  Picky
//
//  Where a bare URL in Markdown ends. Foundation's parser follows GFM's extended autolinks, which run a URL to
//  the next space. Korean attaches particles to the word before them, so `설정(https://a.com/b)의` became one
//  link to `https://a.com/b)%EC%9D%98`, and opening it gave a broken page.
//

import Foundation

extension PickyInlineMarkdownSource {
    /// Inline Markdown parsed the way Picky's renderers show it: `prepared` first, then bare links bounded.
    /// Joiners are left in; each renderer removes them the way it already does.
    static func parsed(_ text: String, options: AttributedString.MarkdownParsingOptions) -> AttributedString? {
        guard var attributed = try? AttributedString(markdown: prepared(text), options: options) else { return nil }
        boundBareLinks(in: &attributed, source: text)
        return attributed
    }

    /// Shortens every link the parser made from a bare URL (its text is the URL itself) to where the URL
    /// really ends, and leaves the rest of the text unlinked. A link written as `<url>` or `[label](url)` in
    /// `source`, the Markdown `attributed` was parsed from, keeps what it was given.
    static func boundBareLinks(in attributed: inout AttributedString, source: String) {
        var changes: [(range: Range<AttributedString.Index>, keep: Int, url: URL?)] = []
        for run in attributed.runs {
            guard let link = run.link else { continue }
            let text = String(attributed[run.range].characters)
            guard let scheme = bareLinkScheme(text: text, link: link) else { continue }
            let written = removingJoiners(text)
            guard !source.contains("<\(written)>"), !source.contains("[\(written)]") else { continue }
            let kept = bareURLLength(text)
            guard kept < text.count else { continue }
            let prefix = String(text.prefix(kept))
            let removed = String(text.dropFirst(kept))
            changes.append((run.range, kept, url(for: prefix, removing: removed, from: link, scheme: scheme)))
        }
        for change in changes.reversed() {
            let cut = attributed.characters.index(change.range.lowerBound, offsetBy: change.keep)
            attributed[cut..<change.range.upperBound].link = nil
            attributed[change.range.lowerBound..<cut].link = change.url
        }
    }

    /// How many characters of `text`, a bare URL as GFM found it, belong to the URL.
    ///
    /// Non-ASCII letters are part of a URL (`https://namu.wiki/w/LG전자`, `…/wiki/München`), so only these
    /// end it early, at whichever comes first:
    /// - A `)` that closes more than was opened, followed by a non-ASCII character: `(https://a.com/b)했다`.
    /// - A host whose last label starts in ASCII and turns non-ASCII, since no top-level domain mixes the two:
    ///   `https://picky.day라고`, `https://localhost:3000에서`. `https://www.한국.kr` keeps its host.
    /// - A non-ASCII closing bracket or quote (`”`, `’`, `）`, `」`): `“https://picky.day”에서`.
    /// - A Korean particle or ending making up everything after the last ASCII-to-non-ASCII step, unless the
    ///   ASCII character before it opens a value (`=`, `#`, `?`, `&`, `_`, `-`, `+`, `(`, `~`, `%`, `:`, `@`):
    ///   `https://picky.day에서`, `…/wiki/Foo_(bar)의`, `…/repo/를`. A path or query that ends in a word which is also a
    ///   particle, after any ASCII character other than those (`…/wiki/도`, `…/search/종로3가`, `…/w/LG도`,
    ///   `?q=AI는`), is cut too: the characters cannot tell it from `…/repo/를` or `…/pull/123에서`.
    ///
    /// Then GFM's own trimming: trailing punctuation, and a trailing `)` that has no `(` to close, along with
    /// the joiner `prepared` puts between a URL and `**`.
    static func bareURLLength(_ text: String) -> Int {
        let characters = Array(text)
        let cuts = [unmatchedParenCut(characters), hostEndCut(characters), closingPunctuationCut(characters), particleCut(characters)]
        var end = cuts.compactMap { $0 }.min() ?? characters.count
        while end > 0 {
            let last = characters[end - 1]
            if trailingPunctuation.contains(last) || last == joiner {
                end -= 1
            } else if last == ")" {
                let opened = characters[..<end].count(where: { $0 == "(" })
                let closed = characters[..<end].count(where: { $0 == ")" })
                guard closed > opened else { break }
                end -= 1
            } else {
                break
            }
        }
        return end
    }

    /// The index of the first `)` that closes more than was opened before it and has a non-ASCII character next.
    private static func unmatchedParenCut(_ characters: [Character]) -> Int? {
        var depth = 0
        for (index, character) in characters.enumerated() {
            if character == "(" {
                depth += 1
            } else if character == ")" {
                depth -= 1
                if depth < 0, index + 1 < characters.count, !characters[index + 1].isASCII { return index }
            }
        }
        return nil
    }

    /// Where the host ends when its last label runs from ASCII into non-ASCII text.
    private static func hostEndCut(_ characters: [Character]) -> Int? {
        var start = 0
        if let separator = (0..<max(characters.count - 2, 0)).first(where: { characters[$0..<$0 + 3].elementsEqual("://") }) {
            start = separator + 3
        }
        let end = characters[start...].firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? characters.count
        let labelStart = characters[start..<end].lastIndex(of: ".").map { $0 + 1 } ?? start
        guard labelStart < end, characters[labelStart].isASCII else { return nil }
        return characters[labelStart..<end].firstIndex(where: { !$0.isASCII })
    }

    /// The first non-ASCII closing bracket or quote.
    /// A closing mark the URL opened itself (`…/「x」`) stays; only one with no opening mark before it ends the URL.
    private static func closingPunctuationCut(_ characters: [Character]) -> Int? {
        var depth = 0
        for (index, character) in characters.enumerated() {
            guard !character.isASCII, let scalar = character.unicodeScalars.first else { continue }
            switch scalar.properties.generalCategory {
            case .openPunctuation, .initialPunctuation:
                depth += 1
            case .closePunctuation, .finalPunctuation:
                if depth == 0 { return index }
                depth -= 1
            default:
                break
            }
        }
        return nil
    }

    /// Where a Korean particle at the very end of `characters` starts, when it follows the URL directly.
    private static func particleCut(_ characters: [Character]) -> Int? {
        guard let start = characters.indices.last(where: { $0 > 0 && characters[$0 - 1].isASCII && !characters[$0].isASCII }),
              !particleBlockers.contains(characters[start - 1]),
              koreanParticles.contains(String(characters[start...])) else { return nil }
        return start
    }

    private static let particleBlockers: Set<Character> = ["=", "#", "?", "&", "_", "-", "+", "(", "~", "%", ":", "@"]
    private static let trailingPunctuation: Set<Character> = ["?", "!", ".", ",", ":", "*", "_", "~", "'", "\""]

    /// Particles and endings Korean writes straight after a word, alone or as `에서는`, `으로도`, `와의`.
    private static let koreanParticles: Set<String> = {
        let base: Set<String> = [
            "의", "에", "에서", "에게", "한테", "께", "은", "는", "이", "가", "을", "를", "로", "으로", "와", "과", "도", "만",
            "까지", "부터", "처럼", "보다", "이나", "나", "랑", "이랑", "하고", "조차", "마저", "라도", "이라도",
            "이에요", "예요", "입니다", "이고", "이며", "이라는", "라는", "이란", "란", "인데", "이지만",
            "라고", "이라고", "에선", "이면", "이다", "으로서", "로서", "으론",
        ]
        let combined = ["에", "에서", "에게", "한테", "로", "으로", "까지", "부터", "와", "과"].flatMap { head in
            ["는", "도", "만", "의"].map { head + $0 }
        }
        return base.union(combined)
    }()

    private enum BareLinkScheme { case explicit, www }

    /// Whether the parser made `link` from `text` written as a bare URL, and in which form.
    private static func bareLinkScheme(text: String, link: URL) -> BareLinkScheme? {
        let lowered = text.lowercased()
        if lowered.hasPrefix("http://") || lowered.hasPrefix("https://") {
            return sameURL(link, text) ? .explicit : nil
        }
        if lowered.hasPrefix("www.") {
            return sameURL(link, "http://" + text) ? .www : nil
        }
        return nil
    }

    private static func sameURL(_ link: URL, _ text: String) -> Bool {
        let absolute = link.absoluteString
        if absolute == text || URL(string: text)?.absoluteString == absolute { return true }
        return absolute.removingPercentEncoding == text.removingPercentEncoding
    }

    /// The parser's `link` without `removed`, the text cut off its end, so the kept part stays encoded the way
    /// the parser encoded it; parsing `prefix` again would encode a `%` that is already an escape.
    private static func url(for prefix: String, removing removed: String, from link: URL, scheme: BareLinkScheme) -> URL? {
        let absolute = link.absoluteString
        let encodedRemoved = percentEncodingNonASCII(removed)
        let url: URL? = if absolute.hasSuffix(encodedRemoved) {
            URL(string: String(absolute.dropLast(encodedRemoved.count)))
        } else {
            URL(string: scheme == .www ? "http://" + prefix : prefix)
        }
        guard let url, let host = url.host(), !host.isEmpty else { return nil }
        return url
    }

    private static func percentEncodingNonASCII(_ text: String) -> String {
        var output = ""
        for scalar in text.unicodeScalars {
            if scalar.isASCII {
                output.unicodeScalars.append(scalar)
            } else {
                for byte in String(scalar).utf8 { output += String(format: "%%%02X", byte) }
            }
        }
        return output
    }
}
