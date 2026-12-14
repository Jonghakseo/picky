//
//  PickyRemoteTailscale.swift
//  Picky
//
//  Thin wrapper over the Tailscale CLI. Picky never configures the user's
//  tailnet on its own: it reads status so the settings page can show what is
//  already set up, and runs `tailscale serve` only when the user presses a
//  button. The one thing it undoes by itself is its own Serve: when the
//  entrance moves away from Tailscale, only a recorded, unchanged root
//  proxy created by Picky can be turned off, so the
//  tailnet no longer reaches a gateway that now trusts Cloudflare's headers.
//

import AppKit
import Foundation

struct PickyTailscaleStatus: Equatable {
    /// MagicDNS name without the trailing dot, e.g. `mac.tailnet-1234.ts.net`.
    var magicDNSName: String?
    var isServing: Bool
    /// Port on 127.0.0.1 that `tailscale serve` currently forwards to, when known.
    var servedPort: Int?
    /// `BackendState == "Running"`: signed in and connected to the tailnet.
    /// `NeedsLogin`, `Stopped`, and the rest mean the user has to open
    /// Tailscale first.
    var isConnected: Bool
    // A nil proxy is evidence of a changed configuration only after a successful observation.
    var canVerifyServe = false
    var gatewayProxy: PickyServeReceipt?
}

/// A receipt is issued only for a successful transition from empty Serve to this exact configuration.
struct PickyServeReceipt: Codable, Equatable {
    let hostname: String
    let port: Int

    static func matching(_ data: Data, hostname: String?, port: Int?) -> Self? {
        guard let hostname, let port, (1...65535).contains(port),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        // Compare the whole structure, including TCP mode. Unknown keys, other handlers and even
        // otherwise equivalent URLs are not evidence of the configuration our CLI command wrote.
        let expected: [String: Any] = [
            "TCP": ["443": ["HTTPS": true]],
            "Web": ["\(hostname):443": ["Handlers": ["/": ["Proxy": "http://127.0.0.1:\(port)"]]]]
        ]
        guard let actual = try? JSONSerialization.data(withJSONObject: root, options: .sortedKeys),
              let wanted = try? JSONSerialization.data(withJSONObject: expected, options: .sortedKeys),
              actual == wanted else { return nil }
        return Self(hostname: hostname, port: port)
    }
}

struct PickyServeOwnership {
    let directory: URL
    private var file: URL { directory.appendingPathComponent("tailscale-serve-owner.json") }

    var receipt: PickyServeReceipt? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(PickyServeReceipt.self, from: data)
    }

    func record(_ receipt: PickyServeReceipt) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(receipt).write(to: file, options: .atomic)
    }

    @discardableResult
    func forget() -> Bool {
        file.withUnsafeFileSystemRepresentation { path in
            guard let path else { return false }
            return unlink(path) == 0
        }
    }
}

/// What the Tailscale rows of the settings page ask the user to do next.
enum PickyTailscaleSetupState: Equatable {
    /// No CLI anywhere Picky looks: offer the download page.
    case notInstalled
    /// The CLI is there, but Tailscale is off, signed out, or its status
    /// could not be read: offer to open the app.
    case notConnected
    case connected

    static func resolve(isInstalled: Bool, status: PickyTailscaleStatus?) -> PickyTailscaleSetupState {
        guard isInstalled else { return .notInstalled }
        return status?.isConnected == true ? .connected : .notConnected
    }
}

enum PickyTailscaleError: LocalizedError, Equatable {
    case cliNotFound
    case commandFailed(String)

    var errorDescription: String? {
        switch self {
        case .cliNotFound: L10n.t("settings.remote.tailscale.error.notInstalled")
        case .commandFailed(let message): message
        }
    }
}

enum PickyTailscaleParser {
    /// `tailscale status --json` -> MagicDNS name. The CLI reports `Self.DNSName`
    /// with a trailing dot, which is valid DNS but ugly in a URL.
    static func magicDNSName(fromStatusJSON data: Data) -> String? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let selfNode = root["Self"] as? [String: Any],
              let raw = selfNode["DNSName"] as? String
        else { return nil }
        var name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while name.hasSuffix(".") { name.removeLast() }
        return name.isEmpty ? nil : name
    }

    /// Whether `tailscale status --json` printed a status object at all. The
    /// app executable exits 0 with a plain-text error when it falls back to GUI
    /// mode, so a zero exit status alone does not mean the status was read.
    static func isStatusJSON(_ data: Data) -> Bool {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return root["BackendState"] is String
    }

    /// `tailscale status --json` -> whether the node is up on the tailnet.
    static func isConnected(fromStatusJSON data: Data) -> Bool {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let state = root["BackendState"] as? String
        else { return false }
        return state == "Running"
    }

    /// `tailscale serve status --json` -> whether anything is served on 443 and
    /// which loopback port it points at. The shape is
    /// `{"TCP":{"443":{"HTTPS":true}},"Web":{"host:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:17640"}}}}}`.
    static func serveState(fromServeStatusJSON data: Data) -> (isServing: Bool, port: Int?) {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let web = root["Web"] as? [String: Any]
        else { return (false, nil) }
        for (_, value) in web {
            guard let host = value as? [String: Any],
                  let handlers = host["Handlers"] as? [String: Any]
            else { continue }
            for (_, handler) in handlers {
                guard let handler = handler as? [String: Any],
                      let proxy = handler["Proxy"] as? String
                else { continue }
                return (true, URLComponents(string: proxy)?.port)
            }
        }
        return (false, nil)
    }

    /// Tailscale prints actionable advice on stderr (most often a link to enable
    /// HTTPS certificates for the tailnet). Keep the link, drop the noise.
    static func readableFailure(stdout: String, stderr: String) -> String {
        let combined = (stderr + "\n" + stdout)
            .split(separator: "\n", omittingEmptySubsequences: true)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        guard !combined.isEmpty else { return L10n.t("settings.remote.tailscale.error.generic") }
        // Keep the first few lines plus any line containing a URL, which is the
        // part the user actually has to act on.
        var kept: [String] = []
        for line in combined where kept.count < 6 {
            kept.append(line)
        }
        for line in combined where line.contains("https://") && !kept.contains(line) {
            kept.append(line)
        }
        return kept.joined(separator: "\n")
    }
}

enum PickyTailscaleCLI {
    /// Both macOS apps (App Store and the standalone download) ship the CLI as
    /// the app's own executable.
    static let appBundleIdentifiers = ["io.tailscale.ipn.macsys", "io.tailscale.ipn.macos"]
    static let appExecutableSubpath = "Contents/MacOS/Tailscale"
    static let downloadURL = URL(string: "https://tailscale.com/download/mac")!

    /// The app executable acts as the CLI only when it sees a shell-like
    /// environment (`TERM`, `SHLVL`, `TERM_PROGRAM`) or `TAILSCALE_BE_CLI`.
    /// Picky launched from Finder or launchd has none of them, so without this
    /// the executable tries to start the GUI, prints "The Tailscale GUI failed
    /// to start", and exits 0.
    static func processEnvironment(
        inheriting base: [String: String] = ProcessInfo.processInfo.environment
    ) -> [String: String] {
        var environment = base
        environment["TAILSCALE_BE_CLI"] = "1"
        return environment
    }

    /// Where the CLI lands when it is not inside an app LaunchServices knows:
    /// the app in either Applications folder, the CLI symlink the app offers to
    /// install, Homebrew, MacPorts, and Nix.
    static func candidatePaths(home: String = NSHomeDirectory()) -> [String] {
        [
            "/Applications/Tailscale.app/\(appExecutableSubpath)",
            "\(home)/Applications/Tailscale.app/\(appExecutableSubpath)",
            "/usr/local/bin/tailscale",
            "/opt/homebrew/bin/tailscale",
            "/opt/local/bin/tailscale",
            "\(home)/.nix-profile/bin/tailscale",
            "/run/current-system/sw/bin/tailscale",
        ]
    }

    /// The installed Tailscale app, wherever it lives.
    static func locateApp(workspace: NSWorkspace = .shared) -> URL? {
        for identifier in appBundleIdentifiers {
            if let url = workspace.urlForApplication(withBundleIdentifier: identifier) { return url }
        }
        return nil
    }

    static func locate(
        fileManager: FileManager = .default,
        appURL: URL? = PickyTailscaleCLI.locateApp(),
        home: String = NSHomeDirectory()
    ) -> URL? {
        var paths: [String] = []
        if let appURL { paths.append(appURL.appendingPathComponent(appExecutableSubpath).path) }
        paths += candidatePaths(home: home)
        for path in paths where fileManager.isExecutableFile(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return nil
    }
}

/// Runs the CLI off the main thread. Every call is user-initiated.
/// The CLI is looked up on every call, so installing Tailscale while Picky is
/// running is picked up by the next check instead of the next launch.
struct PickyTailscaleService {
    private let locateExecutable: () -> URL?
    private let locateApp: () -> URL?

    init(
        locateExecutable: @escaping () -> URL? = { PickyTailscaleCLI.locate() },
        locateApp: @escaping () -> URL? = { PickyTailscaleCLI.locateApp() }
    ) {
        self.locateExecutable = locateExecutable
        self.locateApp = locateApp
    }

    /// A fixed CLI (or none), for tests.
    init(executableURL: URL?) {
        self.init(locateExecutable: { executableURL }, locateApp: { nil })
    }

    var isInstalled: Bool { locateExecutable() != nil }

    /// The app to open when Tailscale is off or signed out. `nil` for a
    /// CLI-only install, which has no window to show.
    var appURL: URL? { locateApp() }

    func status() async throws -> PickyTailscaleStatus {
        let statusOutput = try await run(["status", "--json"])
        guard PickyTailscaleParser.isStatusJSON(statusOutput.stdout) else {
            // Show what the CLI printed instead of reporting Tailscale as off.
            throw PickyTailscaleError.commandFailed(PickyTailscaleParser.readableFailure(
                stdout: String(data: statusOutput.stdout, encoding: .utf8) ?? "",
                stderr: String(data: statusOutput.stderr, encoding: .utf8) ?? ""
            ))
        }
        let name = PickyTailscaleParser.magicDNSName(fromStatusJSON: statusOutput.stdout)
        let isConnected = PickyTailscaleParser.isConnected(fromStatusJSON: statusOutput.stdout)
        let serve = try? await run(["serve", "status", "--json"])
        let state = serve.map { PickyTailscaleParser.serveState(fromServeStatusJSON: $0.stdout) } ?? (false, nil)
        let configuration = serve.flatMap { try? JSONSerialization.jsonObject(with: $0.stdout, options: .fragmentsAllowed) }
        let canVerify = isConnected && name != nil && (configuration is [String: Any] || configuration is NSNull)
        return PickyTailscaleStatus(
            magicDNSName: name,
            isServing: state.0,
            servedPort: state.1,
            isConnected: isConnected,
            canVerifyServe: canVerify,
            gatewayProxy: serve.flatMap { PickyServeReceipt.matching($0.stdout, hostname: name, port: state.1) }
        )
    }

    func startServe(port: Int) async throws {
        _ = try await run(["serve", "--bg", "--https=443", "http://127.0.0.1:\(port)"])
    }

    func stopServe() async throws {
        _ = try await run(["serve", "--https=443", "off"])
    }

    func serveIsEmpty() async throws -> Bool {
        let status = try await run(["serve", "status", "--json"])
        let value = try JSONSerialization.jsonObject(with: status.stdout, options: .fragmentsAllowed)
        return value is NSNull || (value as? [String: Any])?.isEmpty == true
    }

    private struct Output {
        var stdout: Data
        var stderr: Data
    }

    private func run(_ arguments: [String]) async throws -> Output {
        guard let executableURL = locateExecutable() else { throw PickyTailscaleError.cliNotFound }
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let process = Process()
                process.executableURL = executableURL
                process.arguments = arguments
                process.environment = PickyTailscaleCLI.processEnvironment()
                let stdoutPipe = Pipe()
                let stderrPipe = Pipe()
                process.standardOutput = stdoutPipe
                process.standardError = stderrPipe
                do {
                    try process.run()
                } catch {
                    continuation.resume(throwing: PickyTailscaleError.cliNotFound)
                    return
                }
                let stdout = stdoutPipe.fileHandleForReading.readDataToEndOfFile()
                let stderr = stderrPipe.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                guard process.terminationStatus == 0 else {
                    let message = PickyTailscaleParser.readableFailure(
                        stdout: String(data: stdout, encoding: .utf8) ?? "",
                        stderr: String(data: stderr, encoding: .utf8) ?? ""
                    )
                    continuation.resume(throwing: PickyTailscaleError.commandFailed(message))
                    return
                }
                continuation.resume(returning: Output(stdout: stdout, stderr: stderr))
            }
        }
    }
}
