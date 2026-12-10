//
//  PickyHostLifetime.swift
//  Picky
//
//  How the app runs the Host (docs/host-background-mode.md): as its own child that ends with the app (`appChild`, the
//  default), or as a Host that keeps running on its own and the app attaches to (`background`). Also the two values the
//  background mode needs before any process starts: the build id the app expects of a Host it may attach to, and the
//  Host's own token.
//

import Darwin
import Foundation
import Security

enum PickyHostLifetimeMode: String, Equatable {
    /// The app starts the Host as its child; the Host and its daemons end with the app.
    case appChild
    /// The Host runs on its own. The app attaches to it, starts it when none runs, and leaves it running when it quits.
    case background

    /// `PICKY_BACKGROUND_HOST=1` or `0` decides for one launch; otherwise the `backgroundHost.enabled` setting does, and only
    /// in a copy of Picky that may register the LaunchAgent (a development build stays in `appChild`, decision D6). The unit
    /// test host (which the VM UI gate also runs) always uses `appChild`, so no test leaves a Host running. A release whose
    /// agent macOS will not run (waiting for approval, or missing from the bundle) keeps a Host of its own for this run.
    static func resolve(
        environment: [String: String],
        settings: PickyBackgroundHostSettings,
        availability: PickyBackgroundHostAvailability,
        agentStatus: PickyBackgroundHostAgentStatus,
        isRunningUnitTests: Bool
    ) -> Self {
        if isRunningUnitTests { return .appChild }
        let wanted = environmentOverride(environment) ?? (settings.enabled && availability == .available)
        guard wanted else { return .appChild }
        // A development build started with PICKY_BACKGROUND_HOST=1 starts its Host itself (PickyDetachedHostSpawner).
        guard availability == .available else { return .background }
        switch agentStatus {
        // Not registered yet: waking the Host registers it, and RunAtLoad starts it.
        case .enabled, .notRegistered: return .background
        case .requiresApproval, .notFound: return .appChild
        }
    }

    static let environmentKey = "PICKY_BACKGROUND_HOST"

    /// The variable's answer when it is one of the two values it takes; anything else is no override.
    static func environmentOverride(_ environment: [String: String]) -> Bool? {
        switch environment[environmentKey]?.trimmingCharacters(in: .whitespacesAndNewlines) {
        case "1": true
        case "0": false
        default: nil
        }
    }

    /// The value of `PICKY_HOST_LIFETIME` the Host is started with.
    var hostLifetimeValue: String {
        switch self {
        case .appChild: "app"
        case .background: "background"
        }
    }
}

/// The build a Host must run for the app to attach to it. A Host and an app of the same build carry the same string: the
/// package puts it in the app's Info.plist (`PickyBuildId`) and in agentd's `dist/build-info.json`. Runs from agentd's
/// sources carry a value starting with `dev`.
enum PickyHostBuildIdentity {
    static let infoPlistKey = "PickyBuildId"
    static let developmentPrefix = "dev"

    /// The build id of the Host this app would start itself. A packaged app's own id, unless `PICKY_AGENTD_ROOT` points the
    /// launcher at another agentd: then that agentd's `dist/build-info.json`, or a `dev` value for its sources.
    static func expected(
        location: PickyAgentdRuntimeLocation,
        infoPlistBuildId: String? = AppBundleConfiguration.stringValue(forKey: infoPlistKey),
        fileManager: FileManager = .default
    ) -> String {
        switch location {
        case .externalSource, .missingExternal:
            return developmentPrefix
        case .externalCompiled(let root):
            return buildInfoId(agentdRoot: root, fileManager: fileManager) ?? developmentPrefix
        case .bundled(let root), .missingBundled(let root):
            if let infoPlistBuildId = nonEmpty(infoPlistBuildId) { return infoPlistBuildId }
            return buildInfoId(agentdRoot: root, fileManager: fileManager) ?? developmentPrefix
        }
    }

    /// An exact match, except that two development builds always match: a developer's Host keeps its work across rebuilds,
    /// and stopping it by hand starts the new code.
    static func matches(appBuildId: String, hostBuildId: String) -> Bool {
        if appBuildId == hostBuildId { return true }
        return appBuildId.hasPrefix(developmentPrefix) && hostBuildId.hasPrefix(developmentPrefix)
    }

    static func buildInfoId(agentdRoot: URL, fileManager: FileManager = .default) -> String? {
        struct BuildInfo: Decodable { var buildId: String }
        let url = agentdRoot.appendingPathComponent("dist/build-info.json")
        guard let data = fileManager.contents(atPath: url.path),
              let info = try? JSONDecoder().decode(BuildInfo.self, from: data) else { return nil }
        return nonEmpty(info.buildId)
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }
}

/// The background Host's own token, `<support>/Host/host-token` (mode 0600). The Host keeps it across restarts; the app
/// reads it, or creates it before the first Host starts, so every client of this run knows the token from the start.
enum PickyHostTokenFile {
    static func url(appSupportRoot: URL) -> URL {
        appSupportRoot.appendingPathComponent("Host", isDirectory: true).appendingPathComponent("host-token")
    }

    /// The token in the file, creating the file with a new random token when there is none. `nil` only when the folder
    /// cannot be written.
    static func readOrCreate(appSupportRoot: URL, fileManager: FileManager = .default, makeToken: () -> String = randomToken) -> String? {
        let fileURL = url(appSupportRoot: appSupportRoot)
        if let existing = read(fileURL) { return existing }
        // A file the Host would not use (agentd's `readOrCreateHostToken` replaces it) must not become this app's token either:
        // the Host would then hold another one, and this app would take its own Host for another Picky's.
        if fileManager.fileExists(atPath: fileURL.path) { try? fileManager.removeItem(at: fileURL) }
        do {
            try fileManager.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        } catch {
            return nil
        }
        let token = makeToken()
        // O_EXCL: when a starting Host wrote the file between the read above and here, its token wins.
        let descriptor = open(fileURL.path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
        if descriptor < 0 { return read(fileURL) }
        let bytes = Array("\(token)\n".utf8)
        let written = bytes.withUnsafeBytes { write(descriptor, $0.baseAddress, $0.count) }
        close(descriptor)
        guard written == bytes.count else {
            try? fileManager.removeItem(at: fileURL)
            return nil
        }
        return token
    }

    /// agentd's `TOKEN_PATTERN`: what a Host keeps; anything else it replaces.
    static func isUsable(_ token: String) -> Bool {
        token.range(of: "^[A-Za-z0-9_-]{32,}$", options: .regularExpression) != nil
    }

    /// 32 random bytes in base64url, as agentd makes one.
    static func randomToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func read(_ fileURL: URL) -> String? {
        guard let data = FileManager.default.contents(atPath: fileURL.path),
              let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              isUsable(text) else { return nil }
        return text
    }
}

extension PickyAgentDaemonConfiguration {
    /// The configuration the app runs the Host with, from its settings (already `normalizedPaths()`). The background Host builds
    /// the same launch environment from the same settings file (agentd/src/host/background-environment.ts); the cases in
    /// contracts/host-environment/ keep the two equal.
    static func app(
        settings: PickySettings,
        appSupportRoot: URL = PickyAppSupport.defaultRoot(),
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundleResourceURL: URL? = Bundle.main.resourceURL
    ) -> PickyAgentDaemonConfiguration {
        .development(
            appSupportRoot: appSupportRoot,
            defaultCwd: settings.defaultCwd,
            mainAgentCwd: settings.mainAgentCwd,
            mainAgentThinkingLevel: settings.mainAgentThinkingLevel,
            mainAgentModelPattern: settings.mainAgentModelPattern,
            pickleAgentThinkingLevel: settings.pickleAgentThinkingLevel,
            pickleAgentModelPattern: settings.pickleAgentModelPattern,
            piBinaryPath: settings.piBinaryPath,
            piCodingAgentDir: settings.piCodingAgentDir,
            environment: environment,
            bundleResourceURL: bundleResourceURL
        )
    }

    /// This configuration in the given mode. Background takes the Host's own token (so every client of this app run uses
    /// the token the running Host has) and the build id to compare with it. When the token file cannot be written the app
    /// falls back to `appChild`, which works without it.
    func applyingHostLifetime(
        _ mode: PickyHostLifetimeMode,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        fileManager: FileManager = .default
    ) -> PickyAgentDaemonConfiguration {
        guard mode == .background else { return self }
        guard let hostToken = PickyHostTokenFile.readOrCreate(appSupportRoot: appSupportRoot, fileManager: fileManager) else {
            PickyLog.notice(.daemonLauncher, prefix: "🛠️ Picky agentd launcher —", message: "background host token unavailable; using appChild")
            return self
        }
        var copy = self
        copy.hostLifetime = .background
        copy.token = hostToken
        copy.expectedHostBuildId = PickyHostBuildIdentity.expected(
            location: PickyAgentdRootResolver.resolveRuntimeLocation(
                environment: environment, bundleResourceURL: bundleResourceURL, fileManager: fileManager
            ),
            fileManager: fileManager
        )
        return copy
    }
}
