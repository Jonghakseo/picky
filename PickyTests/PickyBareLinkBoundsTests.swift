//
//  PickyBareLinkBoundsTests.swift
//  PickyTests
//
//  A bare URL in Korean text links only the URL: a particle or an unmatched `)` after it stays plain text,
//  while parentheses inside the URL (a wiki title) stay in the link. Checked in the inbox body (the Hub's
//  reading text) and the conversation bubble, the two places people click such links.
//

import AppKit
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyBareLinkBoundsTests {
    struct Case: Sendable, CustomTestStringConvertible {
        let markdown: String
        /// Each link's visible text and destination, in order.
        let links: [String]
        var testDescription: String { markdown }
    }

    /// Accepted limit: a path or query ending in a word that is also a particle, after `/`, a digit, or a letter
    /// (`…/wiki/도`, `…/search/종로3가`, `…/w/LG도`, `?q=AI는`), loses that word, since its characters match
    /// `…/repo/를` or `…/pull/123에서`.
    static let cases: [Case] = [
        // The reported inbox body.
        Case(markdown: "Claude 사용량 설정(https://claude.ai/new#settings/usage)의 **주간 초기화**가 만료돼요.",
             links: ["https://claude.ai/new#settings/usage"]),
        Case(markdown: "자세한 건 https://picky.day에서 보세요.", links: ["https://picky.day"]),
        Case(markdown: "www.picky.day에서 받으세요", links: ["www.picky.day -> http://www.picky.day"]),
        Case(markdown: "위키(https://en.wikipedia.org/wiki/Foo_(bar))를 보세요",
             links: ["https://en.wikipedia.org/wiki/Foo_(bar)"]),
        Case(markdown: "https://ko.wikipedia.org/wiki/서울_(도시) 문서",
             links: ["https://ko.wikipedia.org/wiki/서울_(도시) -> https://ko.wikipedia.org/wiki/%EC%84%9C%EC%9A%B8_(%EB%8F%84%EC%8B%9C)"]),
        Case(markdown: "검색 https://x.com/a?q=서울&b=1 결과", links: ["https://x.com/a?q=서울&b=1 -> https://x.com/a?q=%EC%84%9C%EC%9A%B8&b=1"]),
        Case(markdown: "(https://example.com/a).", links: ["https://example.com/a"]),
        Case(markdown: "(https://a.com/b)했다", links: ["https://a.com/b"]),
        Case(markdown: "https://github.com/org/repo/를 참고", links: ["https://github.com/org/repo/"]),
        Case(markdown: "https://en.wikipedia.org/wiki/Foo_(bar)의 설명", links: ["https://en.wikipedia.org/wiki/Foo_(bar)"]),
        Case(markdown: "**https://github.com/org/repo/**를 참고", links: ["https://github.com/org/repo/"]),
        // A host ends where its last label turns from ASCII to Korean, whatever follows.
        Case(markdown: "https://picky.day라고 해요", links: ["https://picky.day"]),
        Case(markdown: "https://picky.day에선 안 돼요", links: ["https://picky.day"]),
        Case(markdown: "https://www.예시.com/a 참고", links: ["https://www.예시.com/a -> https://www.xn--vv4b11d.com/a"]),
        // A closing bracket or quote outside ASCII ends the URL.
        Case(markdown: "“https://picky.day”에서", links: ["https://picky.day"]),
        Case(markdown: "（https://a.com/b）의", links: ["https://a.com/b"]),
        // A closing mark the URL opened itself stays in it.
        Case(markdown: "https://a.com/「x」 참고", links: ["https://a.com/「x」 -> https://a.com/%E3%80%8Cx%E3%80%8D"]),
        // Letters outside ASCII that belong to the URL stay in it.
        Case(markdown: "https://namu.wiki/w/LG전자 참고", links: ["https://namu.wiki/w/LG전자 -> https://namu.wiki/w/LG%EC%A0%84%EC%9E%90"]),
        Case(markdown: "https://ko.wikipedia.org/wiki/2024년 참고",
             links: ["https://ko.wikipedia.org/wiki/2024년 -> https://ko.wikipedia.org/wiki/2024%EB%85%84"]),
        Case(markdown: "https://ko.wikipedia.org/wiki/분류:한국 참고",
             links: ["https://ko.wikipedia.org/wiki/분류:한국 -> https://ko.wikipedia.org/wiki/%EB%B6%84%EB%A5%98:%ED%95%9C%EA%B5%AD"]),
        Case(markdown: "https://de.wikipedia.org/wiki/München 참고",
             links: ["https://de.wikipedia.org/wiki/München -> https://de.wikipedia.org/wiki/M%C3%BCnchen"]),
        Case(markdown: "https://velog.io/@한글유저 글", links: ["https://velog.io/@한글유저 -> https://velog.io/@%ED%95%9C%EA%B8%80%EC%9C%A0%EC%A0%80"]),
        // An escape already in the URL is not encoded a second time.
        Case(markdown: "https://a.com/%EC%84%9C/서울)의", links: ["https://a.com/%EC%84%9C/서울 -> https://a.com/%EC%84%9C/%EC%84%9C%EC%9A%B8"]),
        // A written link keeps what it was given.
        Case(markdown: "[https://example.com/한글](https://example.com/x)", links: ["https://example.com/한글 -> https://example.com/x"]),
        Case(markdown: "<https://a.com/b)의>", links: ["https://a.com/b)의 -> https://a.com/b)%EC%9D%98"]),
        Case(markdown: "[https://a.com/b_](https://a.com/b_)", links: ["https://a.com/b_"]),
        // Code is not a link at all.
        Case(markdown: "`https://example.com/a)의`", links: []),
        // Two bare links cut in one paragraph.
        Case(markdown: "설정(https://a.com/x)의 값과 https://b.com/y에서 본 값", links: ["https://a.com/x", "https://b.com/y"]),
    ]

    @Test(arguments: cases)
    func inboxBodyLinksOnlyTheURL(_ testCase: Case) {
        let output = PickyReadingDocumentBuilder.build(PickyReadingBlock.blocks(markdown: testCase.markdown), style: .hubReading, scale: 1)
        #expect(links(in: output.text) == testCase.links)
    }

    @Test(arguments: cases)
    func conversationBubbleLinksOnlyTheURL(_ testCase: Case) {
        let attributed = PickyMarkdownInlineTextView.buildAttributedString(from: [.paragraph(testCase.markdown)])
        #expect(links(in: attributed) == testCase.links)
    }

    @Test func textAroundTheLinkStaysIntact() {
        let markdown = "Claude 사용량 설정(https://claude.ai/new#settings/usage)의 **주간 초기화**가"
        let output = PickyReadingDocumentBuilder.build(PickyReadingBlock.blocks(markdown: markdown), style: .hubReading, scale: 1)
        #expect(output.text.string.trimmingCharacters(in: .whitespacesAndNewlines)
            == "Claude 사용량 설정(https://claude.ai/new#settings/usage)의 주간 초기화가")
    }

    /// `text -> url`, or just `text` when the destination reads the same.
    private func links(in attributed: NSAttributedString) -> [String] {
        var found: [String] = []
        attributed.enumerateAttribute(.link, in: NSRange(location: 0, length: attributed.length)) { value, range, _ in
            guard let value else { return }
            let url = (value as? URL)?.absoluteString ?? "\(value)"
            let text = (attributed.string as NSString).substring(with: range)
            found.append(text == url ? text : "\(text) -> \(url)")
        }
        return found
    }
}
