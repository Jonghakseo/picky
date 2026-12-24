// Answers every case of cases.mjs with the app's own Swift code. usage: record <cases.json> <scratch folder>
import Foundation

/// The app's words are the client's on other systems: a key is all the record needs.
enum L10n {
    static func t(_ key: String, _ arguments: CVarArg...) -> String { key }
}
enum PickyRemotePairingIngress: String { case local, tailscale, cloudflare }

typealias Json = [String: Any]
let arguments = CommandLine.arguments
let cases = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: arguments[1]))) as! Json
let scratch = URL(fileURLWithPath: arguments[2], isDirectory: true)
func strings(_ key: String) -> [String] { cases[key] as! [String] }
func objects(_ key: String) -> [Json] { cases[key] as! [Json] }
func orNull(_ value: Any?) -> Any { value ?? NSNull() }

@MainActor func answers() -> Json {
    var out = Json()
    out["reachability"] = objects("reachability").map { item -> String in
        let response = PickyReachabilityResponse(status: item["status"] as! Int, headers: objects("headers")[item["header"] as! Int] as! [String: String], body: Data(strings("bodies")[item["body"] as! Int].utf8))
        switch PickyReachabilityClassifier.classify(response, nonce: cases["nonce"] as! String) {
        case .picky: return "picky"
        case .notPicky(let status): return "notPicky \(status)"
        case .dnsFailure: return "dnsFailure"
        case .unknown: return "unknown"
        }
    }
    out["status"] = strings("status").map { text -> Json in
        let data = Data(text.utf8)
        return ["isStatus": PickyTailscaleParser.isStatusJSON(data), "isConnected": PickyTailscaleParser.isConnected(fromStatusJSON: data), "name": orNull(PickyTailscaleParser.magicDNSName(fromStatusJSON: data))]
    }
    out["serve"] = objects("serve").map { item -> Json in
        let data = Data((item["text"] as! String).utf8)
        let state = PickyTailscaleParser.serveState(fromServeStatusJSON: data)
        let receipt = PickyServeReceipt.matching(data, hostname: item["hostname"] as? String, port: state.port)
        return ["isServing": state.isServing, "port": orNull(state.port), "isOwn": receipt != nil]
    }
    out["failures"] = objects("failures").map { PickyTailscaleParser.readableFailure(stdout: $0["stdout"] as! String, stderr: $0["stderr"] as! String) }
    out["tokens"] = strings("tokens").map { PickyTelegramBotToken.isPlausible($0) }
    out["codes"] = strings("codes").map { text -> Json in
        switch PickyTelegramConnectionCode.read(text) {
        case .send(let code): return ["kind": "send", "code": code]
        case .empty: return ["kind": "empty"]
        case .unreadable: return ["kind": "unreadable"]
        }
    }
    out["links"] = strings("links").map { orNull(TelegramLink.telegramAppURL(forOwnerLink: $0)?.absoluteString) }
    out["lines"] = strings("lines").map { line -> Any in
        guard let entry = PickyRemoteActivityEntry.parse(Data(line.utf8), id: "0:0") else { return NSNull() }
        return ["at": Int((entry.at.timeIntervalSince1970 * 1000).rounded()), "action": entry.action]
    }
    out["pages"] = objects("pages").enumerated().map { index, item -> [Json] in
        let folder = scratch.appendingPathComponent("pages-\(index)", isDirectory: true)
        try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for (name, text) in objects("folders")[item["folder"] as! Int] as! [String: String] { try! Data(text.utf8).write(to: folder.appendingPathComponent(name)) }
        var reader = PickyRemoteActivityReader(directory: folder, chunkBytes: item["chunkBytes"] as! Int)
        reader.maxScanBytes = UInt64(item["maxScanBytes"] as! Int)
        var pages: [Json] = []
        var cursor: PickyRemoteActivityCursor?
        // A page may be short and still offer more, so a few are enough to see where each one stops.
        repeat {
            let page = reader.page(from: cursor, limit: item["limit"] as! Int, deviceId: item["deviceId"] as? String)
            cursor = page.next
            pages.append(["ids": page.entries.map(\.id), "next": orNull(page.next.map { "\($0.file):\($0.offset)" })])
        } while cursor != nil && pages.count < 4
        return pages
    }
    out["addresses"] = strings("addresses").map { orNull(PickyRemoteAccessSettings.normalizedPublicURL($0)) }
    out["log"] = strings("log").map { line -> Json in
        ["url": orNull(PickyQuickTunnelLogParser.publicURL(in: line)), "registers": PickyQuickTunnelLogParser.registersConnection(line), "gone": PickyQuickTunnelLogParser.reportsTunnelGone(line), "error": orNull(PickyQuickTunnelLogParser.errorMessage(in: line))]
    }
    out["homes"] = strings("homes").map { PickyTailscaleCLI.candidatePaths(home: $0) }
    return out
}

let result: Json = ["cases": cases, "answers": MainActor.assumeIsolated { answers() }]
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: result, options: [.sortedKeys, .withoutEscapingSlashes]))
