//
//  PickyTOTPTests.swift
//  PickyTests
//
//  The codes Vault makes for a login's OTP: RFC 6238's time-based codes (the vectors of its Appendix B), the setup keys and links
//  people paste, and the QR code a site shows. A code that does not match what the site computes locks the user out, so these
//  pin the numbers, not the code that makes them.
//

import AppKit
import Foundation
import Testing
@testable import Picky

struct PickyTOTPTests {
    private let sha1Key = Data("12345678901234567890".utf8)
    private let sha256Key = Data("12345678901234567890123456789012".utf8)
    private let sha512Key = Data("1234567890123456789012345678901234567890123456789012345678901234".utf8)

    private func code(_ key: Data, _ algorithm: PickyTOTP.Algorithm, at seconds: TimeInterval, digits: Int = 8) -> String {
        PickyTOTP(secret: key, algorithm: algorithm, digits: digits).code(at: Date(timeIntervalSince1970: seconds))
    }

    // MARK: - RFC 6238 Appendix B

    @Test func theRfcVectorsForSha1() {
        let expected: [(TimeInterval, String)] = [
            (59, "94287082"), (1_111_111_109, "07081804"), (1_111_111_111, "14050471"),
            (1_234_567_890, "89005924"), (2_000_000_000, "69279037"), (20_000_000_000, "65353130"),
        ]
        for (time, value) in expected { #expect(code(sha1Key, .sha1, at: time) == value, "SHA-1 at \(time)") }
    }

    @Test func theRfcVectorsForSha256AndSha512() {
        #expect(code(sha256Key, .sha256, at: 59) == "46119246")
        #expect(code(sha256Key, .sha256, at: 1_111_111_109) == "68084774")
        #expect(code(sha512Key, .sha512, at: 59) == "90693936")
        #expect(code(sha512Key, .sha512, at: 1_111_111_109) == "25091201")
    }

    @Test func sixDigitsAreTheLastSixOfTheEightAndKeepTheirLeadingZeros() {
        #expect(code(sha1Key, .sha1, at: 59, digits: 6) == "287082")
        #expect(code(sha1Key, .sha1, at: 1_111_111_109, digits: 6) == "081804")
        #expect(code(sha1Key, .sha1, at: 1_111_111_109, digits: 7) == "7081804")
    }

    @Test func aCodeHoldsForItsWholePeriodAndTheNextOneStartsOnTheBoundary() {
        let totp = PickyTOTP(secret: sha1Key)
        #expect(totp.code(at: Date(timeIntervalSince1970: 30)) == totp.code(at: Date(timeIntervalSince1970: 59.9)))
        #expect(totp.code(at: Date(timeIntervalSince1970: 59.9)) != totp.code(at: Date(timeIntervalSince1970: 60)))
        #expect(totp.secondsRemaining(at: Date(timeIntervalSince1970: 59)) == 1)
        #expect(totp.secondsRemaining(at: Date(timeIntervalSince1970: 60)) == 30)
        #expect(totp.secondsRemaining(at: Date(timeIntervalSince1970: 71.2)) == 19)
        let slow = PickyTOTP(secret: sha1Key, period: 60)
        #expect(slow.secondsRemaining(at: Date(timeIntervalSince1970: 60)) == 60)
    }

    @Test func aCodeIsShownInTwoGroupsButNeverSentThatWay() {
        let totp = PickyTOTP(secret: sha1Key)
        let date = Date(timeIntervalSince1970: 59)
        #expect(totp.displayCode(at: date) == "287 082")
        #expect(totp.displayCode(at: date).replacingOccurrences(of: " ", with: "") == totp.code(at: date))
    }

    // MARK: - Setup keys

    @Test func aBase32KeyIsReadInAnyCaseWithTheSpacingSitesGiveIt() throws {
        let key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
        #expect(PickyBase32.decode(key) == sha1Key)
        #expect(PickyBase32.decode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq") == sha1Key)
        #expect(PickyBase32.decode("GEZDGNBV-GY3TQOJQ-GEZDGNBV-GY3TQOJQ====") == sha1Key)
        #expect(PickyBase32.encode(sha1Key) == key)
    }

    @Test func aKeyPastedWithLineBreaksAndNoBreakSpacesIsStillTheKey() {
        // Copied from a web page or a PDF: carriage returns, tabs, and the no-break space (U+00A0) come along.
        #expect(PickyBase32.decode("GEZDGNBV\r\nGY3TQOJQ\u{00A0}GEZDGNBV\tGY3TQOJQ\r\n") == sha1Key)
    }

    @Test func textThatIsNotBase32IsNotAKey() {
        #expect(PickyBase32.decode("") == nil)
        #expect(PickyBase32.decode("   ") == nil)
        #expect(PickyBase32.decode("JBSWY3DP1") == nil) // 1 is not in the alphabet
        #expect(PickyBase32.decode("not a key!") == nil)
        #expect(PickyTOTP.parse("https://example.com/setup") == .failure(.notAKey))
    }

    @Test func aBareKeyMakesTheDefaultSixDigitThirtySecondSha1Code() throws {
        let totp = try PickyTOTP.parse("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").get()
        #expect(totp.digits == 6 && totp.period == 30 && totp.algorithm == .sha1 && totp.issuer == nil)
        #expect(totp.code(at: Date(timeIntervalSince1970: 59)) == "287082")
    }

    // MARK: - otpauth links

    @Test func anOtpauthLinkCarriesTheIssuerAccountAndTheNumbersTheSiteChose() throws {
        let link = "otpauth://totp/GitHub:me%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=GitHub&algorithm=SHA256&digits=8&period=60"
        let totp = try PickyTOTP.parse(link).get()
        #expect(totp.issuer == "GitHub" && totp.account == "me@example.com")
        #expect(totp.algorithm == .sha256 && totp.digits == 8 && totp.period == 60)
        #expect(totp.secret == sha1Key)
    }

    @Test func theIssuerParameterWinsOverTheLabelsAndEitherAloneIsEnough() throws {
        #expect(try PickyTOTP.parse("otpauth://totp/Old:me?secret=JBSWY3DP&issuer=New").get().issuer == "New")
        #expect(try PickyTOTP.parse("otpauth://totp/Acme:me?secret=JBSWY3DP").get().issuer == "Acme")
        let bare = try PickyTOTP.parse("otpauth://totp/me?secret=JBSWY3DP").get()
        #expect(bare.issuer == nil && bare.account == "me")
    }

    @Test func linksThatAreNotTimeBasedOrNotSupportedAreRefusedWithTheirReason() {
        #expect(PickyTOTP.parse("otpauth://hotp/x?secret=JBSWY3DP&counter=1") == .failure(.notTimeBased))
        #expect(PickyTOTP.parse("otpauth-migration://offline?data=CjEKCkhlbGxvId6tvu8SGAoGZ2l0aHViEgZnaXRodWIgASgBMAIQARgBIAA%3D") == .failure(.migrationExport))
        #expect(PickyTOTP.parse("otpauth://totp/x?secret=JBSWY3DP&digits=9") == .failure(.unsupported))
        #expect(PickyTOTP.parse("otpauth://totp/x?secret=JBSWY3DP&digits=5") == .failure(.unsupported))
        #expect(PickyTOTP.parse("otpauth://totp/x?secret=JBSWY3DP&algorithm=MD5") == .failure(.unsupported))
        #expect(PickyTOTP.parse("otpauth://totp/x?secret=JBSWY3DP&period=0") == .failure(.unsupported))
        #expect(PickyTOTP.parse("otpauth://totp/x") == .failure(.invalidSecret))
        #expect(PickyTOTP.parse("otpauth://totp/x?secret=not-base32!") == .failure(.invalidSecret))
    }

    @Test func aLabelIsDecodedOnceSoALiteralPercentSequenceInAnAccountSurvives() throws {
        let totp = try PickyTOTP.parse("otpauth://totp/Acme:a%253Ab?secret=JBSWY3DP").get()
        #expect(totp.issuer == "Acme" && totp.account == "a%3Ab")
        // And it is stored and read back as the same account, not one with a colon in it.
        #expect(try PickyTOTP.parse(totp.normalizedLink).get().account == "a%3Ab")
    }

    @Test func theSameKeyInAnySpellingIsStoredAsTheSameLink() throws {
        let spellings = [
            "otpauth://totp/GitHub:me@example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=GitHub",
            "otpauth://totp/GitHub%3Ame%40example.com?issuer=GitHub&secret=gezd%20gnbv%20gy3t%20qojq%20gezd%20gnbv%20gy3t%20qojq&digits=6&period=30&algorithm=sha1",
        ]
        let links = try spellings.map { try PickyTOTP.parse($0).get().normalizedLink }
        #expect(links[0] == links[1])
        // What is stored reads back as the same setup.
        let again = try PickyTOTP.parse(links[0]).get()
        #expect(again == (try PickyTOTP.parse(spellings[0]).get()))
        #expect(again.normalizedLink == links[0])
    }

    // MARK: - QR codes

    @Test func aQrCodeInAnImageGivesTheKeyItCarries() throws {
        let link = "otpauth://totp/AWS:ops@example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=AWS"
        let file = try PickyVaultTestQR.writeFile(for: link)
        defer { try? FileManager.default.removeItem(at: file) }
        let totp = try PickyQRReader.totp(inFileAt: file).get()
        #expect(totp.secret == sha1Key && totp.issuer == "AWS" && totp.account == "ops@example.com")
        // The same image as a pasted picture.
        let image = try #require(NSImage(contentsOf: file))
        #expect(try PickyQRReader.totp(in: image).get() == totp)
    }

    @Test func anImageWithoutAQrCodeSaysSoAndAQrThatIsNotAKeySaysWhatItIs() throws {
        let blank = try PickyVaultTestQR.blankFile()
        defer { try? FileManager.default.removeItem(at: blank) }
        #expect(PickyQRReader.totp(inFileAt: blank) == .failure(.noQR))

        let web = try PickyVaultTestQR.writeFile(for: "https://example.com/setup")
        defer { try? FileManager.default.removeItem(at: web) }
        #expect(PickyQRReader.totp(inFileAt: web) == .failure(.notAKey(.notAKey)))

        let hotp = try PickyVaultTestQR.writeFile(for: "otpauth://hotp/x?secret=JBSWY3DP&counter=1")
        defer { try? FileManager.default.removeItem(at: hotp) }
        #expect(PickyQRReader.totp(inFileAt: hotp) == .failure(.notAKey(.notTimeBased)))
    }

    @Test func aFileThatIsNotAnImageIsToldApartFromAnImageWithoutAQrCode() throws {
        let notAnImage = FileManager.default.temporaryDirectory.appendingPathComponent("picky-vault-test-\(UUID().uuidString).txt")
        try Data("not an image".utf8).write(to: notAnImage)
        defer { try? FileManager.default.removeItem(at: notAnImage) }
        #expect(PickyQRReader.totp(inFileAt: notAnImage) == .failure(.unreadable))
        #expect(PickyVaultOtpInput.totp(fromFileAt: notAnImage) == .failure(.imageUnreadable))
        #expect(PickyVaultOtpIssue.imageUnreadable.message != PickyVaultOtpIssue.noQR.message)
    }

    @Test func aMigrationExportIsRefusedWithItsOwnReason() throws {
        let export = try PickyVaultTestQR.writeFile(for: "otpauth-migration://offline?data=CjEKCkhlbGxvId6tvu8SGAoGZ2l0aHViEgZnaXRodWIgASgBMAIQARgBIAA%3D")
        defer { try? FileManager.default.removeItem(at: export) }
        #expect(PickyQRReader.totp(inFileAt: export) == .failure(.notAKey(.migrationExport)))
    }

    // MARK: - What the dialog reads

    @Test func whatIsPastedOrDroppedBecomesAKeyOrAnExplainedFailure() throws {
        #expect(throws: Never.self) { try PickyVaultOtpInput.totp(fromText: " GEZDGNBVGY3TQOJQ \n").get() }
        let notAKey = PickyVaultOtpInput.totp(fromText: "hello, there!")
        #expect(notAKey == .failure(.key(.notAKey)))
        // Every reason has a sentence of its own.
        let reasons: [PickyVaultOtpIssue] = [.noQR, .imageUnreadable, .dropUnreadable, .clipboardEmpty, .key(.notAKey), .key(.notTimeBased), .key(.migrationExport), .key(.unsupported), .key(.invalidSecret)]
        #expect(Set(reasons.map(\.message)).count == reasons.count)
    }
}
