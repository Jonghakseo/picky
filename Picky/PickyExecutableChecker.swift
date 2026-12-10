//
//  PickyExecutableChecker.swift
//  Picky
//
//  How the agentd launcher finds an executable on PATH and probes its version, and the Node preflight snapshot it writes.
//

import Foundation

enum PickyExecutableVersionProbeResult: Equatable {
    case version(String)
    case timedOut(seconds: TimeInterval)
    case failed(exitCode: Int32, output: String)
    case emptyOutput
    case launchFailed(String)

    var versionString: String? {
        if case let .version(version) = self { return version }
        return nil
    }

    var diagnosticsStatus: String {
        switch self {
        case .version: return "version"
        case .timedOut: return "timedOut"
        case .failed: return "failed"
        case .emptyOutput: return "emptyOutput"
        case .launchFailed: return "launchFailed"
        }
    }

    var failureReason: String? {
        switch self {
        case .version:
            return nil
        case let .timedOut(seconds):
            return "node --version timed out after \(Self.formatSeconds(seconds))s"
        case let .failed(exitCode, _):
            return "node --version exited with code \(exitCode)"
        case .emptyOutput:
            return "node --version produced no output"
        case let .launchFailed(message):
            return "node --version could not be launched: \(message)"
        }
    }

    var outputPreview: String? {
        switch self {
        case let .failed(_, output):
            let trimmed = output.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            return String(trimmed.prefix(500))
        default:
            return nil
        }
    }

    private static func formatSeconds(_ seconds: TimeInterval) -> String {
        if seconds.rounded() == seconds { return String(Int(seconds)) }
        return String(format: "%.1f", seconds)
    }
}

struct PickyNodePreflightSnapshot: Codable, Equatable {
    var checkedAt: String
    var command: [String]
    var requiredNodeVersion: String
    var nodePath: String?
    var nodeSource: String?
    var agentdRuntimeOverride: String?
    var executablePath: String?
    var workingDirectory: String?
    var status: String
    var version: String?
    var failureReason: String?
    var exitCode: Int32?
    var timeoutSeconds: TimeInterval?
    var outputPreview: String?
}

protocol PickyExecutableChecking {
    func executableExists(named name: String, environment: [String: String]) -> Bool
    func executablePath(named name: String, environment: [String: String]) -> String?
    func executableVersion(named name: String, environment: [String: String], workingDirectory: URL) -> String?
    func executableVersionProbe(named name: String, environment: [String: String], workingDirectory: URL) -> PickyExecutableVersionProbeResult
}

extension PickyExecutableChecking {
    func executablePath(named name: String, environment: [String: String]) -> String? { nil }
    func executableVersion(named name: String, environment: [String: String], workingDirectory: URL) -> String? { nil }

    func executableVersionProbe(named name: String, environment: [String: String], workingDirectory: URL) -> PickyExecutableVersionProbeResult {
        guard let version = executableVersion(named: name, environment: environment, workingDirectory: workingDirectory),
              !version.isEmpty else { return .emptyOutput }
        return .version(version)
    }
}

struct PATHPickyExecutableChecker: PickyExecutableChecking {
    private static let versionProbeTimeout: TimeInterval = 5.0

    func executableExists(named name: String, environment: [String: String]) -> Bool {
        executablePath(named: name, environment: environment) != nil
    }

    func executablePath(named name: String, environment: [String: String]) -> String? {
        if name.contains("/") {
            let expanded = NSString(string: name).expandingTildeInPath
            return FileManager.default.isExecutableFile(atPath: expanded) ? expanded : nil
        }
        let path = environment["PATH"] ?? "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        for directory in path.split(separator: ":") {
            let candidate = URL(fileURLWithPath: String(directory)).appendingPathComponent(name).path
            if FileManager.default.isExecutableFile(atPath: candidate) { return candidate }
        }
        return nil
    }

    func executableVersion(named name: String, environment: [String: String], workingDirectory: URL) -> String? {
        executableVersionProbe(named: name, environment: environment, workingDirectory: workingDirectory).versionString
    }

    func executableVersionProbe(named name: String, environment: [String: String], workingDirectory: URL) -> PickyExecutableVersionProbeResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = [name, "--version"]
        process.environment = environment
        process.currentDirectoryURL = workingDirectory
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        do {
            try process.run()
            let finished = DispatchSemaphore(value: 0)
            DispatchQueue.global(qos: .utility).async {
                process.waitUntilExit()
                finished.signal()
            }
            if finished.wait(timeout: .now() + Self.versionProbeTimeout) == .timedOut {
                process.terminate()
                process.waitUntilExit()
                return .timedOut(seconds: Self.versionProbeTimeout)
            }
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            let output = String(data: data, encoding: .utf8) ?? ""
            guard process.terminationStatus == 0 else {
                return .failed(exitCode: process.terminationStatus, output: output)
            }
            let version = output.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !version.isEmpty else { return .emptyOutput }
            return .version(version)
        } catch {
            return .launchFailed(error.localizedDescription)
        }
    }
}
