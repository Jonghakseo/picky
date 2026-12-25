// Records what Picky's Swift theme code makes of each document in contracts/ui-theme/theme-documents.json. The other two uses: Answers.swift.
// Compiled with the theme sources by scripts/ui-theme-fixture/run.sh; not part of the app.

import Foundation

struct Fixture: Decodable {
    struct Case: Decodable {
        let name: String
        let document: JSONValue
    }
    let description: String
    let cases: [Case]
}

func hex8(_ color: PickyThemeRGBA) -> String {
    let hex = color.hex
    return hex.count == 7 ? hex + "FF" : hex
}

func object(_ image: PickyThemeImageSource) -> [String: String] {
    var fields = ["rendering": image.rendering.rawValue]
    fields["file"] = image.file
    fields["symbol"] = image.symbol
    return fields
}

if CommandLine.arguments[1] == "--answers" {
    try recordAnswers(CommandLine.arguments[2])
    exit(0)
}
if CommandLine.arguments[1] == "--table" {
    try writeTable()
    exit(0)
}

let path = CommandLine.arguments[1]
let data = try Data(contentsOf: URL(fileURLWithPath: path))
let fixture = try JSONDecoder().decode(Fixture.self, from: data)
let root = try JSONSerialization.jsonObject(with: data) as! [String: Any]
let documents = (root["cases"] as! [[String: Any]]).map { $0["document"]! }

var cases: [[String: Any]] = []
for (item, document) in zip(fixture.cases, documents) {
    // Throws, and so fails the recording, for a document Picky would refuse: a page never gets one.
    let result = try PickyThemeValidator.validate(item.document)
    var changed: [String: [String: String]] = [:]
    for (appearance, dark) in [("light", false), ("dark", true)] {
        let tokens = PickyColorToken.allCases.filter { result.palette.changes($0, dark: dark) }
        changed[appearance] = Dictionary(uniqueKeysWithValues: tokens.map { ($0.key, hex8(result.palette.color($0, dark: dark))) })
    }
    var images: [String: [String: String]] = [:]
    for slot in PickyImageSlot.allCases {
        // The lookup of `PickyThemeStore.image(_:)`, without the files it loads.
        if let image = result.document.images[slot.key] ?? slot.fallback.flatMap({ result.document.images[$0.key] }) {
            images[slot.key] = object(image)
        }
    }
    cases.append(["name": item.name, "document": document, "swift": ["changedColors": changed, "images": images]])
}

let output: [String: Any] = ["description": fixture.description, "cases": cases]
let text = try JSONSerialization.data(withJSONObject: output, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
FileHandle.standardOutput.write(text)
FileHandle.standardOutput.write(Data("\n".utf8))
