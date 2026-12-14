//
//  PickyEntranceReachability.swift
//  Picky
//
//  Whether the temporary Cloudflare address really reaches this Mac's gateway
//  (docs/remote-pwa-implementation.md 3.1, "Reachability"). `cloudflared`
//  saying "Registered tunnel connection" only means Cloudflare's edge took the
//  tunnel; a rule in someone's own cloudflared config, another program on the
//  port, or an edge that lost the tunnel still leaves the phone on an error
//  page. So once the address is up, the app asks it for the gateway's
//  `/api/reachability` and reads the answer three ways:
//
//  - reachable: the gateway repeated the nonce (or an older gateway answered
//    with its own error), so the address is fine;
//  - unreachable: Cloudflare's edge answered, twice, with something that is not
//    the gateway (its 502/530 page, a 404 from a config rule, another service);
//  - unknown: no answer that says either (DNS not there yet, a timeout, a
//    network that will not let the Mac call its own address). The page treats
//    it like reachable: not having checked must never hide a working address.
//
//  The check runs in the app whichever side runs the tunnel (the app or the
//  background Host): the app is the only one that shows the result.
//

import Foundation

enum PickyEntranceReachability: Equatable {
    /// Not checked yet, or the check is still running. Shown as connected.
    case unchecked
    case reachable
    /// The check could not tell. Shown as connected.
    case unknown
    /// Cloudflare answered with something other than Picky; `status` is the last HTTP status it gave.
    case unreachable(status: Int)

    var isUnreachable: Bool {
        if case .unreachable = self { return true }
        return false
    }
}

/// One HTTP answer, with header names lowercased.
nonisolated struct PickyReachabilityResponse: Equatable, Sendable {
    var status: Int
    var headers: [String: String]
    var body: Data
}

/// What one request to the address said.
enum PickyReachabilityAttempt: Equatable {
    case picky
    case notPicky(status: Int)
    /// The name did not resolve. Asking again soon would only renew macOS's
    /// cached "no such name" (60 s for trycloudflare.com), so the check stops.
    case dnsFailure
    case unknown
}

enum PickyReachabilityClassifier {
    static func classify(_ response: PickyReachabilityResponse, nonce: String) -> PickyReachabilityAttempt {
        // Access challenges and network policy can be specific to this Mac, even behind Cloudflare.
        guard response.headers["cf-mitigated"] == nil,
              ![401, 403, 407, 429, 451, 511].contains(response.status) else { return .unknown }
        let json = try? JSONSerialization.jsonObject(with: response.body) as? [String: Any]
        if (200..<300).contains(response.status), json?["picky"] as? String == "gateway", json?["nonce"] as? String == nonce {
            return .picky
        }
        if isPickyGatewayError(json, headers: response.headers) { return .picky }
        guard crossedCloudflareEdge(response.headers) else { return .unknown }
        switch response.status {
        case 200..<300, 404, 502...504, 530: return .notPicky(status: response.status)
        default: return .unknown // Includes redirects to an access policy or sign-in page.
        }
    }

    static func classify(error: Error) -> PickyReachabilityAttempt {
        guard let error = error as? URLError else { return .unknown }
        switch error.code {
        case .cannotFindHost, .dnsLookupFailed: return .dnsFailure
        default: return .unknown
        }
    }

    /// A gateway from before `/api/reachability` answers it with its own `notFound`: still Picky. Every gateway
    /// response carries `BASE_SECURITY_HEADERS` (agentd `gateway/http/responses.ts`).
    private static func isPickyGatewayError(_ json: [String: Any]?, headers: [String: String]) -> Bool {
        guard let error = json?["error"] as? [String: Any],
              error["code"] is String, error["message"] is String,
              headers["permissions-policy"]?.hasPrefix("camera=(self), microphone=(self)") == true
        else { return false }
        return true
    }

    /// Cloudflare's edge puts `CF-Ray` on every response it gives, its own error pages included.
    private static func crossedCloudflareEdge(_ headers: [String: String]) -> Bool {
        headers["cf-ray"] != nil || headers["server"]?.lowercased() == "cloudflare"
    }
}

/// When to ask and how often. Measured on 2026-12-14: trycloudflare.com answered for a new
/// name about 1.2 s after "Registered tunnel connection", and its negative answers are cached for 60 s.
struct PickyReachabilityTiming: Equatable {
    /// Before the first request: a lookup before the name exists would be cached as "no such name" by macOS and the
    /// network's resolver for up to a minute, and the user may open the address in a browser on this Mac meanwhile.
    var initialDelay: Duration = .seconds(10)
    var retryDelay: Duration = .seconds(5)
    var attempts = 3
    /// "Unreachable" needs this many Cloudflare answers that are not Picky, so one 502 while the gateway restarts is not enough.
    var notPickyAnswersNeeded = 2
}

struct PickyEntranceReachabilityCheck {
    var fetch: @Sendable (URL) async throws -> PickyReachabilityResponse
    var sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    var makeNonce: () -> String = { UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() }
    var timing = PickyReachabilityTiming()

    static let path = "/api/reachability"

    /// `.unchecked` when cancelled.
    func run(address: String) async -> PickyEntranceReachability {
        guard let base = URL(string: address), base.scheme == "https", base.host != nil else { return .unknown }
        var notPicky: [Int] = []
        for attempt in 0..<max(1, timing.attempts) {
            do {
                try await sleep(attempt == 0 ? timing.initialDelay : timing.retryDelay)
            } catch {
                return .unchecked
            }
            if Task.isCancelled { return .unchecked }
            let nonce = makeNonce()
            var components = URLComponents()
            components.scheme = base.scheme
            components.host = base.host
            components.port = base.port
            components.path = Self.path
            components.queryItems = [URLQueryItem(name: "nonce", value: nonce)]
            guard let url = components.url else { return .unknown }
            let result: PickyReachabilityAttempt
            do {
                result = PickyReachabilityClassifier.classify(try await fetch(url), nonce: nonce)
            } catch {
                result = PickyReachabilityClassifier.classify(error: error)
            }
            if Task.isCancelled { return .unchecked }
            switch result {
            case .picky: return .reachable
            case .dnsFailure: return .unknown
            case .notPicky(let status):
                notPicky.append(status)
                if notPicky.count >= timing.notPickyAnswersNeeded { return .unreachable(status: status) }
            case .unknown: break
            }
        }
        return .unknown
    }
}

extension PickyEntranceReachabilityCheck {
    /// No cookie (the gateway would count a stale one against the Mac's address), no cache, no redirect.
    static let live = PickyEntranceReachabilityCheck(fetch: { url in
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 8)
        request.httpShouldHandleCookies = false
        let (data, response) = try await PickyReachabilitySession.shared.data(for: request, delegate: PickyReachabilityNoRedirect.shared)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var headers: [String: String] = [:]
        for (name, value) in http.allHeaderFields {
            if let name = name as? String, let value = value as? String { headers[name.lowercased()] = value }
        }
        return PickyReachabilityResponse(status: http.statusCode, headers: headers, body: data)
    })
}

nonisolated private enum PickyReachabilitySession {
    static let shared: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForRequest = 8
        configuration.timeoutIntervalForResource = 10
        return URLSession(configuration: configuration)
    }()
}

/// A redirect is an answer in itself (some other service's login page): read it, do not follow it.
nonisolated private final class PickyReachabilityNoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = PickyReachabilityNoRedirect()

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        // The completion-handler form: Swift 6.4 crashes lowering the async one's Objective-C thunk here.
        completionHandler(nil)
    }
}
