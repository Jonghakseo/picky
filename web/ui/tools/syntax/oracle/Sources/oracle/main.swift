// oracle <language>=<file> ... : one JSON line per file, {"file", "language", "length", "ms", "spans": [[location, length, token], ...]}.
import Foundation
import PickySyntax

let names: [PickySyntaxToken: String] = [
    .keyword: "keyword", .string: "string", .comment: "comment", .constant: "constant", .type: "type", .function: "function", .tag: "tag",
]
let highlighter = PickySyntaxHighlighter()
guard highlighter.isAvailable else { fatalError("the highlight queries were not found beside the executable") }

for argument in CommandLine.arguments.dropFirst() {
    let parts = argument.split(separator: "=", maxSplits: 1).map(String.init)
    guard parts.count == 2, let language = PickySyntaxLanguage(rawValue: parts[0]) else { fatalError("not <language>=<file>: \(argument)") }
    let text = try String(contentsOf: URL(fileURLWithPath: parts[1]), encoding: .utf8)
    // The first call compiles the grammar's query; the second one is what a file costs.
    _ = highlighter.highlight(text, language: language)
    let start = ContinuousClock.now
    let spans = highlighter.highlight(text, language: language)
    let elapsed = start.duration(to: .now).components
    let line: [String: Any] = [
        "file": parts[1], "language": parts[0], "length": (text as NSString).length,
        "ms": Double(elapsed.seconds) * 1_000 + Double(elapsed.attoseconds) / 1e15,
        "spans": spans.map { [$0.location, $0.length, names[$0.token]!] as [Any] },
    ]
    let data = try JSONSerialization.data(withJSONObject: line, options: [.sortedKeys, .withoutEscapingSlashes])
    print(String(decoding: data, as: UTF8.self))
}
