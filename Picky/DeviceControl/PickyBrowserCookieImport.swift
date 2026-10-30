//
//  PickyBrowserCookieImport.swift
//  Picky
//
//  Brings the user's Chrome sign-in for one site into Picky's own browser window (docs/device-control-design.md
//  8.5.3). The isolated profile has no cookies, so `open url` used to land signed out. Before the address is sent,
//  the site's cookies are read from the user's Chrome profile and set in the isolated browser through its DevTools
//  endpoint. Cua has no cookie tool, and the endpoint belongs to a browser Picky itself launched.
//
//  Reading follows sweet-cookie (https://github.com/steipete/sweet-cookie, MIT), which follows Chromium: copy the
//  cookie database with its WAL sidecars, derive the AES-128-CBC key with PBKDF2-SHA1("Chrome Safe Storage" password,
//  "saltysalt", 1003 rounds, 16 bytes), decrypt `v10` values with an IV of 16 spaces, drop the 32-byte host hash that
//  database version 24 and later put in front, and skip partitioned cookies. Unlike sweet-cookie, the keychain is read
//  with the Security framework instead of `security find-generic-password`: an "Always Allow" then covers signed
//  Picky.app, not `/usr/bin/security` for every script. Cookie values never leave the app process and are never logged.
//

import CommonCrypto
import Foundation
import OSLog
import Security
import SQLite3

/// One cookie as Chrome keeps it, with its value decrypted.
nonisolated struct PickyChromiumCookie: Equatable, Sendable {
    var hostKey: String
    var name: String
    var value: String
    var path: String
    /// Microseconds since 1601-01-01 UTC; 0 for a session cookie.
    var expiresUTC: Int64
    var isSecure: Bool
    var isHTTPOnly: Bool
    /// Chromium's enum: -1 unspecified, 0 none, 1 lax, 2 strict.
    var sameSite: Int
}

nonisolated enum PickyChromiumCookies {
    static let safeStorageService = "Chrome Safe Storage"
    static let safeStorageAccount = "Chrome"

    static var chromeRoot: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Google/Chrome", isDirectory: true)
    }

    // MARK: Profile

    /// The profile directory whose cookies to use. Chrome ends a window title with " - Chrome - <label>", where the
    /// label is the profile name, or "<given name> (<profile name>)" when the account has a different given name.
    /// A label that names exactly one profile wins; otherwise the profile Chrome used last; otherwise "Default".
    static func profileDirectory(localState: Data?, windowTitle: String?) -> String {
        let profile = localState.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["profile"] as? [String: Any]
        if let title = windowTitle, let marker = title.range(of: " - Chrome - ", options: .backwards),
           let cache = profile?["info_cache"] as? [String: [String: Any]] {
            let label = String(title[marker.upperBound...])
            let named = cache.filter { _, info in
                let name = info["name"] as? String ?? ""
                let given = info["gaia_given_name"] as? String ?? ""
                return !name.isEmpty && label == (given.isEmpty || given == name ? name : "\(given) (\(name))")
            }
            if named.count == 1, let directory = named.first?.key { return directory }
        }
        if let last = profile?["last_used"] as? String, !last.isEmpty, !last.contains("/"), !last.contains("..") { return last }
        return "Default"
    }

    /// The profile's cookie database: `Network/Cookies` in current Chrome, `Cookies` before it.
    static func databaseURL(root: URL, profileDirectory: String) -> URL? {
        let directory = root.appendingPathComponent(profileDirectory, isDirectory: true)
        return [directory.appendingPathComponent("Network/Cookies"), directory.appendingPathComponent("Cookies")]
            .first { FileManager.default.fileExists(atPath: $0.path) }
    }

    // MARK: Hosts

    /// The host and its parent domains down to two labels: `app.slack.com` gives `app.slack.com` and `slack.com`.
    static func hostCandidates(_ host: String) -> [String] {
        let labels = host.lowercased().split(separator: ".").map(String.init)
        guard labels.count > 2 else { return [host.lowercased()] }
        return (0...(labels.count - 2)).map { labels[$0...].joined(separator: ".") }
    }

    /// Whether a browser would send this cookie to `host`: a host-only cookie to its own host, a domain cookie
    /// (`.slack.com`) to that domain and its subdomains.
    static func cookie(hostKey: String, appliesTo host: String) -> Bool {
        let host = host.lowercased()
        let key = hostKey.lowercased()
        guard key.hasPrefix(".") else { return key == host }
        let domain = String(key.dropFirst())
        return host == domain || host.hasSuffix("." + domain)
    }

    // MARK: Crypto

    static func key(password: String) -> Data? {
        let salt = Array("saltysalt".utf8)
        var key = [UInt8](repeating: 0, count: kCCKeySizeAES128)
        let status = password.withCString { pointer in
            CCKeyDerivationPBKDF(
                CCPBKDFAlgorithm(kCCPBKDF2), pointer, strlen(pointer), salt, salt.count,
                CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA1), 1003, &key, key.count
            )
        }
        return status == kCCSuccess ? Data(key) : nil
    }

    /// A `v10` value decrypted, or a value Chrome stored without a version prefix as it is. Nil when it does not
    /// decrypt to UTF-8 (a different key, or a format this build does not know).
    static func decrypt(_ encrypted: Data, key: Data, stripHashPrefix: Bool) -> String? {
        let bytes = [UInt8](encrypted)
        guard bytes.count >= 3 else { return nil }
        guard bytes[0] == UInt8(ascii: "v"), bytes[1].isASCIIDigit, bytes[2].isASCIIDigit else {
            return String(bytes: bytes, encoding: .utf8)
        }
        let cipher = Array(bytes[3...])
        guard !cipher.isEmpty else { return "" }
        var plain = [UInt8](repeating: 0, count: cipher.count + kCCBlockSizeAES128)
        var written = 0
        let iv = [UInt8](repeating: 0x20, count: kCCBlockSizeAES128)
        let status = key.withUnsafeBytes { keyBytes in
            CCCrypt(
                CCOperation(kCCDecrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                keyBytes.baseAddress, key.count, iv, cipher, cipher.count, &plain, plain.count, &written
            )
        }
        guard status == kCCSuccess else { return nil }
        var value = Array(plain[..<written])
        if stripHashPrefix, value.count >= 32 { value.removeFirst(32) }
        return String(bytes: value, encoding: .utf8)
    }

    // MARK: DevTools

    /// The cookie as a DevTools `Storage.setCookies` parameter. A host-only cookie is set through `url`, so it stays
    /// host-only (a `__Host-` cookie must); a domain cookie keeps its leading-dot domain.
    static func devToolsParameter(_ cookie: PickyChromiumCookie) -> JSONValue {
        var object: [String: JSONValue] = [
            "name": .string(cookie.name), "value": .string(cookie.value), "path": .string(cookie.path.isEmpty ? "/" : cookie.path),
            "secure": .bool(cookie.isSecure), "httpOnly": .bool(cookie.isHTTPOnly),
        ]
        if cookie.hostKey.hasPrefix(".") {
            object["domain"] = .string(cookie.hostKey)
        } else {
            object["url"] = .string("\(cookie.isSecure ? "https" : "http")://\(cookie.hostKey)\(cookie.path.isEmpty ? "/" : cookie.path)")
        }
        if cookie.expiresUTC > 0 { object["expires"] = .number(unixSeconds(fromChromeTime: cookie.expiresUTC)) }
        switch cookie.sameSite {
        case 0: object["sameSite"] = .string("None")
        case 1: object["sameSite"] = .string("Lax")
        case 2: object["sameSite"] = .string("Strict")
        default: break
        }
        return .object(object)
    }

    static func unixSeconds(fromChromeTime microseconds: Int64) -> Double {
        Double(microseconds) / 1_000_000 - 11_644_473_600
    }

    // MARK: Database

    enum ReadError: Error, Equatable { case copyFailed, openFailed(String) }

    /// The unexpired, unpartitioned cookies a browser would send to `host`, read from a copy of the database.
    static func read(databaseAt url: URL, host: String, key: Data, now: Date = Date()) throws -> [PickyChromiumCookie] {
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent("picky-cookies-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: copy) }
        do {
            try FileManager.default.createDirectory(at: copy, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: url, to: copy.appendingPathComponent("Cookies"))
        } catch {
            throw ReadError.copyFailed
        }
        for sidecar in ["-wal", "-shm"] {
            try? FileManager.default.copyItem(at: URL(fileURLWithPath: url.path + sidecar), to: copy.appendingPathComponent("Cookies" + sidecar))
        }
        var database: OpaquePointer?
        guard sqlite3_open_v2(copy.appendingPathComponent("Cookies").path, &database, SQLITE_OPEN_READONLY, nil) == SQLITE_OK, let database else {
            throw ReadError.openFailed("open")
        }
        defer { sqlite3_close(database) }
        let stripHashPrefix = (scalar(database, "SELECT value FROM meta WHERE key = 'version'").flatMap { Int($0) } ?? 0) >= 24
        let partitioned = columns(database, table: "cookies").contains("top_frame_site_key") ? "top_frame_site_key" : "''"
        let candidates = hostCandidates(host)
        let clause = candidates.map { _ in "host_key = ? OR host_key = ? OR host_key LIKE ?" }.joined(separator: " OR ")
        let sql = "SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, \(partitioned) FROM cookies WHERE \(clause)"
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
            throw ReadError.openFailed(String(cString: sqlite3_errmsg(database)))
        }
        defer { sqlite3_finalize(statement) }
        var index: Int32 = 1
        for candidate in candidates {
            for pattern in [candidate, "." + candidate, "%." + candidate] {
                sqlite3_bind_text(statement, index, pattern, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
                index += 1
            }
        }
        let nowChrome = Int64((now.timeIntervalSince1970 + 11_644_473_600) * 1_000_000)
        var cookies: [PickyChromiumCookie] = []
        var seen = Set<String>()
        while sqlite3_step(statement) == SQLITE_ROW {
            let hostKey = text(statement, 0)
            let name = text(statement, 1)
            guard !hostKey.isEmpty, !name.isEmpty, cookie(hostKey: hostKey, appliesTo: host), text(statement, 9).isEmpty else { continue }
            let expires = sqlite3_column_int64(statement, 5)
            if expires > 0, expires < nowChrome { continue }
            var value = text(statement, 2)
            if value.isEmpty {
                let length = Int(sqlite3_column_bytes(statement, 3))
                guard length > 0, let blob = sqlite3_column_blob(statement, 3),
                      let decrypted = decrypt(Data(bytes: blob, count: length), key: key, stripHashPrefix: stripHashPrefix) else { continue }
                value = decrypted
            }
            let path = text(statement, 4)
            guard seen.insert("\(hostKey)|\(name)|\(path)").inserted else { continue }
            cookies.append(PickyChromiumCookie(
                hostKey: hostKey, name: name, value: value, path: path.isEmpty ? "/" : path, expiresUTC: expires,
                isSecure: sqlite3_column_int(statement, 6) != 0, isHTTPOnly: sqlite3_column_int(statement, 7) != 0,
                sameSite: Int(sqlite3_column_int(statement, 8))
            ))
        }
        return cookies
    }

    private static func text(_ statement: OpaquePointer, _ column: Int32) -> String {
        sqlite3_column_text(statement, column).map { String(cString: $0) } ?? ""
    }

    private static func scalar(_ database: OpaquePointer, _ sql: String) -> String? {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK, let statement else { return nil }
        defer { sqlite3_finalize(statement) }
        guard sqlite3_step(statement) == SQLITE_ROW else { return nil }
        return sqlite3_column_text(statement, 0).map { String(cString: $0) }
    }

    private static func columns(_ database: OpaquePointer, table: String) -> Set<String> {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, "PRAGMA table_info(\(table))", -1, &statement, nil) == SQLITE_OK, let statement else { return [] }
        defer { sqlite3_finalize(statement) }
        var names = Set<String>()
        while sqlite3_step(statement) == SQLITE_ROW { names.insert(text(statement, 1)) }
        return names
    }
}

private nonisolated extension UInt8 {
    var isASCIIDigit: Bool { self >= UInt8(ascii: "0") && self <= UInt8(ascii: "9") }
}

// MARK: - Import

nonisolated enum PickyBrowserCookieImportOutcome: Equatable, Sendable {
    case imported(count: Int)
    /// The profile has no cookies for the site; the page opens signed out, as before.
    case nothingToImport
    case unavailable(String)

    /// Whether the site needs no new try in the same window: its cookies are in, or it has none.
    var isSettled: Bool { if case .unavailable = self { false } else { true } }

    /// What the `open` step's `detail` says about the sign-in.
    func note(host: String) -> String {
        switch self {
        case .imported(let count): "It carries your Chrome sign-in for \(host) (\(count) cookies from your profile)."
        case .nothingToImport: "Your Chrome profile has no cookies for \(host), so the page opens signed out."
        case .unavailable(let reason): "It opens without your Chrome sign-in for \(host): \(reason)"
        }
    }
}

/// Copies the user's Chrome cookies for a site into a Chromium process Picky launched. Never throws: the window
/// opens either way, and the outcome says whether it is signed in.
@MainActor
protocol PickyBrowserCookieImporting: AnyObject {
    func importCookies(for url: URL, intoBrowserPID pid: Int, sourceWindowTitle: String?) async -> PickyBrowserCookieImportOutcome
}

@MainActor
final class PickyChromeCookieImporter: PickyBrowserCookieImporting {
    /// How long the macOS keychain question may stay open before the window opens without the sign-in.
    var keychainWait: TimeInterval = 60
    private let logger = PickyLog.logger(.agentClient)
    /// The derived key, kept for the app's run so the keychain is asked at most once even without "Always Allow".
    private var key: Data?

    func importCookies(for url: URL, intoBrowserPID pid: Int, sourceWindowTitle: String?) async -> PickyBrowserCookieImportOutcome {
        guard let host = url.host, !host.isEmpty, url.scheme == "https" || url.scheme == "http" else { return .nothingToImport }
        let root = PickyChromiumCookies.chromeRoot
        let profile = PickyChromiumCookies.profileDirectory(localState: try? Data(contentsOf: root.appendingPathComponent("Local State")), windowTitle: sourceWindowTitle)
        guard let database = PickyChromiumCookies.databaseURL(root: root, profileDirectory: profile) else {
            return .unavailable("Chrome has no cookie database for profile \(profile).")
        }
        guard let key = await safeStorageKey() else {
            return .unavailable("macOS Keychain did not give Picky the Chrome Safe Storage key.")
        }
        let cookies: [PickyChromiumCookie]
        do {
            cookies = try await Task.detached { try PickyChromiumCookies.read(databaseAt: database, host: host, key: key) }.value
        } catch {
            return .unavailable("Chrome's cookie database could not be read.")
        }
        guard !cookies.isEmpty else { return .nothingToImport }
        guard let endpoint = Self.devToolsEndpoint(ofPID: pid) else {
            return .unavailable("The Picky browser window has no DevTools endpoint.")
        }
        do {
            try await Self.send(cookies.map(PickyChromiumCookies.devToolsParameter), to: endpoint)
        } catch {
            return .unavailable("The cookies could not be set in the Picky browser window.")
        }
        logger.notice("device control browser cookies imported count=\(cookies.count, privacy: .public) profile=\(profile, privacy: .public)")
        return .imported(count: cookies.count)
    }

    private func safeStorageKey() async -> Data? {
        if let key { return key }
        let wait = keychainWait
        // `SecItemCopyMatching` blocks while macOS asks the user, so it runs off the main actor and is not waited
        // for longer than `keychainWait`.
        let password: String? = await withCheckedContinuation { continuation in
            let once = PickyOnce()
            DispatchQueue.global(qos: .userInitiated).async {
                let query: [CFString: Any] = [
                    kSecClass: kSecClassGenericPassword, kSecAttrService: PickyChromiumCookies.safeStorageService,
                    kSecAttrAccount: PickyChromiumCookies.safeStorageAccount, kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne,
                ]
                var item: CFTypeRef?
                let status = SecItemCopyMatching(query as CFDictionary, &item)
                let password = status == errSecSuccess ? (item as? Data).flatMap { String(data: $0, encoding: .utf8) } : nil
                if once.claim() { continuation.resume(returning: password) }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + wait) {
                if once.claim() { continuation.resume(returning: nil) }
            }
        }
        guard let password = password?.trimmingCharacters(in: .whitespacesAndNewlines), !password.isEmpty,
              let derived = PickyChromiumCookies.key(password: password) else { return nil }
        key = derived
        return derived
    }

    /// `ws://127.0.0.1:<port>/devtools/browser/<id>` from the `DevToolsActivePort` file Chromium writes into the
    /// `--user-data-dir` of a browser started with `--remote-debugging-port=0`.
    nonisolated static func devToolsEndpoint(ofPID pid: Int, commandLine: (Int) -> String? = PickyCuaBrowserOrphanReaper.commandLine(ofProcess:)) -> URL? {
        guard let line = commandLine(pid), let profile = PickyCuaBrowserOrphanReaper.profilePath(inCommandLine: line),
              let contents = try? String(contentsOfFile: profile + "/DevToolsActivePort", encoding: .utf8) else { return nil }
        return devToolsEndpoint(activePortFile: contents)
    }

    nonisolated static func devToolsEndpoint(activePortFile contents: String) -> URL? {
        let lines = contents.split(whereSeparator: \.isNewline).map(String.init)
        guard lines.count >= 2, let port = Int(lines[0]), (1...65535).contains(port), lines[1].hasPrefix("/devtools/browser/") else { return nil }
        return URL(string: "ws://127.0.0.1:\(port)\(lines[1])")
    }

    private struct DevToolsError: Error {}

    private static func send(_ cookies: [JSONValue], to endpoint: URL) async throws {
        let task = URLSession.shared.webSocketTask(with: endpoint)
        task.resume()
        defer { task.cancel(with: .normalClosure, reason: nil) }
        let message = JSONValue.object([
            "id": .number(1), "method": .string("Storage.setCookies"), "params": .object(["cookies": .array(cookies)]),
        ])
        try await task.send(.data(try JSONEncoder().encode(message)))
        let answer = try await withThrowingTaskGroup(of: Data?.self) { group in
            group.addTask {
                while true {
                    let data: Data
                    switch try await task.receive() {
                    case .data(let value): data = value
                    case .string(let value): data = Data(value.utf8)
                    @unknown default: continue
                    }
                    if case .object(let reply)? = try? JSONDecoder().decode(JSONValue.self, from: data), reply["id"] == .number(1) { return data }
                }
            }
            group.addTask { try await Task.sleep(for: .seconds(5)); return nil }
            let first = try await group.next() ?? nil
            group.cancelAll()
            return first
        }
        guard let answer, case .object(let reply)? = try? JSONDecoder().decode(JSONValue.self, from: answer), reply["error"] == nil else {
            throw DevToolsError()
        }
    }
}

/// Lets exactly one of two racing callbacks resume a continuation.
private nonisolated final class PickyOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var claimed = false
    func claim() -> Bool { lock.withLock { defer { claimed = true }; return !claimed } }
}
