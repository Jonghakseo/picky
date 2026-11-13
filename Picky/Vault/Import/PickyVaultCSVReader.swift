//
//  PickyVaultCSVReader.swift
//  Picky
//
//  Reads the file a password manager exports (docs/vault-implementation.md 11.2): RFC 4180 (quotes, a comma or a line break inside
//  quotes, `""`, CRLF, a last line without a line break), a UTF-8 byte order mark, and the columns found by their names in the
//  first line, so another manager's file reads as well when its columns are named alike. A pure function: the same bytes give the
//  same logins.
//

import Foundation

nonisolated enum PickyVaultCSVReader {
    /// The logins in `data`, in file order. A file with no `url` or no `password` column, or that is not text, is not readable.
    static func candidates(from data: Data) -> Result<[PickyVaultImportCandidate], PickyVaultImportFailure> {
        guard var text = String(data: data, encoding: .utf8) else { return .failure(.fileNotReadable) }
        if text.hasPrefix("\u{FEFF}") { text.removeFirst() }
        let rows = records(in: text)
        guard let header = rows.first else { return .failure(.fileNotReadable) }
        let names = header.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        guard let urlColumn = names.firstIndex(of: "url"), let passwordColumn = names.firstIndex(of: "password") else {
            return .failure(.fileNotReadable)
        }
        let usernameColumn = names.firstIndex(of: "username")
        let nameColumn = names.firstIndex(of: "name") ?? names.firstIndex(of: "title")

        func field(_ row: [String], _ column: Int?) -> String {
            guard let column, column < row.count else { return "" }
            return row[column]
        }
        var logins: [PickyVaultImportCandidate] = []
        for (index, row) in rows.dropFirst().enumerated() {
            // A blank line is no login: it parses as one empty field.
            if row.allSatisfy({ $0.isEmpty }) { continue }
            let name = field(row, nameColumn).trimmingCharacters(in: .whitespacesAndNewlines)
            logins.append(PickyVaultImportCandidate(
                url: field(row, urlColumn).trimmingCharacters(in: .whitespacesAndNewlines),
                username: field(row, usernameColumn),
                password: field(row, passwordColumn),
                name: name.isEmpty ? nil : name,
                recency: Int64(index)
            ))
        }
        return .success(logins)
    }

    /// The records of an RFC 4180 text. Works on unicode scalars, because "\r\n" is one Character in Swift and a quote may follow it.
    static func records(in text: String) -> [[String]] {
        var records: [[String]] = []
        var record: [String] = []
        var field = String.UnicodeScalarView()
        var inQuotes = false
        var fieldStarted = false
        var scalars = text.unicodeScalars.makeIterator()
        var pending = scalars.next()

        func endField() {
            record.append(String(field))
            field = String.UnicodeScalarView()
            fieldStarted = false
        }
        func endRecord() {
            endField()
            records.append(record)
            record = []
        }

        while let scalar = pending {
            pending = scalars.next()
            if inQuotes {
                if scalar == "\"" {
                    if pending == "\"" {
                        field.append("\"")
                        pending = scalars.next()
                    } else {
                        inQuotes = false
                    }
                } else {
                    field.append(scalar)
                }
                continue
            }
            switch scalar {
            case "\"" where !fieldStarted:
                inQuotes = true
                fieldStarted = true
            case ",":
                endField()
            case "\r":
                if pending == "\n" { pending = scalars.next() }
                endRecord()
            case "\n":
                endRecord()
            default:
                field.append(scalar)
                fieldStarted = true
            }
        }
        // The last line may end without a line break.
        if fieldStarted || !field.isEmpty || !record.isEmpty { endRecord() }
        return records
    }
}
