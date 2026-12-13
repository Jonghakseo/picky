//
//  PickyHubConnectorStatusCache.swift
//  Picky
//
//  The last connector list this Mac received, so Hub > Integrations draws the
//  service cards at once and refreshes them quietly (stale-while-revalidate).
//  The daemon stays the source of truth: every page open asks it again and the
//  answer replaces what this cache showed.
//

import Foundation

struct PickyHubConnectorStatusCache {
    var load: () -> [PickyConnectorStatus]?
    var save: ([PickyConnectorStatus]) -> Void

    static let userDefaultsKey = "PickyHubConnectorStatusCache"

    static var userDefaults: PickyHubConnectorStatusCache { userDefaults(PickyRuntimeEnvironment.userDefaults) }

    static func userDefaults(_ defaults: UserDefaults) -> PickyHubConnectorStatusCache {
        PickyHubConnectorStatusCache(
            load: {
                guard let data = defaults.data(forKey: userDefaultsKey) else { return nil }
                return try? JSONDecoder().decode([PickyConnectorStatus].self, from: data)
            },
            save: { statuses in
                guard let data = try? JSONEncoder().encode(statuses) else { return }
                defaults.set(data, forKey: userDefaultsKey)
            }
        )
    }
}
