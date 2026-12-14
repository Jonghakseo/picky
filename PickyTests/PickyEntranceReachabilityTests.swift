//
//  PickyEntranceReachabilityTests.swift
//  PickyTests
//
//  The three answers the temporary address check gives (reachable, unreachable,
//  unknown) from the answers Cloudflare and the gateway actually give, and when
//  it asks: late enough that the name exists, and never again after a failed
//  lookup.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyEntranceReachabilityTests {
    private static let nonce = "0123456789abcdef0123456789abcdef"

    private static func response(_ status: Int, _ headers: [String: String], _ body: String = "") -> PickyReachabilityResponse {
        PickyReachabilityResponse(status: status, headers: headers, body: Data(body.utf8))
    }

    // MARK: One answer

    @Test func theGatewayRepeatingTheNonceIsPicky() {
        let answer = Self.response(200, ["cf-ray": "a-ICN", "server": "cloudflare"], #"{"picky":"gateway","nonce":"\#(Self.nonce)"}"#)
        #expect(PickyReachabilityClassifier.classify(answer, nonce: Self.nonce) == .picky)
        // A cached or replayed answer for another request is not.
        #expect(PickyReachabilityClassifier.classify(answer, nonce: "ffffffffffffffffffffffffffffffff") == .notPicky(status: 200))
    }

    @Test func aGatewayFromBeforeTheCheckIsStillPicky() {
        // `sendError` with `BASE_SECURITY_HEADERS` (agentd gateway/http/responses.ts), passed through by Cloudflare.
        let older = Self.response(404, [
            "cf-ray": "a-ICN", "server": "cloudflare", "x-content-type-options": "nosniff",
            "permissions-policy": "camera=(self), microphone=(self), geolocation=()",
        ], #"{"error":{"code":"notFound","message":"Unknown endpoint."}}"#)
        #expect(PickyReachabilityClassifier.classify(older, nonce: Self.nonce) == .picky)
    }

    @Test func cloudflaresOwnAnswersAndOtherServicesAreNotPicky() {
        // A config rule's `http_status:404`, the edge's page when cloudflared cannot reach the port, a lost tunnel.
        #expect(PickyReachabilityClassifier.classify(Self.response(404, ["cf-ray": "a-ICN", "server": "cloudflare"]), nonce: Self.nonce) == .notPicky(status: 404))
        #expect(PickyReachabilityClassifier.classify(Self.response(502, ["cf-ray": "a-ICN", "server": "cloudflare"], "<html>Bad gateway</html>"), nonce: Self.nonce) == .notPicky(status: 502))
        #expect(PickyReachabilityClassifier.classify(Self.response(530, ["CF-RAY".lowercased(): "a-ICN"]), nonce: Self.nonce) == .notPicky(status: 530))
        // Another program's JSON error, without the gateway's headers.
        #expect(PickyReachabilityClassifier.classify(
            Self.response(404, ["cf-ray": "a-ICN"], #"{"error":{"code":"notFound","message":"nope"}}"#), nonce: Self.nonce
        ) == .notPicky(status: 404))
    }

    @Test func answersThatSayNothingAboutTheAddressAreUnknown() {
        // Cloudflare limiting this Mac, and anything that never crossed Cloudflare (a captive portal, a proxy's block page).
        #expect(PickyReachabilityClassifier.classify(Self.response(429, ["cf-ray": "a-ICN", "server": "cloudflare"]), nonce: Self.nonce) == .unknown)
        #expect(PickyReachabilityClassifier.classify(Self.response(200, ["server": "nginx"], "<html>Sign in to Wi-Fi</html>"), nonce: Self.nonce) == .unknown)
        #expect(PickyReachabilityClassifier.classify(Self.response(403, [:]), nonce: Self.nonce) == .unknown)
    }

    @Test func aMissingNameIsADNSFailureAndOtherErrorsAreUnknown() {
        #expect(PickyReachabilityClassifier.classify(error: URLError(.cannotFindHost)) == .dnsFailure)
        #expect(PickyReachabilityClassifier.classify(error: URLError(.dnsLookupFailed)) == .dnsFailure)
        #expect(PickyReachabilityClassifier.classify(error: URLError(.timedOut)) == .unknown)
        #expect(PickyReachabilityClassifier.classify(error: URLError(.notConnectedToInternet)) == .unknown)
        #expect(PickyReachabilityClassifier.classify(error: URLError(.secureConnectionFailed)) == .unknown)
    }

    // MARK: The whole check

    private final class Script: @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [Result<PickyReachabilityResponse, URLError>]
        private(set) var requested: [URL] = []
        private(set) var slept: [Duration] = []

        init(_ answers: [Result<PickyReachabilityResponse, URLError>]) {
            self.answers = answers
        }

        var check: PickyEntranceReachabilityCheck {
            PickyEntranceReachabilityCheck(
                fetch: { [self] url in
                    let next: Result<PickyReachabilityResponse, URLError> = lock.withLock {
                        requested.append(url)
                        return answers.isEmpty ? .failure(URLError(.timedOut)) : answers.removeFirst()
                    }
                    switch next {
                    case .success(let response):
                        // The gateway repeats whatever nonce it was sent.
                        let nonce = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value ?? ""
                        let body = String(decoding: response.body, as: UTF8.self).replacingOccurrences(of: "$NONCE", with: nonce)
                        return PickyReachabilityResponse(status: response.status, headers: response.headers, body: Data(body.utf8))
                    case .failure(let error): throw error
                    }
                },
                sleep: { [self] duration in lock.withLock { slept.append(duration) } }
            )
        }
    }

    private static let picky = Result<PickyReachabilityResponse, URLError>.success(response(200, ["cf-ray": "a-ICN"], #"{"picky":"gateway","nonce":"$NONCE"}"#))
    private static let edge404 = Result<PickyReachabilityResponse, URLError>.success(response(404, ["cf-ray": "a-ICN", "server": "cloudflare"]))
    private static let edge502 = Result<PickyReachabilityResponse, URLError>.success(response(502, ["cf-ray": "a-ICN", "server": "cloudflare"]))

    @Test func reachableWhenTheGatewayAnswersAfterWaitingForTheName() async {
        let script = Script([Self.picky])
        let result = await script.check.run(address: "https://calm-river.trycloudflare.com")
        #expect(result == .reachable)
        #expect(script.slept == [.seconds(10)])
        let url = try? #require(script.requested.first)
        #expect(url?.host == "calm-river.trycloudflare.com")
        #expect(url?.path == "/api/reachability")
        let nonce = url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "nonce" }?.value }
        #expect(nonce?.count == 32)
    }

    @Test func unreachableOnlyWhenCloudflareAnswersTwiceWithSomethingElse() async {
        let twice = Script([Self.edge404, Self.edge404])
        #expect(await twice.check.run(address: "https://misrouted.trycloudflare.com") == .unreachable(status: 404))
        #expect(twice.slept == [.seconds(10), .seconds(5)])

        // One 502 while the gateway restarted, then the gateway: reachable.
        let transient = Script([Self.edge502, Self.picky])
        #expect(await transient.check.run(address: "https://calm-river.trycloudflare.com") == .reachable)

        // One edge answer among timeouts says too little.
        let once = Script([Self.edge404, .failure(URLError(.timedOut)), .failure(URLError(.timedOut))])
        #expect(await once.check.run(address: "https://calm-river.trycloudflare.com") == .unknown)
        #expect(once.requested.count == 3)
    }

    @Test func aFailedLookupIsUnknownAndIsNotRepeated() async {
        let script = Script([.failure(URLError(.cannotFindHost)), Self.edge404, Self.edge404])
        #expect(await script.check.run(address: "https://new-words.trycloudflare.com") == .unknown)
        #expect(script.requested.count == 1)
    }

    @Test func timeoutsAndBlockedNetworksAreUnknown() async {
        let script = Script([.failure(URLError(.timedOut)), .failure(URLError(.cannotConnectToHost)), .failure(URLError(.timedOut))])
        #expect(await script.check.run(address: "https://calm-river.trycloudflare.com") == .unknown)
    }
}
