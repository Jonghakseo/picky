//
//  AppBundleConfiguration.swift
//  Picky
//
//  Shared helper for reading runtime configuration from the built app bundle.
//

import Foundation

enum AppBundleConfiguration {
    static var appVersionDisplay: String? {
        formatAppVersion(
            appName: stringValue(forKey: "CFBundleName") ?? "Picky",
            version: stringValue(forKey: "CFBundleShortVersionString"),
            build: stringValue(forKey: "CFBundleVersion")
        )
    }

    static func formatAppVersion(appName: String, version: String?, build: String?) -> String? {
        guard let version, !version.isEmpty else { return nil }
        guard let build, !build.isEmpty else { return "\(appName) \(version)" }
        return "\(appName) \(version) (\(build))"
    }

    static func stringValue(forKey key: String) -> String? {
        if let value = Bundle.main.object(forInfoDictionaryKey: key) as? String {
            let trimmedValue = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmedValue.isEmpty {
                return trimmedValue
            }
        }

        guard let resourceInfoPath = Bundle.main.path(forResource: "Info", ofType: "plist"),
              let resourceInfo = NSDictionary(contentsOfFile: resourceInfoPath),
              let value = resourceInfo[key] as? String else {
            return nil
        }

        let trimmedValue = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmedValue.isEmpty ? nil : trimmedValue
    }

    /// Release channel from `PickyBuildInfo.json` (`stable` / `beta` / `alpha`).
    /// Local dev builds without the bundled JSON file fall back to `alpha`,
    /// which intentionally disables Sparkle updates so unsigned local runs do
    /// not try to swap themselves with a notarized release from dl.picky.day.
    static var releaseChannel: String {
        guard let buildInfoPath = Bundle.main.path(forResource: "PickyBuildInfo", ofType: "json"),
              let data = try? Data(contentsOf: URL(fileURLWithPath: buildInfoPath)),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let value = json["releaseChannel"] as? String else {
            return "alpha"
        }
        return value.lowercased()
    }

    /// Build label from `PickyBuildInfo.json` (e.g. `beta.123-abc1234-...`).
    /// `nil` when the bundled JSON file is absent (Xcode IDE dev builds).
    static var buildLabel: String? {
        guard let buildInfoPath = Bundle.main.path(forResource: "PickyBuildInfo", ofType: "json"),
              let data = try? Data(contentsOf: URL(fileURLWithPath: buildInfoPath)),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let value = json["buildLabel"] as? String else {
            return nil
        }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
