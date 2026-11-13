//
//  PickyTOTP.swift
//  Picky
//
//  The one-time codes of Vault (docs/vault-implementation.md 10.1). RFC 6238 time-based codes (SHA-1, SHA-256, SHA-512, six to eight
//  digits, any period), the Base32 a setup key is written in, and the `otpauth://totp/` link a QR carries. The seed never leaves
//  the app: the app computes a code and gives the Host only that, so everything here is pure and holds no state.
//

import CoreImage
import CryptoKit
import AppKit
import Foundation

// MARK: - Base32

nonisolated enum PickyBase32 {
    private static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    private static let values: [Character: UInt8] = Dictionary(uniqueKeysWithValues: alphabet.enumerated().map { ($0.element, UInt8($0.offset)) })

    /// RFC 4648 Base32, any case. Whitespace of any kind (a line break, a no-break space), hyphens, and `=` padding (which setup keys
    /// are grouped with) are ignored; any other character, or an empty key, is not a key.
    static func decode(_ text: String) -> Data? {
        var bytes: [UInt8] = []
        var buffer: UInt32 = 0
        var bits = 0
        var sawCharacter = false
        for character in text.uppercased() {
            if character.isWhitespace || character == "-" || character == "=" { continue }
            guard let value = values[character] else { return nil }
            sawCharacter = true
            buffer = (buffer << 5) | UInt32(value)
            bits += 5
            if bits >= 8 {
                bits -= 8
                bytes.append(UInt8((buffer >> UInt32(bits)) & 0xFF))
                buffer &= (1 << UInt32(bits)) - 1
            }
        }
        guard sawCharacter, !bytes.isEmpty else { return nil }
        return Data(bytes)
    }

    /// Unpadded, uppercase: the form the stored link carries.
    static func encode(_ data: Data) -> String {
        var result = ""
        var buffer: UInt32 = 0
        var bits = 0
        for byte in data {
            buffer = (buffer << 8) | UInt32(byte)
            bits += 8
            while bits >= 5 {
                bits -= 5
                result.append(alphabet[Int((buffer >> UInt32(bits)) & 0x1F)])
            }
            buffer &= (1 << UInt32(bits)) - 1
        }
        if bits > 0 { result.append(alphabet[Int((buffer << UInt32(5 - bits)) & 0x1F)]) }
        return result
    }
}

// MARK: - TOTP

/// Why a link or a key is not a code Vault can make. The messages for the user are in `PickyVaultErrorText`.
nonisolated enum PickyTOTPError: Error, Equatable, Sendable {
    /// Not an `otpauth://` link, and not a Base32 key either.
    case notAKey
    /// `otpauth://hotp/` (a counter, not the clock).
    case notTimeBased
    /// Google Authenticator's export of several accounts (`otpauth-migration://`).
    case migrationExport
    /// An algorithm, a number of digits, or a period this build does not make.
    case unsupported
    /// The secret is missing or is not Base32.
    case invalidSecret
}

nonisolated struct PickyTOTP: Equatable, Sendable {
    enum Algorithm: String, Equatable, Sendable {
        case sha1 = "SHA1"
        case sha256 = "SHA256"
        case sha512 = "SHA512"
    }

    static let defaultPeriod = 30
    static let defaultDigits = 6
    static let digitsRange = 6...8
    static let periodRange = 1...300

    let secret: Data
    let algorithm: Algorithm
    let digits: Int
    let period: Int
    let issuer: String?
    let account: String?

    init(secret: Data, algorithm: Algorithm = .sha1, digits: Int = defaultDigits, period: Int = defaultPeriod, issuer: String? = nil, account: String? = nil) {
        self.secret = secret
        self.algorithm = algorithm
        self.digits = digits
        self.period = period
        self.issuer = issuer
        self.account = account
    }

    // MARK: Codes

    /// The code at `date`: RFC 6238's TOTP with the Unix time divided by the period as the counter.
    func code(at date: Date) -> String {
        let counter = UInt64(max(0, floor(date.timeIntervalSince1970 / Double(period))))
        return Self.hotp(secret: secret, counter: counter, algorithm: algorithm, digits: digits)
    }

    /// Whole seconds the code at `date` still holds, 1 through `period`.
    func secondsRemaining(at date: Date) -> Int {
        let elapsed = date.timeIntervalSince1970.truncatingRemainder(dividingBy: Double(period))
        return max(1, min(period, Int((Double(period) - max(0, elapsed)).rounded(.up))))
    }

    /// The code in the groups a person copies from ("482 913"); the groups are plain spaces, never part of the value sent.
    func displayCode(at date: Date) -> String {
        let code = code(at: date)
        let half = (code.count + 1) / 2
        return "\(code.prefix(half)) \(code.dropFirst(half))"
    }

    /// RFC 4226's HMAC-based code with dynamic truncation (RFC 6238 uses it with the time step as the counter).
    static func hotp(secret: Data, counter: UInt64, algorithm: Algorithm, digits: Int) -> String {
        var message = counter.bigEndian
        let data = Data(bytes: &message, count: MemoryLayout<UInt64>.size)
        let key = SymmetricKey(data: secret)
        let mac: [UInt8]
        switch algorithm {
        case .sha1: mac = Array(HMAC<Insecure.SHA1>.authenticationCode(for: data, using: key))
        case .sha256: mac = Array(HMAC<SHA256>.authenticationCode(for: data, using: key))
        case .sha512: mac = Array(HMAC<SHA512>.authenticationCode(for: data, using: key))
        }
        let offset = Int(mac[mac.count - 1] & 0x0F)
        let binary = (UInt32(mac[offset] & 0x7F) << 24) | (UInt32(mac[offset + 1]) << 16) | (UInt32(mac[offset + 2]) << 8) | UInt32(mac[offset + 3])
        var modulus: UInt32 = 1
        for _ in 0..<digits { modulus *= 10 }
        let value = String(binary % modulus)
        return String(repeating: "0", count: max(0, digits - value.count)) + value
    }

    // MARK: Reading

    /// What the user pasted or a QR carried: an `otpauth://totp/` link, or a bare setup key (Base32, with the usual defaults).
    static func parse(_ text: String) -> Result<PickyTOTP, PickyTOTPError> {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lowered = trimmed.lowercased()
        if lowered.hasPrefix("otpauth-migration://") { return .failure(.migrationExport) }
        if lowered.hasPrefix("otpauth://") { return parseLink(trimmed) }
        guard !trimmed.contains("://"), let secret = PickyBase32.decode(trimmed) else { return .failure(.notAKey) }
        return .success(PickyTOTP(secret: secret))
    }

    private static func parseLink(_ text: String) -> Result<PickyTOTP, PickyTOTPError> {
        guard let components = URLComponents(string: text), components.scheme?.lowercased() == "otpauth" else { return .failure(.notAKey) }
        guard components.host?.lowercased() == "totp" else {
            return .failure(components.host?.lowercased() == "hotp" ? .notTimeBased : .unsupported)
        }
        var query: [String: String] = [:]
        for item in components.queryItems ?? [] {
            // The first occurrence wins, as authenticator apps read it.
            if query[item.name.lowercased()] == nil, let value = item.value { query[item.name.lowercased()] = value }
        }
        guard let rawSecret = query["secret"], let secret = PickyBase32.decode(rawSecret) else { return .failure(.invalidSecret) }

        let algorithm: Algorithm
        if let name = query["algorithm"] {
            guard let known = Algorithm(rawValue: name.uppercased()) else { return .failure(.unsupported) }
            algorithm = known
        } else {
            algorithm = .sha1
        }
        var digits = defaultDigits
        if let raw = query["digits"] {
            guard let value = Int(raw), digitsRange.contains(value) else { return .failure(.unsupported) }
            digits = value
        }
        var period = defaultPeriod
        if let raw = query["period"] {
            guard let value = Int(raw), periodRange.contains(value) else { return .failure(.unsupported) }
            period = value
        }

        // The label is `Issuer:account` or `account`; the `issuer` parameter wins over the label's prefix. `path` is already decoded
        // once; decoding it again would turn a literal `%3A` in an account into a colon.
        var label = components.path
        if label.hasPrefix("/") { label.removeFirst() }
        var labelIssuer: String?
        var account = label
        if let colon = label.firstIndex(of: ":") {
            labelIssuer = String(label[..<colon]).trimmingCharacters(in: .whitespaces)
            account = String(label[label.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
        }
        let issuer = (query["issuer"] ?? labelIssuer).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0.trimmingCharacters(in: .whitespaces) }
        return .success(PickyTOTP(
            secret: secret, algorithm: algorithm, digits: digits, period: period,
            issuer: issuer, account: account.isEmpty ? nil : account
        ))
    }

    /// The link the Keychain keeps: `otpauth://totp/Issuer:account?secret=…&issuer=…&algorithm=…&digits=…&period=…`. The same key
    /// read from any spelling of it gives the same link.
    var normalizedLink: String {
        var components = URLComponents()
        components.scheme = "otpauth"
        components.host = "totp"
        let label = [issuer, account].compactMap { $0 }.joined(separator: ":")
        components.percentEncodedPath = "/" + (label.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) ?? "")
        var items = [URLQueryItem(name: "secret", value: PickyBase32.encode(secret))]
        if let issuer { items.append(URLQueryItem(name: "issuer", value: issuer)) }
        items.append(URLQueryItem(name: "algorithm", value: algorithm.rawValue))
        items.append(URLQueryItem(name: "digits", value: String(digits)))
        items.append(URLQueryItem(name: "period", value: String(period)))
        components.queryItems = items
        return components.string ?? ""
    }
}

// MARK: - QR

/// Reads the text of a QR code in an image, with CoreImage (no Vision).
nonisolated enum PickyQRReader {
    /// Every QR code's text in the image, in the order the detector found them. Empty when there is none.
    static func messages(in image: CIImage) -> [String] {
        guard let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]) else { return [] }
        return detector.features(in: image).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
    }

    /// Nil when the file is not an image this build can open (as opposed to an image with no QR code, which is an empty list).
    static func messages(inFileAt url: URL) -> [String]? {
        guard let image = CIImage(contentsOf: url) else { return nil }
        return messages(in: image)
    }

    static func messages(in image: NSImage) -> [String]? {
        guard let tiff = image.tiffRepresentation, let ciImage = CIImage(data: tiff) else { return nil }
        return messages(in: ciImage)
    }

    /// The setup the first QR code of the image carries. A QR that is not a time-based key (a web address, an export of several
    /// accounts) says why it is not one.
    static func totp(inFileAt url: URL) -> Result<PickyTOTP, PickyQRReadError> {
        guard let found = messages(inFileAt: url) else { return .failure(.unreadable) }
        return result(for: found)
    }

    static func totp(in image: NSImage) -> Result<PickyTOTP, PickyQRReadError> {
        guard let found = messages(in: image) else { return .failure(.unreadable) }
        return result(for: found)
    }

    /// The setup the first usable text among `messages` (what QR codes carried) holds.
    static func totp(fromMessages messages: [String]) -> Result<PickyTOTP, PickyQRReadError> {
        result(for: messages)
    }

    private static func result(for messages: [String]) -> Result<PickyTOTP, PickyQRReadError> {
        guard !messages.isEmpty else { return .failure(.noQR) }
        var firstFailure: PickyTOTPError?
        for message in messages {
            // A bare Base32-looking word in an unrelated QR is not a key: only an otpauth link counts as one here.
            guard message.lowercased().hasPrefix("otpauth") else { firstFailure = firstFailure ?? .notAKey; continue }
            switch PickyTOTP.parse(message) {
            case .success(let totp): return .success(totp)
            case .failure(let error): firstFailure = firstFailure ?? error
            }
        }
        return .failure(.notAKey(firstFailure ?? .notAKey))
    }
}

nonisolated enum PickyQRReadError: Error, Equatable, Sendable {
    /// The file or picture could not be opened as an image.
    case unreadable
    /// The image has no QR code.
    case noQR
    /// A QR code was found, but it is not a time-based key.
    case notAKey(PickyTOTPError)
}
