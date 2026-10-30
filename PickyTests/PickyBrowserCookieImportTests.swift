import Foundation
import SQLite3
import Testing
@testable import Picky

/// Reading the user's Chrome cookies for a site and turning them into DevTools parameters (design 8.5.3).
/// The crypto vectors were made outside this code: Python's hashlib for PBKDF2 and the openssl CLI for AES-128-CBC.
@MainActor
struct PickyBrowserCookieImportTests {
    private static let password = "picky-test-password"
    private static let keyHex = "14660567fd2207c61f24716206d98199"
    /// "v10" + AES-128-CBC(SHA256(".example.com") + "secret-value"), IV of 16 spaces.
    private static let hashedValueHex = "76313088e92a61f6596f62044eb8bc93ecff1c3af4c47d0b25b3a563bdaceb6c672798bd1e024cc0df7c456674bc2872d1cfe0"
    /// "v10" + AES-128-CBC("old-style"), as databases before version 24 keep it.
    private static let plainValueHex = "763130ae085d1cab978b2a740d7d5b651d8744"

    private static func data(hex: String) -> Data {
        var bytes: [UInt8] = []
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            bytes.append(UInt8(hex[index..<next], radix: 16)!)
            index = next
        }
        return Data(bytes)
    }

    @Test func derivesChromesKeyAndDecryptsBothValueLayouts() throws {
        let key = try #require(PickyChromiumCookies.key(password: Self.password))
        #expect(key == Self.data(hex: Self.keyHex))
        #expect(PickyChromiumCookies.decrypt(Self.data(hex: Self.hashedValueHex), key: key, stripHashPrefix: true) == "secret-value")
        #expect(PickyChromiumCookies.decrypt(Self.data(hex: Self.plainValueHex), key: key, stripHashPrefix: false) == "old-style")
        // Another key does not decrypt to text.
        let other = try #require(PickyChromiumCookies.key(password: "someone else"))
        #expect(PickyChromiumCookies.decrypt(Self.data(hex: Self.plainValueHex), key: other, stripHashPrefix: false) != "old-style")
    }

    /// The Local State of the user's Chrome on 2026-10-30, reduced to the fields that decide: several profiles are
    /// named "orbitlab.example", and the window title tells them apart by the account's given name.
    private static let localState = Data("""
    {"profile":{"last_used":"Profile 1","info_cache":{
      "Default":{"name":"orbitlab.example","gaia_given_name":"Jonghak"},
      "Profile 8":{"name":"orbitlab.example","gaia_given_name":"Test"},
      "Profile 1":{"name":"jong hak","gaia_given_name":"jong hak"},
      "Profile 2":{"name":"chc","gaia_given_name":"chc"}}}}
    """.utf8)

    @Test func picksTheProfileTheChromeWindowTitleNames() {
        let pick = { PickyChromiumCookies.profileDirectory(localState: $0, windowTitle: $1) }
        #expect(pick(Self.localState, "general | Orbitlab Inc. Slack - Chrome - Alex (orbitlab.example)") == "Default")
        #expect(pick(Self.localState, "Cozy Gothic Autumn Study - YouTube - Chrome - chc") == "Profile 2")
        // A label no profile has, or no title at all: the profile Chrome used last.
        #expect(pick(Self.localState, "Inbox - Chrome - Somebody") == "Profile 1")
        #expect(pick(Self.localState, nil) == "Profile 1")
        #expect(pick(nil, "x - Chrome - chc") == "Default")
        #expect(pick(Data(#"{"profile":{"last_used":"../../etc"}}"#.utf8), nil) == "Default")
    }

    @Test func sendsACookieOnlyWhereABrowserWould() {
        #expect(PickyChromiumCookies.hostCandidates("app.slack.com") == ["app.slack.com", "slack.com"])
        #expect(PickyChromiumCookies.hostCandidates("example.com") == ["example.com"])
        #expect(PickyChromiumCookies.cookie(hostKey: ".slack.com", appliesTo: "app.slack.com"))
        #expect(PickyChromiumCookies.cookie(hostKey: ".slack.com", appliesTo: "slack.com"))
        #expect(!PickyChromiumCookies.cookie(hostKey: ".slack.com", appliesTo: "notslack.com"))
        #expect(PickyChromiumCookies.cookie(hostKey: "app.slack.com", appliesTo: "app.slack.com"))
        #expect(!PickyChromiumCookies.cookie(hostKey: "slack.com", appliesTo: "app.slack.com"))
    }

    @Test func readsTheSitesUnexpiredUnpartitionedCookiesFromAChromeDatabase() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picky-cookie-db-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let path = folder.appendingPathComponent("Cookies")
        var database: OpaquePointer?
        try #require(sqlite3_open(path.path, &database) == SQLITE_OK)
        defer { sqlite3_close(database) }
        func exec(_ sql: String) { #expect(sqlite3_exec(database, sql, nil, nil, nil) == SQLITE_OK, "\(sql)") }
        exec("CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR); INSERT INTO meta VALUES('version','24');")
        exec("""
        CREATE TABLE cookies(creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT,
          encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);
        """)
        let future: Int64 = 13_537_929_600_000_000 // 2030-01-01
        let past: Int64 = 13_000_000_000_000_000
        exec("INSERT INTO cookies VALUES(1,'.example.com','','d','',X'\(Self.hashedValueHex)','/',\(future),1,1,1)")
        exec("INSERT INTO cookies VALUES(2,'www.example.com','','__Host-h','plain','','/',0,1,0,2)")
        exec("INSERT INTO cookies VALUES(3,'other.com','','o','x','','/',0,0,0,-1)")
        exec("INSERT INTO cookies VALUES(4,'.example.com','https://embedder.com','partitioned','x','','/',0,1,0,0)")
        exec("INSERT INTO cookies VALUES(5,'.example.com','','expired','x','','/',\(past),1,0,0)")
        exec("INSERT INTO cookies VALUES(6,'notexample.com','','lookalike','x','','/',0,1,0,0)")

        let key = try #require(PickyChromiumCookies.key(password: Self.password))
        let cookies = try PickyChromiumCookies.read(databaseAt: path, host: "www.example.com", key: key)
        #expect(cookies.map(\.name).sorted() == ["__Host-h", "d"])
        #expect(cookies.first { $0.name == "d" }?.value == "secret-value")
        #expect(cookies.first { $0.name == "__Host-h" }?.value == "plain")
    }

    @Test func turnsCookiesIntoDevToolsParametersThatKeepTheirScope() {
        let domain = PickyChromiumCookie(hostKey: ".slack.com", name: "d", value: "v", path: "/", expiresUTC: 13_537_929_600_000_000, isSecure: true, isHTTPOnly: true, sameSite: 1)
        #expect(PickyChromiumCookies.devToolsParameter(domain) == .object([
            "name": .string("d"), "value": .string("v"), "path": .string("/"), "secure": .bool(true), "httpOnly": .bool(true),
            "domain": .string(".slack.com"), "expires": .number(1_893_456_000), "sameSite": .string("Lax"),
        ]))
        // A host-only cookie is set through its URL so it stays host-only; a session cookie gets no expiry.
        let hostOnly = PickyChromiumCookie(hostKey: "app.slack.com", name: "__Host-x", value: "v", path: "/", expiresUTC: 0, isSecure: true, isHTTPOnly: false, sameSite: -1)
        #expect(PickyChromiumCookies.devToolsParameter(hostOnly) == .object([
            "name": .string("__Host-x"), "value": .string("v"), "path": .string("/"), "secure": .bool(true), "httpOnly": .bool(false),
            "url": .string("https://app.slack.com/"),
        ]))
    }

    @Test func findsTheDevToolsEndpointOfABrowserPickyLaunched() throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("picky-\(UUID().uuidString)/CuaDriver/BrowserProfiles/isolated-test", isDirectory: true)
        try FileManager.default.createDirectory(at: profile, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: profile.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()) }
        try "57547\n/devtools/browser/d17c5d37\n".write(to: profile.appendingPathComponent("DevToolsActivePort"), atomically: true, encoding: .utf8)
        let line = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=0 --user-data-dir=\(profile.path) --no-first-run"
        #expect(PickyChromeCookieImporter.devToolsEndpoint(ofPID: 1, commandLine: { _ in line })?.absoluteString == "ws://127.0.0.1:57547/devtools/browser/d17c5d37")
        // The user's own Chrome is never a target: its command line has no isolated profile.
        #expect(PickyChromeCookieImporter.devToolsEndpoint(ofPID: 1, commandLine: { _ in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" }) == nil)
        #expect(PickyChromeCookieImporter.devToolsEndpoint(activePortFile: "nope") == nil)
    }
}
