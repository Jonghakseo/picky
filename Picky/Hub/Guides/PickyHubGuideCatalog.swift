//
//  PickyHubGuideCatalog.swift
//  Picky
//
//  Guides and product updates ship inside the app bundle: `hub-guides.json`
//  plus the PNG/GIF files it names under `Picky/Resources/HubGuides/`.
//  `tools/hub-guides/catalog.py` compiles docs/guides/{ko,en} Markdown into
//  the catalog; render-hub-guides.sh renders media from production SwiftUI.
//  Both surfaces read this bundled feed; refreshing it takes an app update.
//

import Foundation

struct PickyHubGuideEntry: Codable, Identifiable, Equatable {
    enum Kind: String, Codable {
        case guide
        case update

        var titleKey: String {
            switch self {
            case .guide: "hub.guides.kind.guide"
            case .update: "hub.guides.kind.update"
            }
        }
    }

    /// Difficulty for guides; updates have none.
    enum Level: String, Codable, CaseIterable {
        case starter
        case beginner
        case intermediate
        case advanced

        var titleKey: String { "hub.guides.level.\(rawValue)" }
    }

    struct LocalizedText: Codable, Equatable {
        let en: String
        let ko: String

        /// Picks the catalog language that matches the app locale.
        func resolved(for locale: Locale) -> String {
            locale.language.languageCode?.identifier == "ko" ? ko : en
        }
    }

    /// One screen of a guide: a still or animated image and the text under it.
    struct Step: Codable, Equatable {
        /// Bundle resource file names (`.png` or `.gif`) per language.
        let media: LocalizedText
        let caption: LocalizedText
    }

    let id: String
    let kind: Kind
    let title: LocalizedText
    let summary: LocalizedText
    var level: Level? = nil
    /// `yyyy-MM-dd`.
    let publishedOn: String
    let steps: [Step]

    var publishedDate: Date? { PickyHubGuideCatalog.dayFormatter.date(from: publishedOn) }
}

enum PickyHubGuideCatalog {
    static let dayFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    /// Newest first. Missing or malformed bundle data yields an empty feed so
    /// the pages render their empty state instead of failing.
    static func load(bundle: Bundle = .main) -> [PickyHubGuideEntry] {
        guard let url = bundle.url(forResource: "hub-guides", withExtension: "json"),
              let data = try? Data(contentsOf: url) else {
            return []
        }
        return decode(data)
    }

    /// Entries without steps have nothing to show and are dropped. Updates
    /// come first, newest first; guides follow from starter to advanced (a
    /// guide without a level last) in catalog order, so a level reads as a
    /// sequence.
    static func decode(_ data: Data) -> [PickyHubGuideEntry] {
        guard let entries = try? JSONDecoder().decode([PickyHubGuideEntry].self, from: data) else { return [] }
        let levels = PickyHubGuideEntry.Level.allCases
        func rank(_ entry: PickyHubGuideEntry) -> Int {
            guard entry.kind == .guide else { return -1 }
            return entry.level.flatMap { levels.firstIndex(of: $0) } ?? levels.count
        }
        return entries
            .filter { !$0.steps.isEmpty }
            .enumerated()
            .sorted { lhs, rhs in
                let left = rank(lhs.element), right = rank(rhs.element)
                if left != right { return left < right }
                if left == -1 {
                    if lhs.element.publishedOn != rhs.element.publishedOn {
                        return lhs.element.publishedOn > rhs.element.publishedOn
                    }
                    return lhs.element.id < rhs.element.id
                }
                return lhs.offset < rhs.offset
            }
            .map(\.element)
    }

    /// Resource folders are flattened into `Contents/Resources`, so media is
    /// looked up by its file name alone.
    static func mediaURL(named name: String, bundle: Bundle = .main) -> URL? {
        let file = name as NSString
        guard !file.pathExtension.isEmpty else { return nil }
        return bundle.url(forResource: file.deletingPathExtension, withExtension: file.pathExtension)
    }
}
