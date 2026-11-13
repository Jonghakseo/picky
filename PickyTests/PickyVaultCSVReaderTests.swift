//
//  PickyVaultCSVReaderTests.swift
//  PickyTests
//
//  The file a password manager exports, read the way the import needs it (docs/vault-implementation.md 11.2): the columns are found
//  by name, quoting follows RFC 4180, and a file that is not a table of logins is refused instead of guessed at.
//

import Foundation
import Testing
@testable import Picky

struct PickyVaultCSVReaderTests {
    private func logins(_ text: String) throws -> [PickyVaultImportCandidate] {
        try PickyVaultCSVReader.candidates(from: Data(text.utf8)).get()
    }

    @Test func aGooglePasswordManagerExportReadsEveryLoginInFileOrder() throws {
        let file = "name,url,username,password,note\r\n"
            + "github.com,https://github.com/login,me@example.com,pw-one,\r\n"
            + "Figma,https://www.figma.com/,me@example.com,pw-two,my note\r\n"
        let read = try logins(file)

        #expect(read.map(\.url) == ["https://github.com/login", "https://www.figma.com/"])
        #expect(read.map(\.username) == ["me@example.com", "me@example.com"])
        #expect(read.map(\.password) == ["pw-one", "pw-two"])
        #expect(read.map(\.name) == ["github.com", "Figma"])
        // The later row counts as the more recent one.
        #expect(read[0].recency < read[1].recency)
    }

    @Test func quotedValuesKeepTheirCommasLineBreaksAndQuotes() throws {
        let file = "name,url,username,password\n"
            + "\"Acme, Inc.\",https://acme.example/,\"first.last@example.com\",\"p,w\"\"x\"\"\nline2\"\n"
        let read = try logins(file)

        #expect(read.count == 1)
        #expect(read[0].name == "Acme, Inc.")
        #expect(read[0].password == "p,w\"x\"\nline2")
    }

    @Test func aByteOrderMarkBlankLinesAndALastLineWithoutALineBreakAreAllRight() throws {
        let file = "\u{FEFF}url,username,password\r\n\r\nhttps://a.example/,u1,p1\r\n\r\nhttps://b.example/,u2,p2"
        let read = try logins(file)

        #expect(read.map(\.url) == ["https://a.example/", "https://b.example/"])
        #expect(read.map(\.password) == ["p1", "p2"])
        // No name column: the login has no name of its own.
        #expect(read.allSatisfy { $0.name == nil })
    }

    @Test func columnsAreFoundByNameWhateverTheirOrderOrCase() throws {
        let file = "Password,Title,Username,URL,Notes\nsecret-1,Work site,me,https://work.example/,\n"
        let read = try logins(file)

        #expect(read.count == 1)
        #expect(read[0].password == "secret-1" && read[0].username == "me" && read[0].url == "https://work.example/")
        // `title` stands for the name when there is no `name` column.
        #expect(read[0].name == "Work site")
    }

    @Test func aShortRowKeepsWhatItHasAndTheRestIsEmpty() throws {
        let read = try logins("url,username,password\nhttps://a.example/,only-a-user\n")

        #expect(read.count == 1)
        #expect(read[0].username == "only-a-user" && read[0].password == "")
    }

    @Test func aFileWithoutAnAddressOrPasswordColumnIsNotReadable() {
        #expect(PickyVaultCSVReader.candidates(from: Data("name,username,password\na,b,c\n".utf8)) == .failure(.fileNotReadable))
        #expect(PickyVaultCSVReader.candidates(from: Data("name,url,username\na,https://a.example/,b\n".utf8)) == .failure(.fileNotReadable))
        #expect(PickyVaultCSVReader.candidates(from: Data()) == .failure(.fileNotReadable))
        // Bytes that are not text at all.
        #expect(PickyVaultCSVReader.candidates(from: Data([0xFF, 0xFE, 0x00, 0xC3, 0x28])) == .failure(.fileNotReadable))
    }

    @Test func aFileWithOnlyAHeaderHasNoLogins() throws {
        #expect(try logins("name,url,username,password,note\r\n").isEmpty)
    }

    @Test func aPasswordNeverAppearsInTheDescriptionOfALogin() throws {
        let read = try logins("url,username,password\nhttps://a.example/,u,hunter2-fixture\n")

        #expect(!"\(read[0])".contains("hunter2-fixture"))
        #expect(!String(reflecting: read[0]).contains("hunter2-fixture"))
    }
}
