//
//  PickyHubGuideCatalog.swift
//  Picky
//
//  Guides and product updates ship inside the app bundle: `hub-guides.json`
//  plus the PNG/GIF files it names under `Picky/Resources/HubGuides/`.
//  `tools/hub-guides/render-hub-guides.sh` renders both from production
//  SwiftUI components, so refreshing the feed is an app update. The
//  dashboard carousel and the Guides page read the same newest-first list.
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

    /// Entries without steps have nothing to show and are dropped.
    static func decode(_ data: Data) -> [PickyHubGuideEntry] {
        guard let entries = try? JSONDecoder().decode([PickyHubGuideEntry].self, from: data) else { return [] }
        return entries
            .filter { !$0.steps.isEmpty }
            .sorted { lhs, rhs in
                if lhs.publishedOn != rhs.publishedOn { return lhs.publishedOn > rhs.publishedOn }
                return lhs.id < rhs.id
            }
    }

    /// Resource folders are flattened into `Contents/Resources`, so media is
    /// looked up by its file name alone.
    static func mediaURL(named name: String, bundle: Bundle = .main) -> URL? {
        let file = name as NSString
        guard !file.pathExtension.isEmpty else { return nil }
        return bundle.url(forResource: file.deletingPathExtension, withExtension: file.pathExtension)
    }
}
