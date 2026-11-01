//
//  PickyExtensionUiPresentationCopyTests.swift
//  PickyTests
//
//  agentd sends Gmail confirmations in English with a semantic code. A known code is
//  drawn from Picky's catalog in the selected language with the user's own values
//  untouched; a request without one (older daemon) keeps the daemon's English text.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyExtensionUiPresentationCopyTests {
    private func decodeRequest(presentation: String?) throws -> PickyExtensionUiRequest {
        let presentationField = presentation.map { #""presentation": \#($0),"# } ?? ""
        let json = """
        {
          "id": "ext-1", "sessionId": "s1", "method": "askUserQuestion",
          "title": "Let Picky save a Gmail draft?",
          "description": "To: kim@example.com\\nSubject: Lunch\\nIt will be saved as a draft and not sent.",
          \(presentationField)
          "questions": [{
            "id": "allow", "type": "radio", "prompt": "Let Picky save a Gmail draft?",
            "options": [{"value": "allow", "label": "Allow"}, {"value": "deny", "label": "Don't allow"}],
            "allowOther": false, "required": true
          }],
          "createdAt": "2026-05-01T00:00:03.000Z"
        }
        """
        return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyExtensionUiRequest.self, from: Data(json.utf8))
    }

    private let draftPresentation = #"{"code":"connectorGmailCreateDraft","params":{"to":"kim@example.com","subject":"Lunch"}}"#

    @Test func gmailConfirmationIsDrawnInTheSelectedLanguageWithTheUsersOwnValues() throws {
        let request = try decodeRequest(presentation: draftPresentation)

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let shown = request.localizedForDisplay()
            #expect(shown.title == "Picky가 Gmail 초안을 저장할까요?")
            #expect(shown.description == "받는 사람: kim@example.com\n제목: Lunch\n초안으로만 저장되고 보내지 않아요.")
            #expect(shown.questions?.first?.prompt == "Picky가 Gmail 초안을 저장할까요?")
            #expect(shown.questions?.first?.options?.map(\.label) == ["허용", "허용 안 함"])
            // Answers still go back as the daemon's values.
            #expect(shown.questions?.first?.options?.map(\.value) == ["allow", "deny"])
        }
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let shown = request.localizedForDisplay()
            #expect(shown.title == "Let Picky save a Gmail draft?")
            #expect(shown.questions?.first?.options?.map(\.label) == ["Allow", "Don't allow"])
        }
    }

    @Test func requestWithoutAKnownCodeKeepsTheDaemonsText() throws {
        let legacy = try decodeRequest(presentation: nil)
        let unknownCode = try decodeRequest(presentation: #"{"code":"somethingNew","params":{"x":"y"}}"#)
        let missingParams = try decodeRequest(presentation: #"{"code":"connectorGmailCreateDraft","params":{"to":"kim@example.com"}}"#)

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for request in [legacy, unknownCode, missingParams] {
                #expect(request.localizedForDisplay() == request)
            }
        }
    }
}
