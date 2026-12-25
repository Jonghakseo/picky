// Reads one question a line (`{"rule": ..., "input": ...}`) and writes the app's answer to each as one line of JSON.
import Foundation

typealias Object = [String: Any]

func optional(_ value: Any?) -> Any { value ?? NSNull() }
func text(_ object: Object, _ key: String) -> String? { object[key] as? String }
func milliseconds(_ date: Date) -> Int { Int((date.timeIntervalSince1970 * 1000).rounded()) }
func date(_ value: Any?) -> Date { Date(timeIntervalSince1970: (value as! Double) / 1000) }

func calendar(_ input: Object) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: text(input, "timeZone")!)!
    calendar.locale = Locale(identifier: text(input, "locale") ?? "en_US")
    return calendar
}

// MARK: - Vault

func csv(_ input: Object) -> Any {
    let bytes = text(input, "base64").map { Data(base64Encoded: $0)! } ?? Data(text(input, "text")!.utf8)
    guard case .success(let logins) = PickyVaultCSVReader.candidates(from: bytes) else { return NSNull() }
    return logins.map { [$0.url, $0.username, $0.password, optional($0.name), Int($0.recency)] as [Any] }
}

func host(_ input: Object) -> Any {
    switch PickyVaultImportHost.host(of: text(input, "address")!) {
    case .success(let host): ["host": host]
    case .failure(let reason): ["reason": reason.rawValue]
    }
}

func plan(_ input: Object) -> Any {
    let held = input["held"] as! [String: String]
    let candidates = (input["logins"] as! [[Any]]).enumerated().map { index, login in
        PickyVaultImportCandidate(
            url: login[0] as! String, username: login[1] as! String, password: login[2] as! String, name: login[3] as? String,
            recency: login.count > 4 ? Int64(login[4] as! Int) : Int64(index)
        )
    }
    let existing = (input["items"] as! [Object]).map { item in
        let hosts = item["hosts"] as! [String]
        let target = text(item, "username").map { PickyVaultTarget(hosts: hosts, username: $0) } ?? PickyVaultTarget(hosts: hosts, header: "Authorization", prefix: "")
        return PickyVaultItem(id: text(item, "id")!, name: text(item, "name")!, kind: item["username"] == nil ? .token : .login, target: target, createdAt: Date(timeIntervalSince1970: 0))
    }
    let made = PickyVaultImportPlan.make(candidates: candidates, existing: existing) { item, password in held[item.id] == password }
    return [
        "read": made.read,
        "merged": made.merged,
        "added": made.new.map { [$0.name, $0.host, $0.username, $0.password] },
        "updates": made.updates.map { [$0.itemID, $0.name, $0.host, $0.username, $0.password] },
        "unchanged": made.unchanged.map { [$0.name, $0.host, $0.username] },
        "skipped": made.skipped.map { [$0.site, $0.username, $0.reason.rawValue] },
    ] as Object
}

func totp(_ input: Object) -> Any {
    switch PickyTOTP.parse(text(input, "text")!) {
    case .failure(let problem): return ["problem": "\(problem)"]
    case .success(let totp):
        guard case .success(let again) = PickyTOTP.parse(totp.normalizedLink) else { fatalError("a normalized link is no key") }
        return [
            "secret": PickyBase32.encode(totp.secret), "algorithm": totp.algorithm.rawValue, "digits": totp.digits, "period": totp.period,
            "issuer": optional(totp.issuer), "account": optional(totp.account), "link": totp.normalizedLink, "isSameAgain": again == totp,
            "codes": (input["at"] as! [Double]).map { [totp.code(at: date($0)), totp.secondsRemaining(at: date($0))] as [Any] },
        ] as Object
    }
}

func handover(_ input: Object) -> Any {
    PickyVaultOtpHandoff.instruction(itemName: text(input, "itemName")!, hosts: input["hosts"] as! [String], locale: Locale(identifier: text(input, "language")!))
}

// MARK: - Statistics

func ledger(_ input: Object) -> Any {
    let defaults = PickyRuntimeEnvironment.userDefaults
    defaults.removeObject(forKey: PickyHubActivityLedger.defaultsKey)
    defer { defaults.removeObject(forKey: PickyHubActivityLedger.defaultsKey) }
    var clock = Date()
    let ledger = PickyHubActivityLedger(defaults: defaults, now: { clock }, calendar: calendar(input))
    for step in input["steps"] as! [Object] {
        clock = date(step["now"])
        func context() -> PickyContextPacket? {
            text(step, "source").map { PickyContextPacket(source: $0, displayTranscript: text(step, "display"), screenshots: Array(repeating: 0, count: step["screenshots"] as? Int ?? 0)) }
        }
        switch text(step, "do")! {
        case "record":
            ledger.record(PickyHubActivityKind(rawValue: text(step, "kind")!)!, count: step["count"] as? Int ?? 1, id: text(step, "id"), at: step["at"].map(date))
        case "main": ledger.recordMainSubmission(context()!)
        case "followUp": ledger.recordPickleInput(PickyCommandEnvelope(type: .followUp, context: context()))
        case "steer": ledger.recordPickleInput(PickyCommandEnvelope(type: .steer, context: context()))
        case "pointer": ledger.recordAgentEvent(.pointerOverlayRequested(PointerRequest(id: text(step, "id")!, contextId: text(step, "contextId"))))
        case "annotation":
            ledger.recordAgentEvent(.annotationOverlayRequested(AnnotationRequest(
                id: text(step, "id")!, contextId: text(step, "contextId"), mode: AnnotationMode(rawValue: text(step, "mode")!)!, annotations: Array(repeating: 0, count: step["marks"] as! Int)
            )))
        default: fatalError("unknown step")
        }
    }
    guard let stored = defaults.data(forKey: PickyHubActivityLedger.defaultsKey) else { return ["days": Object(), "seen": Object()] }
    var answer = try! JSONSerialization.jsonObject(with: stored) as! Object
    answer["version"] = nil
    return answer
}

func medals(_ input: Object) -> Any {
    let records = (input["records"] as! [Object]).enumerated().map { index, record in
        func count(_ key: String) -> Int { record[key] as? Int ?? 0 }
        return PickyHubPickleRecord(
            id: "pickle-\(index)", title: "", project: text(record, "project")!, cwd: nil, createdAt: date(record["createdAt"]), lastActivityAt: date(record["lastActivityAt"]),
            followUpCount: count("followUpCount"), delegationCount: count("delegationCount"), reviewCount: 0, category: .unclassified, status: text(record, "status"),
            changedFileCount: count("changedFileCount"), artifactCount: count("artifactCount"), toolCallCount: count("toolCallCount"), subagentCount: count("subagentCount")
        )
    }
    let samples = (input["usage"] as! [[Any]]).map { sample in
        PickyHubUsageSample(day: sample[0] as! String, provider: "p", model: "m", project: nil, inputTokens: sample[1] as! Int, outputTokens: sample[2] as! Int, cacheTokens: sample[3] as! Int)
    }
    let activity = PickyHubActivitySnapshot(days: Dictionary(uniqueKeysWithValues: (input["activity"] as! [String: [String: Int]]).map { (PickyHubActivityKind(rawValue: $0.key)!, $0.value) }))
    let recorded = Dictionary(uniqueKeysWithValues: (input["recorded"] as! [String: Double]).map { (PickyHubBadgeMedal(storageKey: $0.key)!, date($0.value)) })
    let board = PickyHubBadgePolicy.board(
        snapshot: PickyHubStatisticsSnapshot(generatedAt: Date(), records: records, usageSamples: samples, pendingClassificationCount: 0, classificationEnabled: false),
        activity: activity, earned: recorded, now: date(input["now"]), calendar: calendar(input)
    )
    // What `PickyHubStatisticsStore.recordEarnedMedals` writes down.
    var earned: Object = [:]
    for badge in board.badges { for (tier, at) in badge.earned { earned[PickyHubBadgeMedal(badge.track, tier).storageKey] = milliseconds(at) } }
    return earned
}

let rules: [String: (Object) -> Any] = ["csv": csv, "host": host, "plan": plan, "totp": totp, "handover": handover, "ledger": ledger, "medals": medals]
while let line = readLine() {
    let question = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! Object
    let answer = rules[text(question, "rule")!]!(question["input"] as! Object)
    let data = try! JSONSerialization.data(withJSONObject: answer, options: [.sortedKeys, .fragmentsAllowed, .withoutEscapingSlashes])
    print(String(decoding: data, as: UTF8.self))
}
