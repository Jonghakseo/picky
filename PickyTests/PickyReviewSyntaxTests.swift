//
//  PickyReviewSyntaxTests.swift
//  PickyTests
//
//  Syntax colors in the review window: which files get a grammar, that every
//  bundled grammar and query actually colors code inside the app, that each
//  side of a hunk is parsed as real code, and that colors are reused by content.
//

import Foundation
import Testing
@testable import Picky

struct PickyReviewSyntaxTests {
    @Test func filesGetTheirGrammarByExtensionOrWellKnownName() {
        let cases: [(String, PickyReviewSyntaxLanguage?)] = [
            ("Picky/HUD/Review/PickyReviewStore.swift", .swift),
            ("agentd/web/build.mjs", .javascript),
            ("scripts/tool.cjs", .javascript),
            ("web/app.js", .javascript),
            ("web/Button.jsx", .javascript),
            ("agentd/src/server.ts", .typescript),
            ("agentd/src/config.mts", .typescript),
            ("web/App.tsx", .tsx),
            ("agentd/package.json", .json),
            ("Picky/Resources/Localizable.xcstrings", .json),
            ("Picky.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved", .json),
            ("scripts/check-localizations.sh", .bash),
            ("dotfiles/.zshrc", .bash),
            ("README.md", nil),
            ("Makefile", nil),
        ]
        for (path, expected) in cases {
            #expect(PickyReviewSyntaxLanguage.language(forPath: path) == expected, "\(path)")
        }
    }

    /// Runs the real bundled grammars and queries inside the app. A query that
    /// no longer compiles against its grammar returns no colors and fails here.
    @Test func everyBundledLanguageColorsCodeInsideTheApp() {
        let samples: [(PickyReviewSyntaxLanguage, String, [(String, PickyReviewSyntaxToken)])] = [
            (.swift, "import Foundation\n// note\nstruct A { let x: Int = 42\n  func run() -> String { return \"hi\" } }", [
                ("import", .keyword), ("// note", .comment), ("Int", .type), ("42", .constant), ("run", .function), ("hi", .string),
            ]),
            (.javascript, "import fs from \"node:fs\";\nexport function load(a) { return fs.readFileSync(a) }\nconst el = <div />;", [
                ("import", .keyword), ("\"node:fs\"", .string), ("load", .function), ("readFileSync", .function), ("div", .tag),
            ]),
            (.typescript, "interface Props { name: string }\nexport type T = Props;", [
                ("interface", .keyword), ("string", .type), ("Props", .type),
            ]),
            (.tsx, "export const C = ({ a }: { a: string }) => <div className=\"x\">{a}</div>;", [
                ("export", .keyword), ("div", .tag), ("className", .constant), ("\"x\"", .string),
            ]),
            (.json, "{ \"name\": \"picky\", \"count\": 1, \"ok\": true }", [
                ("\"name\"", .constant), ("\"picky\"", .string), ("1", .constant), ("true", .constant),
            ]),
            (.bash, "# setup\nset -e\nif [ -f a ]; then echo \"hi\"; fi", [
                ("# setup", .comment), ("if", .keyword), ("echo", .function), ("\"hi\"", .string),
            ]),
        ]
        let engine = PickyReviewSyntaxEngine.shared
        for (language, text, expectations) in samples {
            let spans = engine.queue.sync { engine.highlight(text, language: language) }
            for (fragment, token) in expectations {
                #expect(Self.token(covering: fragment, in: text, spans: spans) == token, "\(language): \(fragment)")
            }
        }
    }

    @Test func eachSideOfAHunkParsesAsItsOwnCodeAndColorsLandOnTheirLines() {
        let hunk = PickyReviewHunk(header: "@@ -1,2 +1,2 @@", lines: [
            PickyReviewDiffLine(kind: .context, oldNumber: 1, newNumber: 1, text: "let a = 1"),
            PickyReviewDiffLine(kind: .deletion, oldNumber: 2, newNumber: 0, text: "let b = \"old"),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 2, text: "let b = \"new"),
        ])
        var highlighted: [String] = []
        // Colors the second line of whatever text it is given, plus a span that
        // runs from the first line into the second.
        let spans = PickyReviewSyntaxLayout.hunkLineSpans(hunk) { text in
            highlighted.append(text)
            let second = (text as NSString).range(of: "let b")
            return [
                PickyReviewSyntaxSpan(range: NSRange(location: 4, length: second.location + 3 - 4), token: .comment),
                PickyReviewSyntaxSpan(range: NSRange(location: second.location, length: 3), token: .keyword),
            ]
        }

        #expect(highlighted == ["let a = 1\nlet b = \"new\n", "let a = 1\nlet b = \"old\n"])
        // The unchanged line takes the new side; the span crossing lines is split per line.
        #expect(spans[0] == [PickyReviewSyntaxSpan(range: NSRange(location: 4, length: 5), token: .comment)])
        #expect(spans[2] == [
            PickyReviewSyntaxSpan(range: NSRange(location: 0, length: 3), token: .comment),
            PickyReviewSyntaxSpan(range: NSRange(location: 0, length: 3), token: .keyword),
        ])
        #expect(spans[1]?.last == PickyReviewSyntaxSpan(range: NSRange(location: 0, length: 3), token: .keyword))
    }

    @MainActor @Test func colorsArriveAsynchronouslyAndAreReusedForUnchangedContent() async {
        let service = PickyReviewSyntaxService()
        let hunk = PickyReviewHunk(header: "@@ -0,0 +1 @@", lines: [
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "let answer = 42"),
        ])
        let expectedKey = PickyReviewSyntaxService.hunkKey(hunk, language: .swift)

        let readyKey = await withCheckedContinuation { continuation in
            service.onHunkReady = { key in
                service.onHunkReady = nil
                continuation.resume(returning: key)
            }
            #expect(service.hunkSpans(hunk, language: .swift) == nil)
        }

        #expect(readyKey == expectedKey)
        // A reload builds a new hunk value with the same content: no new work.
        let reloaded = PickyReviewHunk(header: hunk.header, lines: hunk.lines)
        let spans = service.hunkSpans(reloaded, language: .swift)
        #expect(spans?[0]?.contains { $0.token == .keyword } == true)
        #expect(spans?[0]?.contains { $0.token == .constant } == true)
    }

    /// The color drawn on a fragment's first character: the last span that
    /// contains it, since nested spans are drawn after their parents.
    private static func token(covering fragment: String, in text: String, spans: [PickyReviewSyntaxSpan]) -> PickyReviewSyntaxToken? {
        let range = (text as NSString).range(of: fragment)
        guard range.location != NSNotFound else { return nil }
        return spans.last { NSLocationInRange(range.location, $0.range) }?.token
    }
}
