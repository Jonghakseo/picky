import Foundation
import Testing
@testable import Picky

/// Swift side of the device control contract fixtures (contracts/protocol/*device-control*).
struct PickyDeviceControlProtocolTests {
    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == name }))
    }

    @Test func theRequestEventDecodesEveryStepShapeOfTheFixture() throws {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixture("device-control-requested.event.json"))
        guard case .deviceControlRequested(let event) = envelope.event else {
            Issue.record("Expected deviceControlRequested")
            return
        }
        #expect(event.requestId == "device-control-7")
        #expect(event.request.version == 1)
        #expect(event.request.caller == .init(surface: .cli, origin: .desktop, sessionId: "pickle-1", label: "Release notes", turn: 3))
        #expect(event.request.limits.maxDurationMs == 60_000)
        #expect(event.request.steps.map(\.op) == [
            .snapshot, .click, .set, .set, .type, .waitFor, .expect, .read, .key, .menu, .scroll, .open, .authorize, .authorize, .indicate, .indicate, .consentWatch, .confirm, .pointer, .pointer, .screenshot, .click, .chooseFile,
        ])
        let steps = event.request.steps
        #expect(steps[0].app == "com.apple.TextEdit" && steps[0].query == "Save" && steps[0].max == 40 && steps[0].frames == true)
        #expect(steps[1].target == .ref("w123:s00000001:4") && steps[1].action == .press && steps[1].timeoutMs == 5000)
        #expect(steps[2].target == .selector(.init(app: "com.google.Chrome", window: "Plan", role: .combobox, name: "Plan")))
        #expect(steps[2].value == "Pro" && steps[2].optional == true)
        #expect(steps[3].target == .selector(.init(app: "com.google.Chrome", role: .checkbox, nameContains: "Agree", index: 1)) && steps[3].checked == true)
        #expect(steps[4].target == .selector(.init(app: "com.apple.TextEdit", role: .textbox, id: "body")) && steps[4].text == "Hello\nworld" && steps[4].replace == true)
        #expect(steps[5].gone == true && steps[5].timeoutMs == 8000)
        #expect(steps[6].value == "Pro" && steps[6].checked == false)
        #expect(steps[8].combo == "cmd+s" && steps[8].window == "Untitled")
        #expect(steps[9].path == ["File", "Export as PDF…"])
        #expect(steps[10].direction == .down && steps[10].amount == 2 && steps[11].app == "com.apple.TextEdit")
        #expect(steps[12].app == "com.google.Chrome" && steps[12].files == ["/Users/me/report.pdf"])
        #expect(steps[13].app == "com.google.Chrome" && steps[13].files == nil)
        #expect(steps[14].app == "com.google.Chrome" && steps[14].title == "Roadmap - Notion" && steps[14].titleCut == nil)
        #expect(steps[15].title == "Request a Certificate of Employment · Haneul Sh" && steps[15].titleCut == true)
        #expect(steps[16].app == "com.google.Chrome" && steps[16].active == true)
        #expect(steps[17].label == "Press Sign up")
        #expect(steps[18].target == .ref("w123:s00000001:4") && steps[18].x == nil && steps[18].gesture == nil)
        #expect(steps[19].app == "com.openai.codex" && steps[19].window == "Settings" && steps[19].x == 640.5 && steps[19].y == 320 && steps[19].gesture == .doubleClick)
        #expect(steps[20].op == .screenshot && steps[20].app == "com.openai.codex")
        #expect(steps[21].action == .showAlternateUI)
        #expect(steps[22].app == "ru.keepcoder.Telegram" && steps[22].files == ["/Users/me/Downloads/notes.md"] && steps[22].timeoutMs == 8000)
        #expect(try JSONDecoder().decode(PickyDeviceControlRequest.self, from: JSONEncoder().encode(event.request)) == event.request)
    }

    @Test func theCompletionCommandCarriesTheResultTheFixtureSpellsOut() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let command = try decoder.decode(PickyCommandEnvelope.self, from: fixture("complete-device-control.request.json"))
        #expect(command.type == .completeDeviceControl)
        #expect(command.requestId == "device-control-7")
        let wire = try #require(command.result)
        let result = try JSONDecoder().decode(PickyDeviceControlRunResult.self, from: JSONEncoder().encode(wire))
        #expect(result.status == .stopped)
        #expect(result.steps.map(\.effect) == [.observed, .suspectedNoop, .observed, .observed])
        #expect(result.steps[3].imagePath?.hasSuffix(".png") == true && result.steps[2].imagePath == nil)
        #expect(result.steps[1].evidence == .deliveryAccepted && result.steps[1].next == .observeBeforeRetry && result.steps[1].retrySafe == false)
        #expect(result.steps[2].value == "Pro" && result.steps[2].next == nil)
        #expect(result.snapshotRefs == ["w123:s00000002:1"])
        // What the app sends back is exactly what the fixture holds: no extra, renamed, or missing fields.
        #expect(try result.jsonValue() == wire)
        // And the envelope the router builds for a result stays a valid command.
        let sent = PickyCommandEnvelope(type: .completeDeviceControl, requestId: "device-control-7", result: try result.jsonValue())
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder.pickyAgentProtocolEncoder().encode(sent)).result == wire)
    }

    @Test func aRefusedRunNamesTheReasonAndOmitsOptionalFields() throws {
        let refused = PickyDeviceControlRunResult.refused(next: .engineUnavailable, detail: "not installed")
        let object = try #require(try refused.jsonValue().objectValue)
        #expect(object["status"] == .string("refused"))
        #expect(object["snapshotRefs"] == nil)
        let step = try #require(object["steps"]?.arrayValue?.first)
        #expect(step["next"] == .string("engine_unavailable") && step["effect"] == .string("refused") && step["evidence"] == .string("request_refused"))
        #expect(step["snapshot"] == nil && step["value"] == nil)
    }

    @Test func everyNextValueTheDaemonAcceptsIsKnownHere() throws {
        let known = Set(["none", "observe_before_retry", "correct_request", "needs_takeover", "needs_approval", "needs_permission",
                         "app_unavailable", "engine_unavailable", "window_busy", "user_took_over", "cancelled", "blocked_target",
                         "turned_off"])
        #expect(Set([
            PickyDeviceControlNext.none, .observeBeforeRetry, .correctRequest, .needsTakeover, .needsApproval, .needsPermission,
            .appUnavailable, .engineUnavailable, .windowBusy, .userTookOver, .cancelled, .blockedTarget,
            .turnedOff,
        ].map(\.rawValue)) == known)
    }

    @Test func theMainQuestionCommandsAndTheirAnswerMatchTheFixtures() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let ask = try decoder.decode(PickyCommandEnvelope.self, from: fixture("ask-main-question.request.json"))
        #expect(ask.type == .askMainQuestion)
        let question = try #require(ask.request)
        #expect(question.sessionId == "picky" && question.method == "askUserQuestion")
        // What the app sends is what the fixture holds.
        let sent = try JSONEncoder.pickyAgentProtocolEncoder().encode(ask)
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: sent) == ask)

        let withdraw = try decoder.decode(PickyCommandEnvelope.self, from: fixture("withdraw-main-question.request.json"))
        #expect(withdraw.type == .withdrawMainQuestion && withdraw.requestId == question.id)

        let envelope = try decoder.decode(PickyEventEnvelope.self, from: fixture("main-question-answered.event.json"))
        guard case .mainQuestionAnswered(let answered) = envelope.event else {
            Issue.record("Expected mainQuestionAnswered")
            return
        }
        #expect(answered.commandId == ask.id && answered.requestId == question.id)
        #expect(answered.value.objectValue != nil)
    }
}
