import Foundation

/// Normalization of the persisted lists. The Host keeps the lists and applies every change to them
/// (docs/multi-platform-plan.md step 2e); `settings.json` holds a copy that is normalized when it is read.
extension PickySettings {
    static func normalizedRecentPickleCwd(_ cwd: String) -> String? {
        let trimmed = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return (NSString(string: trimmed).expandingTildeInPath as NSString).standardizingPath
    }

    static func normalizedPinnedPickleCwds(_ cwds: [String]) -> [String] {
        var normalized: [String] = []
        for cwd in cwds {
            guard let path = normalizedRecentPickleCwd(cwd), !normalized.contains(path) else { continue }
            normalized.append(path)
        }
        return normalized
    }

    static func normalizedRecentPickleCwds(_ cwds: [String], excluding pinnedCwds: [String] = []) -> [String] {
        let pinned = Set(normalizedPinnedPickleCwds(pinnedCwds))
        var normalized: [String] = []
        for cwd in cwds {
            guard let path = normalizedRecentPickleCwd(cwd), !pinned.contains(path), !normalized.contains(path) else { continue }
            normalized.append(path)
            if normalized.count == maxStoredRecentPickleCwds { break }
        }
        return normalized
    }
}
