//
//  PickyPluginLanguageEditions.swift
//  Picky
//
//  Which edition the catalog offers of a plugin that is published once per language.
//

import Foundation

/// Editions of one plugin carry the same tool and skill names, so two of them installed together are duplicates.
/// The catalog offers the edition written in the user's language. Once the user has an edition, the catalog offers
/// no other, so changing Picky's language later does not bring the plugin back as something to install.
enum PickyPluginLanguageEditions {
    /// Offered when no edition is written in the user's language.
    static let fallbackLanguageCode = "en"

    /// IDs of the editions the catalog does not offer.
    static func hiddenIDs(among items: [PickyHubPluginItem], preferredLanguageCode: String?) -> Set<String> {
        var families: [String: [PickyHubPluginItem]] = [:]
        for item in items {
            guard let edition = item.plugin.languageEdition else { continue }
            families[edition.family, default: []].append(item)
        }
        var hidden: Set<String> = []
        for editions in families.values {
            let kept = keptIDs(of: editions, preferredLanguageCode: preferredLanguageCode)
            hidden.formUnion(editions.map(\.id).filter { !kept.contains($0) })
        }
        return hidden
    }

    /// The user's editions when they have any: installed, in the middle of a change, or showing a failed one.
    /// Otherwise the edition in the user's language, else the fallback language, else the first one listed.
    private static func keptIDs(of editions: [PickyHubPluginItem], preferredLanguageCode: String?) -> Set<String> {
        let owned = editions.filter { $0.isInstalled || $0.isBusy || $0.errorMessage != nil }
        if !owned.isEmpty { return Set(owned.map(\.id)) }
        let offered = edition(in: editions, languageCode: preferredLanguageCode)
            ?? edition(in: editions, languageCode: fallbackLanguageCode)
            ?? editions.first
        return Set([offered?.id].compactMap { $0 })
    }

    private static func edition(in editions: [PickyHubPluginItem], languageCode: String?) -> PickyHubPluginItem? {
        guard let languageCode else { return nil }
        return editions.first { $0.plugin.languageEdition?.languageCode == languageCode }
    }
}
