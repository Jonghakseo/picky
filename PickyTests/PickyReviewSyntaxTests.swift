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
            ("tsconfig.base.jsonc", .json),
            ("web/index.html", .html),
            ("web/app.css", .css),
            ("web/theme.scss", .scss),
            (".github/workflows/ci.yml", .yaml),
            ("deploy/values.yaml", .yaml),
            ("scripts/report.py", .python),
            ("cmd/server/main.go", .go),
            ("README.md", .markdown),
            ("docs/guide.mdx", .markdown),
            ("pyproject.toml", .toml),
            ("Cargo.lock", .toml),
            ("Dockerfile", .dockerfile),
            ("docker/Dockerfile.dev", .dockerfile),
            ("infra/main.tf", .hcl),
            ("infra/prod.tfvars", .hcl),
            ("infra/main.tofu", .hcl),
            ("db/migrations/001_init.sql", .sql),
            ("src/lib.rs", .rust),
            ("app/src/Main.java", .java),
            ("native/buffer.c", .c),
            ("native/buffer.h", .objc),
            ("ios/AppDelegate.m", .objc),
            ("web/App.vue", .vue),
            ("app/build.gradle.kts", .kotlin),
            ("app/src/Main.kt", .kotlin),
            ("lib/tasks.rb", .ruby),
            ("ios/Podfile", .ruby),
            ("fastlane/Fastfile", .ruby),
            ("native/engine.cpp", .cpp),
            ("native/engine.cc", .cpp),
            ("native/engine.hpp", .cpp),
            ("App/Program.cs", .csharp),
            ("public/index.php", .php),
            ("nvim/init.lua", .lua),
            ("pom.xml", .xml),
            ("Picky/Info.plist", .xml),
            ("App/Base.lproj/Main.storyboard", .xml),
            ("App/Cell.xib", .xml),
            ("web/icon.svg", .xml),
            ("schema/order.xsd", .xml),
            ("xsl/report.xslt", .xml),
            ("App/App.csproj", .xml),
            ("Directory.Build.props", .xml),
            ("build/Package.targets", .xml),
            ("App/Strings.resx", .xml),
            ("App/MainWindow.xaml", .xml),
            ("App/Web.config", .xml),
            ("App.xcodeproj/xcshareddata/xcschemes/App.xcscheme", .xml),
            ("App/App.entitlements", .xml),
            ("App/PrivacyInfo.xcprivacy", .xml),
            ("App/en.lproj/Localizable.stringsdict", .xml),
            ("Localizations/ko.xliff", .xml),
            ("tools/settings.config", nil),
            ("Makefile", nil),
            ("notes.txt", nil),
        ]
        for (path, expected) in cases {
            #expect(PickyReviewSyntaxLanguage.language(forPath: path) == expected, "\(path)")
        }
    }

    /// Runs the real bundled grammars and queries inside the app. A query that
    /// no longer compiles against its grammar returns no colors and fails here.
    @Test func everyBundledLanguageColorsCodeInsideTheApp() {
        let samples: [(PickyReviewSyntaxLanguage, String, [(String, PickyReviewSyntaxToken?)])] = [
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
            (.html, "<!-- note -->\n<div class=\"box\">hi</div>", [
                ("<!-- note -->", .comment), ("div", .tag), ("class", .constant), ("box", .string),
            ]),
            (.css, "/* note */\na:hover { color: #fff; margin: 4px; }\n@media screen { }", [
                ("/* note */", .comment), ("a:", .tag), ("color", .constant), ("4", .constant), ("@media", .keyword),
            ]),
            (.scss, "$size: 4px;\n@mixin pad($v) { padding: $v; }\n.box { @include pad(2px); }", [
                ("@mixin", .keyword), ("padding", .constant), ("@include", .keyword), ("pad(2px)", .function),
            ]),
            (.yaml, "# note\nname: picky\ncount: 3\nenabled: true", [
                ("# note", .comment), ("name", .constant), ("picky", .string), ("3", .constant), ("true", .constant),
            ]),
            (.python, "# note\nimport os\ndef run(x: int) -> str:\n    return \"hi\"", [
                ("# note", .comment), ("import", .keyword), ("run", .function), ("int", .type), ("\"hi\"", .string),
            ]),
            (.go, "// note\npackage main\nfunc run(x int) string { return \"hi\" }", [
                ("// note", .comment), ("package", .keyword), ("int", .type), ("\"hi\"", .string),
            ]),
            (.markdown, "# Title\n\nSome `code` and a [link](https://picky.day).", [
                ("Title", .keyword), ("`code`", .string), ("link", .function), ("https://picky.day", .constant),
            ]),
            (.toml, "# note\n[package]\nname = \"picky\"\nversion = 3", [
                ("# note", .comment), ("name", .constant), ("\"picky\"", .string), ("3", .constant),
            ]),
            (.dockerfile, "# note\nFROM node:22 AS build\nRUN npm ci", [
                ("# note", .comment), ("FROM", .keyword), ("AS", .keyword), ("RUN", .keyword),
            ]),
            (.hcl, "# note\nresource \"aws_instance\" \"web\" {\n  count = 2\n  name = upper(\"web\")\n}", [
                ("# note", .comment), ("resource", .keyword), ("aws_instance", .string), ("count", .constant), ("upper", .function),
            ]),
            (.sql, "-- note\nSELECT id FROM users WHERE name = 'kim' AND age > 30 AND rate < 0.5;", [
                ("-- note", .comment), ("SELECT", .keyword), ("FROM", .keyword), ("'kim'", .string), ("30", .constant), ("0.5", .constant),
            ]),
            (.rust, "// note\nuse std::fmt;\nfn run(a: i32) -> String { format!(\"{}\", 42) }", [
                ("// note", .comment), ("use", .keyword), ("run", .function), ("i32", .type), ("\"{}\"", .string), ("42", .constant),
            ]),
            (.java, "// note\npublic class A { private int x = 42; String run() { return \"hi\"; } }", [
                ("// note", .comment), ("public", .keyword), ("int", .type), ("42", .constant), ("run", .function), ("\"hi\"", .string),
            ]),
            (.c, "// note\n#include <stdio.h>\nint main(void) { printf(\"hi\"); return 0; }", [
                ("// note", .comment), ("#include", .keyword), ("int", .type), ("main", .function), ("\"hi\"", .string),
            ]),
            (.objc, "#import <Foundation/Foundation.h>\n@interface A : NSObject\n@end\nNSString *s = @\"hi\";", [
                ("#import", .keyword), ("@interface", .keyword), ("NSString", .type), ("@\"hi\"", .string),
            ]),
            (.kotlin, "// note\nclass A(val x: Int) { fun run(): String { return x.toString() } }", [
                ("// note", .comment), ("class", .keyword), ("Int", .type), ("run", .function), ("return", .keyword),
                // The upstream query colors the whole return expression and constructor; only their keywords and types keep a color.
                ("x.toString", nil), ("(val", nil),
            ]),
            (.ruby, "# note\nrequire \"json\"\nclass A\n  def run(x)\n    nil\n  end\nend", [
                ("# note", .comment), ("class", .keyword), ("run", .function), ("\"json\"", .string), ("nil", .constant),
            ]),
            // The C query colors the C part of C++, as tree-sitter-cpp's own config layers it.
            (.cpp, "// note\n#include <memory>\nclass Box { public: int size() const { return 42; } };\nauto b = std::make_unique<Box>();\nBox* p = nullptr;", [
                ("// note", .comment), ("#include", .keyword), ("class", .keyword), ("public", .keyword), ("int", .type),
                ("size", .function), ("42", .constant), ("make_unique", .function), ("nullptr", .constant),
            ]),
            (.csharp, "// note\nusing System;\npublic class A { private int x = 42; public string Run() { return \"hi\"; } }", [
                ("// note", .comment), ("using", .keyword), ("public", .keyword), ("int", .type), ("42", .constant),
                ("Run", .function), ("\"hi\"", .string),
            ]),
            (.php, "<?php\n// note\nfunction run($x) { return \"hi\" . 42; }", [
                ("<?php", .tag), ("// note", .comment), ("function", .keyword), ("run", .function),
                ("\"hi\"", .string), ("42", .constant),
            ]),
            (.lua, "-- note\nlocal t = { size = 42 }\nfunction t.run(x) return \"hi\" end\nprint(nil)", [
                ("-- note", .comment), ("local", .keyword), ("42", .constant), ("run", .function), ("return", .keyword),
                ("\"hi\"", .string), ("print", .function), ("nil", .constant),
                // Table braces stay in the text color, not the type color.
                ("{ size", nil),
            ]),
            (.xml, "<?xml version=\"1.0\"?>\n<!-- note -->\n<dict id=\"main\"><key>Name</key><string>A &amp; B</string></dict>", [
                ("xml", .keyword), ("<!-- note -->", .comment), ("dict", .tag), ("id", .constant), ("\"main\"", .string),
                ("key", .tag), ("&amp;", .constant),
                // Element text stays in the text color.
                ("Name", nil),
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

    /// Files that crashed or broke an earlier pinned grammar: deep block
    /// nesting overflowed the markdown scanner's state (crash), a heredoc word
    /// over 255 characters made the ruby scanner swallow the rest of the file,
    /// and a double-quoted YAML string continued on unindented lines was an
    /// error.
    @Test func filesThatBrokeEarlierGrammarVersionsStillColor() {
        let deepQuote = String(repeating: "> ", count: 300) + "deep\n\n# Title\n"
        let word = String(repeating: "A", count: 300)
        let longHeredoc = "x = <<~\(word)\n  content\n\(word)\ndef run\nend\n"
        let samples: [(PickyReviewSyntaxLanguage, String, [(String, PickyReviewSyntaxToken?)])] = [
            (.markdown, deepQuote, [("Title", .keyword)]),
            (.ruby, longHeredoc, [("content", .string), ("def", .keyword), ("run", .function)]),
            (.yaml, "root: \"a\\\nb\\\nc\"\nnext: 3\n", [("\"a", .string), ("next", .constant), ("3", .constant)]),
        ]
        let engine = PickyReviewSyntaxEngine.shared
        for (language, text, expectations) in samples {
            let spans = engine.queue.sync { engine.highlight(text, language: language) }
            for (fragment, token) in expectations {
                #expect(Self.token(covering: fragment, in: text, spans: spans) == token, "\(language): \(fragment)")
            }
        }
    }

    /// Code embedded in another language takes its own grammar's colors, in
    /// place of the host's colors over that range.
    @Test func embeddedCodeIsColoredByItsOwnGrammar() {
        let samples: [(PickyReviewSyntaxLanguage, String, [(String, PickyReviewSyntaxToken?)])] = [
            // A fenced block keeps the code color only on its fences.
            (.markdown, "Intro\n\n```ts\nconst a: number = 1;\n```\n\n```unknown\nplain words\n```\n", [
                ("```ts", .string), ("const", .keyword), ("number", .type), ("1;", .constant), ("a:", nil),
                // A language Picky cannot color stays in the code color.
                ("plain words", .string),
            ]),
            (.html, "<script>const a = 1;</script><style>.x { color: red; }</style>", [
                ("const", .keyword), ("1;", .constant), ("color", .constant),
            ]),
            // The HTML between PHP blocks is parsed as one document, so tags
            // closed after a block still match the tags opened before it.
            (.php, "<ul class=\"list\">\n<?php foreach ($items as $item): ?>\n  <li><?= $item ?></li>\n<?php endforeach; ?>\n</ul>", [
                ("ul", .tag), ("class", .constant), ("list", .string), ("foreach", .keyword),
                ("li>", .tag), ("li>\n<?php", .tag), ("ul>", .tag),
            ]),
            // A hunk from the middle of a PHP file has no `<?php` line. It is
            // still PHP, and a tag inside a string stays a string.
            (.php, "    function run($x) {\n        return '<div class=\"a\">' . 42; // note\n    }", [
                ("function", .keyword), ("run", .function), ("'<div", .string), ("42", .constant), ("// note", .comment),
            ]),
            // A hunk that starts inside a PHP block and leaves it.
            (.php, "    return $total;\n?>\n<p class=\"sum\">Done</p>", [
                ("return", .keyword), ("?>", .tag), ("p class", .tag), ("class", .constant),
            ]),
            // A template hunk with no PHP in it stays HTML.
            (.php, "  <li class=\"item\">Done</li>", [("li", .tag), ("class", .constant), ("Done", nil)]),
            (.vue, "<template><p :title=\"count + 1\">{{ total }}</p></template>\n<script setup lang=\"ts\">\nconst count: number = 1\n</script>", [
                ("1\"", .constant), ("const", .keyword), ("number", .type),
            ]),
            // XML doc comments color their tags and attributes over the
            // comment color; the prose and the `///` markers keep it.
            (.csharp, "class A {\n    /// <summary>\n    /// Adds <paramref name=\"a\"/> to the total.\n    /// </summary>\n    public int Add(int a) => a;\n}", [
                ("summary>\n", .tag), ("paramref", .tag), ("name=", .constant), ("\"a\"/>", .string), ("summary>\n    public", .tag),
                ("/// <summary>", .comment), ("Adds", .comment), ("to the total", .comment), ("public", .keyword),
            ]),
            // A string after a `// lang=json` comment is JSON; a regex keeps
            // the string color, since Picky carries no regex grammar.
            (.csharp, "class A {\n    // lang=json\n    string p = \"\"\"{ \"name\": 1 }\"\"\";\n    bool ok = Regex.IsMatch(s, @\"^\\d+$\");\n}", [
                ("\"name\"", .constant), ("1 }", .constant), ("^\\d", .string),
            ]),
            // A raw string whose delimiter names a language takes its colors.
            (.cpp, "auto q = R\"sql(SELECT id FROM users WHERE age > 30)sql\";\nauto p = R\"(SELECT plain)\";", [
                ("SELECT id", .keyword), ("FROM", .keyword), ("30", .constant), ("SELECT plain", .string),
            ]),
            // C declarations handed to LuaJIT's FFI are C.
            (.lua, "local ffi = require(\"ffi\")\nffi.cdef[[\n  int printf(const char *fmt, ...);\n]]\nlocal n = string.match(s, \"^%d+\")", [
                ("int", .type), ("const", .keyword), ("\"^%d+\"", .string),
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

    /// A binary property list with no NUL byte early on reaches the review
    /// window as text. Its strings can hold tags, which stay uncolored.
    @Test func binaryPropertyListTextStaysPlain() {
        let text = "bplist00\u{D4}\u{01}\u{02}_\u{10}\u{2E}<dict><key>Name</key><string>A</string></dict>\u{FFFD}\u{08}"
        let engine = PickyReviewSyntaxEngine.shared
        #expect(engine.queue.sync { engine.highlight(text, language: .xml) }.isEmpty)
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
