//
//  PickyGmailSetup.swift
//  Picky
//
//  Gmail connects through an OAuth client in the user's own Google Cloud
//  project (docs/connectors.md "Gmail"). The user creates that client by hand
//  with the steps in the setup dialog, or hands the work to a Pickle, which
//  drives the Cloud console in Chrome (`picky chrome`), saves the client with
//  `picky gmail-client`, and signs in with `picky gmail-connect`.
//

import Foundation

enum PickyGmailSetup {
    /// The console pages of the four manual steps, in order.
    enum ConsolePage: CaseIterable {
        case createProject
        case enableGmailAPI
        case consentScreen
        case createClient

        var url: URL {
            switch self {
            case .createProject: URL(string: "https://console.cloud.google.com/projectcreate")!
            case .enableGmailAPI: URL(string: "https://console.cloud.google.com/apis/library/gmail.googleapis.com")!
            case .consentScreen: URL(string: "https://console.cloud.google.com/auth/overview")!
            case .createClient: URL(string: "https://console.cloud.google.com/auth/clients/create")!
            }
        }
    }

    /// The first message of the setup Pickle. English, like other bundled guides, with the reply language named.
    static func pickleInstruction(locale: Locale) -> String {
        let language = locale.language.languageCode?.identifier == "ko" ? "Korean" : "English"
        return """
        Set up Gmail for Picky on this Mac, then connect it.

        Why: Gmail's Google API scopes are restricted, so Picky's shared Google client cannot request them. Picky connects Gmail through an OAuth client in the user's own Google Cloud project instead. Only the user uses that client, and mail still goes only to this Mac.

        Work in the user's Google Chrome with the picky-chrome skill (`picky chrome`). Open new background tabs; do not touch the user's other tabs. Close the tabs you opened when you finish.

        1. Open https://console.cloud.google.com/ and find which Google accounts are signed in. If there is more than one, ask the user which account should own the Gmail connection (the account whose Gmail Picky should read) before going on.
        2. Create a new project named "picky-gmail" (add a short suffix if the id is taken). Do not reuse or change any existing project. Never enable billing.
        3. In that project, enable the Gmail API: https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=<project-id>
        4. Set up Google Auth Platform: https://console.cloud.google.com/auth/overview?project=<project-id>. App name "Picky Gmail", user support email and contact email: the chosen account. Audience: External. Accept the user data policy and create.
        5. On the Audience page, press "Publish app" and confirm, so the status is "In production". In "Testing", Google signs the user out every 7 days. Do not submit the app for verification; it is for this user only.
        6. Create an OAuth client: https://console.cloud.google.com/auth/clients/create?project=<project-id>. Application type "Desktop app", name "Picky Mac". Download its JSON file.
        7. Run `picky gmail-client <path to the downloaded JSON>`. If it says the file is the wrong type, create a Desktop app client again.
        8. Run `picky gmail-connect > /tmp/picky-gmail-connect.log 2>&1 &`, wait a few seconds, and read the sign-in URL from the log. Open it in a new Chrome tab and choose the account from step 1. Google shows "Google hasn't verified this app": that is expected for the user's own client. Choose Advanced, then "Go to … (unsafe)". The consent page then lists two Gmail items (read and compose); both must be allowed, so check both boxes, then continue. Check the log says "Gmail connected". If it reports that Gmail was only partly allowed, run the command again and allow both items.
        9. Delete the downloaded client JSON file. Picky keeps the client in the macOS Keychain.

        If Google or the console says the action is blocked by the organization or an administrator, stop and tell the user Gmail cannot be set up with that account, and suggest a personal Google account.

        Whenever the user has to act (a password, 2-Step Verification, choosing an account, first-time Google Cloud terms), stop, tell them exactly what to do in Chrome, and continue once they say it is done. If a console page looks different from these steps, read the page and find the equivalent control rather than guessing.

        When finished, tell the user in two or three sentences that Gmail is connected and which account and project it uses.

        Reply language: \(language).
        """
    }
}

/// Starts the Gmail setup Pickle: an empty Pickle in the default folder, the setup instruction as its first message,
/// and the Pickle opened in the HUD. Mirrors Quick Start's launch without touching Quick Start's resume record.
@MainActor
final class PickyGmailSetupPickleLauncher {
    enum LaunchError: LocalizedError {
        case notProjected

        var errorDescription: String? { L10n.t("hub.quickStart.error.notProjected") }
    }

    private let sessions: PickySessionListViewModel
    private let defaultCwd: () -> String
    private let openPickle: (String) -> Void
    private let projectionTimeoutNanoseconds: UInt64
    /// The first message. The Gmail setup's by default; Vault's OTP registration starts a Pickle the same way with its own.
    private let instruction: () -> String

    init(
        sessions: PickySessionListViewModel,
        defaultCwd: @escaping () -> String,
        openPickle: @escaping (String) -> Void,
        projectionTimeoutNanoseconds: UInt64 = 20_000_000_000,
        instruction: (() -> String)? = nil
    ) {
        self.sessions = sessions
        self.defaultCwd = defaultCwd
        self.openPickle = openPickle
        self.projectionTimeoutNanoseconds = projectionTimeoutNanoseconds
        self.instruction = instruction ?? { PickyGmailSetup.pickleInstruction(locale: LocaleManager.shared.effectiveLocale) }
    }

    /// The new Pickle's id. Throws when it could not be created or the first message was refused.
    func start() async throws -> String {
        let sessionID = try await sessions.createEmptyPickleSession(cwd: defaultCwd())
        let deadline = DispatchTime.now().uptimeNanoseconds + projectionTimeoutNanoseconds
        while !sessions.sessions.contains(where: { $0.id == sessionID }) {
            guard DispatchTime.now().uptimeNanoseconds < deadline else { throw LaunchError.notProjected }
            try await Task.sleep(nanoseconds: 120_000_000)
        }
        try await sessions.followUp(
            text: instruction(),
            sessionID: sessionID,
            requireAcknowledgement: true
        )
        openPickle(sessionID)
        return sessionID
    }

}
