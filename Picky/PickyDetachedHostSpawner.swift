//
//  PickyDetachedHostSpawner.swift
//  Picky
//
//  Starts a background Host apart from the app (docs/host-background-mode.md, the development path until the LaunchAgent
//  takes over): in a new session, so it is in no process group of the app's, with standard input on /dev/null, its output
//  appended to the log files the Host itself writes, and no other descriptor of the app's. The app reaps the process while
//  it runs; after the app quits, launchd does.
//

import Darwin
import Foundation

enum PickyDetachedHostSpawnError: LocalizedError, Equatable {
    case spawnFailed(errno: Int32)

    var errorDescription: String? {
        switch self {
        case .spawnFailed(let code): "posix_spawn failed: \(String(cString: strerror(code)))"
        }
    }
}

protocol PickyDetachedHostSpawning {
    /// Starts the process and returns its pid. Its standard output and error are appended to the given files (the logs the
    /// Host writes itself once it runs, so what it prints before that, such as a Node too old, is kept), or `/dev/null`.
    /// `onExit` runs on a background thread with the exit code (128 + signal for a process a signal ended) if the process ends
    /// while the app runs.
    func spawn(
        executableURL: URL, arguments: [String], environment: [String: String], workingDirectory: URL,
        standardOutput: URL?, standardError: URL?, onExit: @escaping @Sendable (Int32) -> Void
    ) throws -> Int32
}

struct PickyPosixDetachedHostSpawner: PickyDetachedHostSpawning {
    func spawn(
        executableURL: URL, arguments: [String], environment: [String: String], workingDirectory: URL,
        standardOutput: URL?, standardError: URL?, onExit: @escaping @Sendable (Int32) -> Void
    ) throws -> Int32 {
        var attributes: posix_spawnattr_t? = nil
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        // SETSID: a session (and process group) of its own. CLOEXEC_DEFAULT: only the descriptors named below reach it.
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT))

        var actions: posix_spawn_file_actions_t? = nil
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, Self.appendPath(standardOutput), O_WRONLY | O_CREAT | O_APPEND, 0o644)
        posix_spawn_file_actions_addopen(&actions, 2, Self.appendPath(standardError), O_WRONLY | O_CREAT | O_APPEND, 0o644)
        posix_spawn_file_actions_addchdir_np(&actions, workingDirectory.path)

        let argv = [executableURL.path] + arguments
        let envp = environment.map { "\($0.key)=\($0.value)" }
        var pid: pid_t = 0
        let result = withCStrings(argv) { argvPointer in
            withCStrings(envp) { envpPointer in
                posix_spawn(&pid, executableURL.path, &actions, &attributes, argvPointer, envpPointer)
            }
        }
        guard result == 0 else { throw PickyDetachedHostSpawnError.spawnFailed(errno: result) }

        let spawned = pid
        Thread.detachNewThread {
            var status: Int32 = 0
            while waitpid(spawned, &status, 0) == -1 && errno == EINTR {}
            onExit(Self.exitCode(fromWaitStatus: status))
        }
        return spawned
    }

    /// The file to append to, its folder made first; `/dev/null` when there is none.
    private static func appendPath(_ url: URL?) -> String {
        guard let url else { return "/dev/null" }
        guard (try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)) != nil else {
            return "/dev/null"
        }
        return url.path
    }

    /// `WIFEXITED`/`WEXITSTATUS`/`WTERMSIG`, which Swift does not import.
    nonisolated static func exitCode(fromWaitStatus status: Int32) -> Int32 {
        let signal = status & 0x7f
        if signal == 0 { return (status >> 8) & 0xff }
        return 128 + signal
    }

    private func withCStrings<Result>(_ strings: [String], _ body: (UnsafePointer<UnsafeMutablePointer<CChar>?>) -> Result) -> Result {
        var pointers: [UnsafeMutablePointer<CChar>?] = strings.map { strdup($0) }
        pointers.append(nil)
        defer { for pointer in pointers { free(pointer) } }
        return pointers.withUnsafeBufferPointer { body($0.baseAddress!) }
    }
}
