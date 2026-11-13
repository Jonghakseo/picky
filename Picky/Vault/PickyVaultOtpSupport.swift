//
//  PickyVaultOtpSupport.swift
//  Picky
//
//  Everything the Hub needs around a login's OTP besides the codes themselves (`PickyTOTP`): reading a setup key from what the user
//  gives (a pasted key or link, an image with a QR, the clipboard, the screen), what the "OTP added" preview shows, the sentence for
//  each way reading can fail, and the message that hands OTP registration to the main agent or a Pickle (docs/vault-implementation.md
//  10.5). Nothing here keeps a seed: a view holds one only while its dialog is open.
//

import AppKit
import CoreImage
import Foundation
import ScreenCaptureKit

// MARK: - Reading a setup key

/// Why no OTP could be read from what the user gave.
enum PickyVaultOtpIssue: Error, Equatable, Sendable {
    /// The image has no QR code.
    case noQR
    /// The file or picture could not be opened as an image.
    case imageUnreadable
    /// What was dropped on the zone could not be loaded at all.
    case dropUnreadable
    /// Something was read, but it is not a time-based key Vault makes codes from.
    case key(PickyTOTPError)
    /// The clipboard has neither an image nor text.
    case clipboardEmpty
    /// The screen could not be captured. Carries the sentence for the user.
    case screen(String)

    var message: String {
        switch self {
        case .noQR: L10n.t("vault.otp.error.noQR")
        case .imageUnreadable: L10n.t("vault.otp.error.imageUnreadable")
        case .dropUnreadable: L10n.t("vault.otp.error.dropUnreadable")
        case .clipboardEmpty: L10n.t("vault.otp.error.clipboardEmpty")
        case .screen(let message): message
        case .key(let error):
            switch error {
            case .notAKey: L10n.t("vault.otp.error.notAKey")
            case .notTimeBased: L10n.t("vault.otp.error.notTimeBased")
            case .migrationExport: L10n.t("vault.otp.error.migrationExport")
            case .unsupported: L10n.t("vault.otp.error.unsupported")
            case .invalidSecret: L10n.t("vault.otp.error.invalidSecret")
            }
        }
    }
}

enum PickyVaultOtpInput {
    /// A setup key or an `otpauth://totp/` link typed or pasted.
    static func totp(fromText text: String) -> Result<PickyTOTP, PickyVaultOtpIssue> {
        PickyTOTP.parse(text).mapError { .key($0) }
    }

    /// The first QR in an image the user dropped, picked, or pasted.
    static func totp(fromImage image: NSImage) -> Result<PickyTOTP, PickyVaultOtpIssue> {
        PickyQRReader.totp(in: image).mapError(issue)
    }

    static func totp(fromFileAt url: URL) -> Result<PickyTOTP, PickyVaultOtpIssue> {
        PickyQRReader.totp(inFileAt: url).mapError(issue)
    }

    /// What the clipboard was read as, so the dialog can say "QR code read" or "Setup key read" for what it did.
    enum PasteboardOrigin: Equatable, Sendable {
        case image
        case text
    }

    /// What the clipboard holds: a screenshot's QR first (a capture to the clipboard can be pasted right away), otherwise text.
    /// `origin` is what was read, whether or not it made a key; absent when the clipboard held nothing to read.
    static func read(fromPasteboard pasteboard: NSPasteboard) -> (result: Result<PickyTOTP, PickyVaultOtpIssue>, origin: PasteboardOrigin?) {
        if let image = NSImage(pasteboard: pasteboard), image.isValid {
            return (totp(fromImage: image), .image)
        }
        if let text = pasteboard.string(forType: .string), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return (totp(fromText: text), .text)
        }
        return (.failure(.clipboardEmpty), nil)
    }

    /// True when the clipboard has something to read, so "Paste" can say there is nothing before it is pressed.
    static func pasteboardHasContent(_ pasteboard: NSPasteboard) -> Bool {
        if pasteboard.canReadObject(forClasses: [NSImage.self], options: nil) { return true }
        return pasteboard.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }

    private nonisolated static func issue(_ error: PickyQRReadError) -> PickyVaultOtpIssue {
        switch error {
        case .noQR: .noQR
        case .unreadable: .imageUnreadable
        case .notAKey(let reason): .key(reason)
        }
    }
}

// MARK: - Preview

/// What the dialog shows once a key was read: who it is for, how it makes codes, and the code now.
struct PickyVaultOtpPreview: Equatable, Sendable {
    let totp: PickyTOTP

    var issuer: String? { totp.issuer }
    var account: String? { totp.account }

    /// "Time-based · 6 digits · every 30 s"
    var methodText: String { L10n.t("vault.otp.method", Int64(totp.digits), Int64(totp.period)) }

    func code(at date: Date) -> String { totp.displayCode(at: date) }
    func secondsRemaining(at date: Date) -> Int { totp.secondsRemaining(at: date) }
}

// MARK: - Reading the screen

/// "Find the QR on my screen": one capture of every display through the screen-capture path the app already has (the Screen
/// Recording permission it already needs for a request's screenshots, nothing new), with Picky's own windows left out so the dialog
/// does not cover the QR. The capture stays in memory; only the QR's text is kept.
@MainActor
enum PickyVaultScreenQRFinder {
    static func find() async -> Result<PickyTOTP, PickyVaultOtpIssue> {
        // Do not raise the system's permission prompt from a button about something else: without the permission, say so.
        guard CGPreflightScreenCaptureAccess() else {
            return .failure(.screen(PickyScreenCaptureFailure.permissionDenied.userMessage))
        }
        do {
            let content = try await PickySystemPermissionGateway.shared.screenShareableContent()
            guard !content.displays.isEmpty else { return .failure(.screen(PickyScreenCaptureFailure.noDisplay.userMessage)) }
            let own = content.applications.filter { $0.bundleIdentifier == Bundle.main.bundleIdentifier }
            var messages: [String] = []
            for display in content.displays {
                let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
                let configuration = SCStreamConfiguration()
                // The display's own pixels: a QR on a 5K screen is small, and a downscaled capture would lose it.
                let mode = CGDisplayCopyDisplayMode(display.displayID)
                configuration.width = max(display.width, mode?.pixelWidth ?? display.width)
                configuration.height = max(display.height, mode?.pixelHeight ?? display.height)
                configuration.showsCursor = false
                let image = try await PickySystemPermissionGateway.shared.captureScreenshot(contentFilter: filter, configuration: configuration)
                let found = await Task.detached { PickyQRReader.messages(in: CIImage(cgImage: image)) }.value
                messages.append(contentsOf: found)
            }
            return PickyQRReader.totp(fromMessages: messages).mapError { error in
                switch error {
                case .noQR: .noQR
                case .unreadable: .imageUnreadable
                case .notAKey(let reason): .key(reason)
                }
            }
        } catch {
            let failure = PickyScreenCaptureFailure(error: error, hasScreenRecordingPermission: CGPreflightScreenCaptureAccess())
            return .failure(.screen(failure?.userMessage ?? L10n.t("vault.otp.error.screen")))
        }
    }
}

// MARK: - Handing registration to an agent

/// Who sets the OTP up for the user.
enum PickyVaultOtpDelegate: Equatable, Sendable {
    /// The main agent, in the conversation.
    case main
    /// A new Pickle, for an item only Pickles may use.
    case pickle

    /// Picky is asked when the item lets it use the login; an item only Pickles may use goes to a Pickle.
    init(subject: PickyVaultSubject) {
        self = subject == .pickle ? .pickle : .main
    }
}

enum PickyVaultOtpHandoff {
    /// The first message of the agent that registers the OTP. English, like the other bundled guides, with the reply language
    /// named. It never asks the agent to write the setup key anywhere, and it stops at recovery codes for the user.
    static func instruction(itemName: String, hosts: [String], locale: Locale) -> String {
        let language = locale.language.languageCode?.identifier == "ko" ? "Korean" : "English"
        let sites = hosts.isEmpty ? "the item's site" : hosts.joined(separator: ", ")
        return """
        Set up 2-step verification with a one-time password (OTP) for the Vault login named "\(itemName)" (site: \(sites)), and register it in Picky's Vault so Picky can make the codes.

        Work in the user's Google Chrome with the picky-chrome skill (`picky chrome`). Find the Vault item with `vault_list`.

        1. Open the site's 2-step verification (authenticator app) settings. If the site asks you to sign in first, sign in with `vault_browser_fill` using the Vault item; never ask the user for the password.
        2. When the page shows a QR code for an authenticator app, register it with `vault_otp_enroll`. Picky reads the QR and keeps the key on this Mac. If an authenticator app is already in use for this site, the site may issue a new key and the old app's codes stop; the user is asked before you register.
        3. The site then asks for a confirmation code. Enter it with `vault_browser_fill` using its `otp` field, then confirm.
        4. Never write the setup key, the QR's text, or any code in the conversation or in a file.
        5. If the site shows recovery codes, leave them on the screen, tell the user to save them somewhere safe, and stop. Do not copy them.

        Whenever the user has to act (a CAPTCHA, choosing an account, a device prompt), stop, say exactly what to do in Chrome, and continue once they say it is done. If the page looks different from these steps, read the page and find the equivalent control.

        When finished, tell the user in one or two sentences that the OTP is registered for this login.

        Reply language: \(language).
        """
    }

    /// The line the conversation shows as the user's bubble in place of the English instruction.
    static func displayLine(itemName: String) -> String {
        String(L10n.t("vault.otp.delegate.bubble", itemName).prefix(200))
    }

    /// The message to the main agent: neutral context, like a question about a meeting. Its source is `text`, so the main turn it
    /// starts counts as the user's own (the Vault's approval for it offers the full set of choices; docs/vault-implementation.md
    /// 5.1), which it is: the user pressed the button.
    static func mainSubmission(itemName: String, hosts: [String], locale: Locale, now: Date = Date()) -> PickyAgentSubmission {
        let text = instruction(itemName: itemName, hosts: hosts, locale: locale)
        let context = PickyContextPacket(
            id: "context-\(UUID().uuidString)",
            source: "text",
            capturedAt: now,
            transcript: text,
            selectedText: nil,
            cwd: nil,
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: [],
            displayTranscript: displayLine(itemName: itemName)
        )
        return PickyAgentSubmission(transcript: text, context: context)
    }
}

/// What the Hub does to hand OTP registration over, and to follow it. The page supplies these from the app's objects; a Hub without
/// them (unit tests, renders) passes none and the dialog draws no hand-over button.
struct PickyHubVaultActions {
    /// Sends the registration to the agent for `item` and returns who took it (a Pickle's id when it is a Pickle).
    var delegateOtp: (PickyVaultItem) async throws -> PickyVaultOtpDelegation
    var openConversation: () -> Void
    var openPickle: (String) -> Void
    /// Reads a QR from the screen. Absent where the capture path is not wired.
    var findQROnScreen: (() async -> Result<PickyTOTP, PickyVaultOtpIssue>)?
}

enum PickyVaultOtpDelegation: Equatable, Sendable {
    case main
    case pickle(String)
}
