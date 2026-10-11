//
//  PickyHubGuideCatalogTests.swift
//  PickyTests
//

import AppKit
import Foundation
import Testing
@testable import Picky

struct PickyHubGuideCatalogTests {
    /// Without a level an entry is an update unless `kind` says otherwise.
    private static func entry(_ id: String, date: String, kind: String = "update", steps: String = #"[{"media":{"en":"a-en.png","ko":"a-ko.png"},"caption":{"en":"Caption","ko":"설명"}}]"#) -> String {
        #"{"id":"\#(id)","kind":"\#(kind)","title":{"en":"Title \#(id)","ko":"제목 \#(id)"},"summary":{"en":"Summary","ko":"요약"},"publishedOn":"\#(date)","steps":\#(steps)}"#
    }

    @Test func decodesAndSortsGuidesNewestFirstWithStableIDs() {
        let data = Data("[\(Self.entry("later", date: "2026-08-20")),\(Self.entry("same-date-b", date: "2026-08-13")),\(Self.entry("same-date-a", date: "2026-08-13"))]".utf8)

        let entries = PickyHubGuideCatalog.decode(data)

        #expect(entries.map(\.id) == ["later", "same-date-a", "same-date-b"])
        #expect(entries.first?.title.resolved(for: Locale(identifier: "ko_KR")) == "제목 later")
        #expect(entries.first?.title.resolved(for: Locale(identifier: "en_US")) == "Title later")
        #expect(entries.first?.coverMediaName(for: Locale(identifier: "ko_KR")) == "a-ko.png")
        #expect(entries.first?.coverMediaName(for: Locale(identifier: "en_US")) == "a-en.png")
    }

    /// Updates lead, newest first; guides follow by level and keep their
    /// catalog order inside a level, so a level reads as a sequence.
    @Test func updatesLeadAndGuidesFollowLevelThenCatalogOrder() {
        func leveled(_ id: String, _ level: String, date: String = "2026-01-01") -> String {
            Self.entry(id, date: date, kind: "guide").replacingOccurrences(of: #""kind":"guide","#, with: #""kind":"guide","level":"\#(level)","#)
        }
        let json = [
            leveled("adv", "advanced"),
            leveled("start-b", "starter", date: "2026-09-01"),
            Self.entry("old-update", date: "2026-02-01"),
            leveled("start-a", "starter"),
            leveled("mid", "intermediate"),
            Self.entry("new-update", date: "2026-03-01"),
            leveled("basic", "beginner"),
            Self.entry("no-level", date: "2026-12-01", kind: "guide"),
            Self.entry("leveled-update", date: "2026-01-15")
                .replacingOccurrences(of: #""kind":"update","#, with: #""kind":"update","level":"starter","#),
        ].joined(separator: ",")

        let entries = PickyHubGuideCatalog.decode(Data("[\(json)]".utf8))

        // Kind decides update vs guide: a guide without a level is not an update,
        // and an update with a level still leads.
        #expect(entries.map(\.id) == ["new-update", "old-update", "leveled-update", "start-b", "start-a", "basic", "mid", "adv", "no-level"])
        #expect(entries.first { $0.id == "adv" }?.level == .advanced)
    }

    @Test func entriesWithoutStepsAreDropped() {
        let data = Data("[\(Self.entry("empty", date: "2026-08-20", steps: "[]")),\(Self.entry("full", date: "2026-08-13"))]".utf8)

        #expect(PickyHubGuideCatalog.decode(data).map(\.id) == ["full"])
    }

    @Test func malformedCatalogDataProducesAnEmptyFeed() {
        #expect(PickyHubGuideCatalog.decode(Data("not json".utf8)).isEmpty)
    }

    /// The shipped feed must decode in full, and every image it names must be
    /// in the app bundle for both languages. A typo here would otherwise ship
    /// as a silently empty feed or a gray placeholder.
    @Test func shippedCatalogDecodesAndEveryMediaFileIsBundled() throws {
        let url = try #require(Bundle.main.url(forResource: "hub-guides", withExtension: "json"))
        let raw = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [Any])
        let entries = PickyHubGuideCatalog.load()

        #expect(entries.count == raw.count)
        #expect(Set(entries.map(\.id)).count == entries.count)
        for entry in entries {
            for step in entry.steps {
                for name in [step.media.en, step.media.ko] {
                    let mediaURL = PickyHubGuideCatalog.mediaURL(named: name)
                    #expect(mediaURL != nil, "\(entry.id): missing bundled media \(name)")
                    if let mediaURL {
                        #expect(NSImage(contentsOf: mediaURL) != nil, "\(entry.id): unreadable media \(name)")
                    }
                }
            }
        }
    }
}
