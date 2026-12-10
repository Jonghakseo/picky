//
//  PickyAgentdRuntimeLocation.swift
//  Picky
//
//  Where the agentd package the launcher runs is (bundled, or PICKY_AGENTD_ROOT), and what its preflight can fail with.
//

import Foundation

enum PickyAgentdRuntimeLocation: Equatable {
    case externalSource(URL)
    case externalCompiled(URL)
    case bundled(URL)
    case missingExternal(URL)
    case missingBundled(URL)
}

struct PickyAgentdRootResolver {
    static func resolveRuntimeLocation(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        fileManager: FileManager = .default
    ) -> PickyAgentdRuntimeLocation {
        if let override = environment["PICKY_AGENTD_ROOT"], !override.isEmpty {
            let url = URL(fileURLWithPath: NSString(string: override).expandingTildeInPath, isDirectory: true)
            if containsSourceAgentdPackage(url, fileManager: fileManager) { return .externalSource(url) }
            if containsCompiledAgentdPackage(url, fileManager: fileManager) { return .externalCompiled(url) }
            return .missingExternal(url)
        }

        let resourceURL = bundleResourceURL ?? URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        let bundledRoot = resourceURL.appendingPathComponent("agentd", isDirectory: true)
        if containsCompiledAgentdPackage(bundledRoot, fileManager: fileManager) { return .bundled(bundledRoot) }
        return .missingBundled(bundledRoot)
    }

    static func containsAgentdPackage(_ url: URL, fileManager: FileManager = .default) -> Bool {
        fileManager.fileExists(atPath: url.appendingPathComponent("package.json").path)
    }

    static func containsSourceAgentdPackage(_ url: URL, fileManager: FileManager = .default) -> Bool {
        containsAgentdPackage(url, fileManager: fileManager)
            && fileManager.fileExists(atPath: url.appendingPathComponent("src/index.ts").path)
    }

    static func containsCompiledAgentdPackage(_ url: URL, fileManager: FileManager = .default) -> Bool {
        containsAgentdPackage(url, fileManager: fileManager)
            && fileManager.fileExists(atPath: url.appendingPathComponent("dist/index.js").path)
    }
}

enum PickyDaemonLaunchPreflightError: LocalizedError, Equatable {
    case missingAgentdPackage(String)
    case missingAgentdEntryPoint(String)
    case missingRequiredExecutable(String)
    case missingExecutableAtPath(String)

    var errorDescription: String? {
        switch self {
        case .missingAgentdPackage(let message), .missingAgentdEntryPoint(let message), .missingExecutableAtPath(let message):
            message
        case .missingRequiredExecutable(let name):
            "\(name) not found in PATH. Install \(name) or launch Picky with a PATH that includes it."
        }
    }

    var diagnosticsKind: String {
        switch self {
        case .missingAgentdPackage: return "missingAgentdPackage"
        case .missingAgentdEntryPoint: return "missingAgentdEntryPoint"
        case .missingRequiredExecutable: return "missingRequiredExecutable"
        case .missingExecutableAtPath: return "missingExecutableAtPath"
        }
    }
}
