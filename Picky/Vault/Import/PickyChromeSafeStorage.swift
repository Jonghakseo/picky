//
//  PickyChromeSafeStorage.swift
//  Picky
//
//  How Chrome on macOS protects the passwords in its `Login Data` file, which the import undoes (docs/vault-implementation.md
//  11.2). Chrome keeps one secret in the Keychain (generic password, service `Chrome Safe Storage`, account `Chrome`), derives an
//  AES key from it with PBKDF2-HMAC-SHA1 (salt `saltysalt`, 1003 rounds, 16 bytes), and stores each password as `v10` followed by
//  its AES-128-CBC encryption (an IV of 16 spaces, PKCS7 padding). Chrome documents none of this, so a change on its side ends in
//  `formatChanged` (nothing could be read) and the user falls back to an exported file.
//
//  The Keychain read is a seam (`PickyChromeSafeStorageKeyProviding`): the real one makes macOS ask the user, which blocks until
//  they answer, so it must run off the main actor; a test injects the secret.
//

import CommonCrypto
import Foundation
import Security

nonisolated enum PickyChromeSafeStorageCrypto {
    private static let salt = Data("saltysalt".utf8)
    private static let rounds: UInt32 = 1003
    private static let keyLength = kCCKeySizeAES128
    private static let versionPrefix = Data("v10".utf8)
    private static let iv = Data(repeating: 0x20, count: kCCBlockSizeAES128)

    /// The AES key Chrome derives from the Keychain's secret. Nil only if CommonCrypto refuses the call.
    static func derivedKey(from secret: Data) -> Data? {
        var key = Data(count: keyLength)
        let status = key.withUnsafeMutableBytes { keyBytes in
            secret.withUnsafeBytes { secretBytes in
                salt.withUnsafeBytes { saltBytes in
                    CCKeyDerivationPBKDF(
                        CCPBKDFAlgorithm(kCCPBKDF2),
                        secretBytes.bindMemory(to: Int8.self).baseAddress, secret.count,
                        saltBytes.bindMemory(to: UInt8.self).baseAddress, salt.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA1), rounds,
                        keyBytes.bindMemory(to: UInt8.self).baseAddress, keyLength
                    )
                }
            }
        }
        return status == kCCSuccess ? key : nil
    }

    /// Whether `blob` is in the `v10` storage version, the only one this reads.
    static func isVersion10(_ blob: Data) -> Bool { blob.starts(with: versionPrefix) }

    /// The password `blob` holds, or nil when it is not `v10`, did not decrypt with `key`, or is not text.
    static func decrypt(_ blob: Data, key: Data) -> String? {
        guard isVersion10(blob), key.count == keyLength else { return nil }
        let encrypted = blob.dropFirst(versionPrefix.count)
        guard !encrypted.isEmpty, encrypted.count % kCCBlockSizeAES128 == 0 else { return nil }
        var plain = Data(count: encrypted.count + kCCBlockSizeAES128)
        var produced = 0
        let capacity = plain.count
        let status = plain.withUnsafeMutableBytes { plainBytes in
            encrypted.withUnsafeBytes { encryptedBytes in
                key.withUnsafeBytes { keyBytes in
                    iv.withUnsafeBytes { ivBytes in
                        CCCrypt(
                            CCOperation(kCCDecrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                            keyBytes.baseAddress, keyLength, ivBytes.baseAddress,
                            encryptedBytes.baseAddress, encrypted.count,
                            plainBytes.baseAddress, capacity, &produced
                        )
                    }
                }
            }
        }
        guard status == kCCSuccess else { return nil }
        return String(data: plain.prefix(produced), encoding: .utf8)
    }
}

/// Where the Keychain's `Chrome Safe Storage` secret comes from.
nonisolated protocol PickyChromeSafeStorageKeyProviding: Sendable {
    /// The secret's bytes. Throws `keychainDenied` when the user refuses the Keychain's window and `keychainKeyMissing` when
    /// there is no such item. May block for as long as the user takes to answer: call it off the main actor.
    func safeStorageSecret() throws -> Data
}

nonisolated struct PickyChromeKeychainKeyProvider: PickyChromeSafeStorageKeyProviding {
    static let service = "Chrome Safe Storage"
    static let account = "Chrome"

    func safeStorageSecret() throws -> Data {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: Self.account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var found: CFTypeRef?
        // Not while Vault has the Keychain's prompts turned off for a moment: this read needs its prompt.
        let status = PickyKeychainPromptGate.shared.call(askingUser: true) { SecItemCopyMatching(query as CFDictionary, &found) }
        switch status {
        case errSecSuccess:
            guard let data = found as? Data, !data.isEmpty else { throw PickyVaultImportFailure.keychainKeyMissing }
            return data
        case errSecItemNotFound:
            throw PickyVaultImportFailure.keychainKeyMissing
        default:
            // The user's "Deny" (errSecUserCanceled, errSecAuthFailed) and a Keychain that cannot ask (locked, no interaction) all
            // end the same way for the user: Picky was not given the key.
            throw PickyVaultImportFailure.keychainDenied
        }
    }
}
