//
//  picky-host — main.swift
//
//  The program of the LaunchAgent `com.jonghakseo.picky.host`
//  (`Contents/Library/LaunchAgents/com.jonghakseo.picky.host.plist`, whose
//  `BundleProgram` is `Contents/Helpers/picky-host`). Built and signed by
//  scripts/package-signed-app.sh, like picky-watchdog-alert.
//
//  It only replaces itself with Node running the Host in background lifetime,
//  so launchd watches the Host's own process and exit code: 0 ends it for good
//  (`stopHost`, a second Host), anything else is restarted (KeepAlive
//  SuccessfulExit=false). docs/host-background-mode.md, section U3.
//
//  Which Node and Host: the runtime copy `<app support>/Runtime/current`
//  points at, when it is finished, of this bundle's build, and its Node starts;
//  otherwise the bundle's own (PickyHostRuntimeChoice.swift,
//  docs/host-version-handover.md). A Host on the copy keeps running while an
//  update replaces the bundle.
//
//  A missing Node or Host is a broken install that a restart cannot fix, so
//  the launcher then logs one line and exits 0, and launchd does not restart
//  it every ten seconds. The app notices that no Host came up and runs one of
//  its own for that run.
//
//  `PICKY_HOST_LAUNCHER_DRY_RUN=1` prints what it would run and exits, for
//  the packaging check (scripts/check-host-launch-agent.sh).
//

import Darwin
import MachO

private func executablePath() -> String? {
    var size: UInt32 = 0
    _ = _NSGetExecutablePath(nil, &size)
    var buffer = [CChar](repeating: 0, count: Int(size) + 1)
    guard _NSGetExecutablePath(&buffer, &size) == 0 else { return nil }
    guard let resolved = realpath(buffer, nil) else { return String(cString: buffer) }
    defer { free(resolved) }
    return String(cString: resolved)
}

private func parent(_ path: String) -> String {
    guard let slash = path.lastIndex(of: "/"), slash != path.startIndex else { return "/" }
    return String(path[..<slash])
}

private func environment(_ name: String) -> String? {
    guard let value = getenv(name) else { return nil }
    let string = String(cString: value)
    return string.isEmpty ? nil : string
}

private func isExecutableFile(_ path: String) -> Bool {
    var info = stat()
    guard stat(path, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { return false }
    return access(path, X_OK) == 0
}

private func readSmallFile(_ path: String) -> String? {
    let fd = open(path, O_RDONLY)
    guard fd >= 0 else { return nil }
    defer { close(fd) }
    var buffer = [UInt8](repeating: 0, count: 16 * 1024)
    let count = read(fd, &buffer, buffer.count)
    guard count > 0 else { return nil }
    return String(decoding: buffer[0..<count], as: UTF8.self)
}

private func resolvedPath(_ path: String) -> String? {
    guard let resolved = realpath(path, nil) else { return nil }
    defer { free(resolved) }
    return String(cString: resolved)
}

/// `node --version` exits 0 within its own time: a copy whose Node macOS will not run (a damaged signature) is not used.
private func nodeAnswersVersion(_ node: String) -> Bool {
    var pid: pid_t = 0
    var actions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&actions)
    defer { posix_spawn_file_actions_destroy(&actions) }
    posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0)
    posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0)
    var arguments: [UnsafeMutablePointer<CChar>?] = [strdup(node), strdup("--version"), nil]
    defer { for argument in arguments { free(argument) } }
    guard posix_spawn(&pid, node, &actions, nil, &arguments, environ) == 0 else { return false }
    var status: Int32 = 0
    guard waitpid(pid, &status, 0) == pid else { return false }
    // WIFEXITED and WEXITSTATUS, which Swift does not import as functions.
    return (status & 0x7f) == 0 && ((status >> 8) & 0xff) == 0
}

/// Writes one line where the Host writes its own errors, since launchd sends
/// this process's output to /dev/null.
private func logFailure(_ message: String) {
    let home = environment("HOME") ?? ""
    let support = environment("PICKY_APP_SUPPORT_DIR") ?? "\(home)/Library/Application Support/Picky"
    let logs = "\(support)/Logs"
    mkdir(support, 0o755)
    mkdir(logs, 0o755)
    let line = "picky-host launcher: \(message)\n"
    let fd = open("\(logs)/agentd.stderr.log", O_WRONLY | O_APPEND | O_CREAT, 0o644)
    if fd >= 0 {
        _ = line.withCString { write(fd, $0, strlen($0)) }
        close(fd)
    }
    _ = line.withCString { write(STDERR_FILENO, $0, strlen($0)) }
}

guard let executable = executablePath() else {
    logFailure("could not resolve its own path")
    exit(0)
}

// Contents/Helpers/picky-host -> Contents
let contents = parent(parent(executable))
let resources = "\(contents)/Resources"

// Same order as PickyAgentDaemonConfiguration.resolveNodeExecutable. No PATH
// lookup: an installed Node of another version would exit 2 on the Host's
// version check, which KeepAlive would restart every ten seconds.
let nodeCandidates = [
    environment("PICKY_NODE_PATH"),
    "\(resources)/agentd-runtime/bin/node",
].compactMap { $0 }

let supportDir = environment("PICKY_APP_SUPPORT_DIR") ?? "\(environment("HOME") ?? "")/Library/Application Support/Picky"
guard let choice = PickyHostRuntimeChoice.choose(
    resources: resources,
    bundleNode: nodeCandidates.first(where: isExecutableFile),
    supportDir: supportDir,
    effects: PickyHostRuntimeChoice.Effects(
        readFile: readSmallFile,
        isExecutableFile: isExecutableFile,
        isReadable: { access($0, R_OK) == 0 },
        realPath: resolvedPath,
        nodeStarts: nodeAnswersVersion
    )
) else {
    logFailure("no Node found (looked at \(nodeCandidates.joined(separator: ", ")))")
    exit(0)
}
let node = choice.node
let agentdRoot = choice.workingDirectory
let entryPoint = choice.entryPoint

setenv("PICKY_HOST_LIFETIME", "background", 1)

if environment("PICKY_HOST_LAUNCHER_DRY_RUN") == "1" {
    print("node=\(node)")
    print("entry=\(entryPoint)")
    print("cwd=\(agentdRoot)")
    print("source=\(choice.source == .copy ? "copy" : "bundle")")
    print("PICKY_HOST_LIFETIME=\(environment("PICKY_HOST_LIFETIME") ?? "")")
    exit(0)
}

guard access(entryPoint, R_OK) == 0 else {
    logFailure("Host entry point missing at \(entryPoint)")
    exit(0)
}
guard chdir(agentdRoot) == 0 else {
    logFailure("could not enter \(agentdRoot)")
    exit(0)
}

var arguments: [UnsafeMutablePointer<CChar>?] = [strdup(node), strdup(entryPoint), nil]
execv(node, &arguments)
logFailure("could not start \(node): \(String(cString: strerror(errno)))")
exit(0)
