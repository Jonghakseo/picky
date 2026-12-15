import Foundation

extension PickySkillInstaller {
    /// Only optional, already installed Picky skills participate. The subagent feature
    /// separately owns the decision to install its missing skills.
    static func updateInstalledSkills(
        build: String, bundleResourceURL: URL?, homeURL: URL, defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults
    ) -> [String] {
        guard !build.isEmpty, let bundleResourceURL else { return [] }
        let directory = targetURL(for: "picky-cli", homeURL: homeURL).deletingLastPathComponent()
        let key = "Picky.skillUpdates.\(directory.path)"
        guard defaults.string(forKey: key) != build else { return [] }
        var changed: [String] = []
        var failed = false
        for name in bundledSkills {
            guard status(named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL) == .outdated else { continue }
            if let revision = modifiedRevision(named: name, bundleResourceURL: bundleResourceURL, homeURL: homeURL) {
                if revision.fingerprint == nil { failed = true }
                continue
            }
            switch install(named: name, updateOnly: true, bundleResourceURL: bundleResourceURL, homeURL: homeURL) {
            case .success: changed.append(name)
            case .failure(let error):
                failed = true
                print("Picky skill update skipped: \(error.localizedDescription)")
            }
        }
        if !failed { defaults.set(build, forKey: key) }
        return changed
    }
}
