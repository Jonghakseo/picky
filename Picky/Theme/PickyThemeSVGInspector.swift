//
//  PickyThemeSVGInspector.swift
//  Picky
//
//  What an SVG file of a theme may contain.
//

import Foundation

/// Reads an SVG as XML and names the first thing a theme's image may not have.
///
/// A theme's SVG may only use its own elements. Apple does not document what its SVG decoder does with a
/// reference to another file or address (on macOS 27.0 it requested none of the ones tried), so the file
/// is checked before the decoder sees it. The check runs on the parsed document, where a prefix, a
/// namespace, or a character reference cannot hide a name the way it can from a search of the text.
nonisolated final class PickyThemeSVGInspector: NSObject, XMLParserDelegate {
    private var refusal: String?
    private var styleDepth = 0
    /// The text of the `<style>` being read. The parser hands text over in pieces, so it is judged whole.
    private var styleText = ""

    /// The reason `data` is refused, as a sentence, or nil when it may be drawn.
    static func refusal(for data: Data) -> String? {
        guard let text = String(data: data, encoding: .utf8) else { return "Save the SVG as UTF-8." }
        // Entity declarations and external subsets live in the DOCTYPE, and no icon needs one.
        if text.range(of: "<!DOCTYPE", options: .caseInsensitive) != nil {
            return sentence("the DOCTYPE")
        }
        let inspector = PickyThemeSVGInspector()
        let parser = XMLParser(data: data)
        parser.delegate = inspector
        parser.shouldProcessNamespaces = true
        parser.shouldResolveExternalEntities = false
        let wellFormed = parser.parse()
        if let refusal = inspector.refusal { return refusal }
        return wellFormed ? nil : "The SVG is not well-formed XML."
    }

    private static func sentence(_ what: String) -> String {
        "An SVG in a theme may only use its own elements. Remove \(what)."
    }

    private func refuse(_ what: String, _ parser: XMLParser) {
        guard refusal == nil else { return }
        refusal = Self.sentence(what)
        parser.abortParsing()
    }

    /// What CSS text may not hold: anything loaded from elsewhere, and an escape that could spell one.
    private static func cssRefusal(_ css: String, isStyleSheet: Bool) -> String? {
        if css.range(of: #"url\((?!\s*["']?\s*#)"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return "a url() that is not url(#id)"
        }
        guard isStyleSheet else { return nil }
        if css.range(of: "@import", options: .caseInsensitive) != nil { return "an @import" }
        return css.contains("\\") ? "the backslash escape in its CSS" : nil
    }

    func parser(
        _ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName: String?,
        attributes: [String: String]
    ) {
        // With namespaces processed this is the local name: `<s:script>` is a script.
        let element = elementName.lowercased()
        if element == "script" || element == "foreignobject" { return refuse("the \(elementName) element", parser) }
        if element == "style" { styleDepth += 1 }
        // In name order, so a file with several problems is refused for the same one every time.
        for name in attributes.keys.sorted() {
            let value = attributes[name] ?? ""
            let qualified = name.lowercased()
            let local = qualified.split(separator: ":").last.map(String.init) ?? qualified
            if qualified == "xml:base" { return refuse("xml:base, which moves its references outside the file", parser) }
            if local.hasPrefix("on") { return refuse("the \(name) event handler", parser) }
            if local == "href" || local == "src", !value.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("#") {
                return refuse("the \(name) that points outside the file (only \"#id\" is allowed)", parser)
            }
            if let found = Self.cssRefusal(value, isStyleSheet: local == "style") { return refuse(found, parser) }
        }
    }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName: String?) {
        guard elementName.lowercased() == "style" else { return }
        styleDepth -= 1
        guard styleDepth == 0 else { return }
        if let found = Self.cssRefusal(styleText, isStyleSheet: true) { refuse(found, parser) }
        styleText = ""
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        if styleDepth > 0 { styleText += string }
    }

    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        if styleDepth > 0 { styleText += String(decoding: CDATABlock, as: UTF8.self) }
    }

    func parser(_ parser: XMLParser, foundProcessingInstructionWithTarget target: String, data: String?) {
        refuse("the <?\(target)?> instruction", parser)
    }
}
