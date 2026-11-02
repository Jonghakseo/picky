//
//  PickyHubGithubCardPresentation.swift
//  Picky
//
//  What the Hub's GitHub card shows for the Host's connector state (docs/github-connector-plan.md 4): the state label,
//  the one status line, the progress bar or the one-time code panel, the "PR 따라가기" switch, the `gh` source line, and
//  the buttons. Pure, so every state can be checked without rendering. Every state keeps an icon and words, so none
//  relies on color. The card says one thing per state and offers one main action.
//

import Foundation

/// What the Host refused when the card sent a command. Cleared when the next state arrives or the next command goes out.
nonisolated enum PickyGithubCommandError: Equatable, Sendable {
    case busy, toolMissing, notSignedIn
    /// The Host refused for another reason, or the command could not be sent.
    case other

    /// The Host's `error.code` for a GitHub command.
    init(hostCode: String) {
        switch hostCode {
        case "githubBusy": self = .busy
        case "githubToolMissing": self = .toolMissing
        case "githubNotSignedIn": self = .notSignedIn
        default: self = .other
        }
    }
}

struct PickyGithubCardPresentation: Equatable {
    enum Action: Equatable {
        case prepare, cancelInstall, retryInstall
        case login, cancelLogin, copyCodeAndOpen
        case addScopes
        case recheck

        var titleKey: String {
            switch self {
            case .prepare: "hub.github.action.prepare"
            case .retryInstall: "hub.plugins.feedback.retry"
            case .cancelInstall, .cancelLogin: "common.cancel"
            case .login: "hub.github.action.login"
            case .copyCodeAndOpen: "hub.github.action.copyAndOpen"
            case .addScopes: "hub.github.action.addScopes"
            case .recheck: "hub.github.action.recheck"
            }
        }

        var role: PickyHubButtonRole {
            switch self {
            case .cancelInstall, .cancelLogin: .secondary
            default: .primary
            }
        }

        var systemImage: String? { self == .copyCodeAndOpen ? "arrow.up.right" : nil }
    }

    typealias StatusLine = PickyConnectorCardPresentation.StatusLine

    struct ActionButton: Equatable {
        let action: Action
        var isBusy = false
        var isEnabled = true
    }

    struct Install: Equatable {
        /// Nil while the size is not known: the bar shows no value.
        let fraction: Double?
        let text: String
    }

    struct CodePanel: Equatable {
        let purpose: PickyGithubLoginSession.Purpose
        /// Nil for the moment between starting the login and `gh` printing the code.
        let code: String?
        let expiresAt: Date
    }

    let stateLabel: PickyConnectorCardPresentation.StateLabel?
    let statusLine: StatusLine?
    let install: Install?
    let codePanel: CodePanel?
    /// The master switch; nil unless the card is connected.
    let watching: Bool?
    /// "gh 2.99.0 · Homebrew".
    let toolLine: String?
    let actions: [ActionButton]

    /// `update` is nil before the Host has said anything (no connection yet, or the first look at `gh` is still running).
    /// `watchingOverride` is the switch position the user just chose and the Host has not confirmed yet.
    static func make(
        update: PickyGithubConnectorUpdate?,
        commandError: PickyGithubCommandError? = nil,
        watchingOverride: Bool? = nil,
        now: Date,
        locale: Locale = LocaleManager.nonisolatedEffectiveLocale,
        timeZone: TimeZone = .current
    ) -> PickyGithubCardPresentation {
        guard let update else { return checking() }
        let commandLine = commandError.map { StatusLine(tone: .error, message: message(for: $0)) }
        let tool = toolLine(update.tool)

        switch update.state {
        case .checking:
            return checking()

        case .notInstalled:
            return PickyGithubCardPresentation(
                stateLabel: nil,
                statusLine: commandLine ?? StatusLine(tone: .neutral, message: L10n.t("hub.github.status.notInstalled")),
                install: nil, codePanel: nil, watching: nil, toolLine: nil,
                actions: [.init(action: .prepare)]
            )

        case .installing:
            return PickyGithubCardPresentation(
                stateLabel: connectingLabel(L10n.t("hub.github.state.connecting")),
                statusLine: commandLine,
                install: install(update.install, locale: locale),
                codePanel: nil, watching: nil, toolLine: nil,
                actions: [.init(action: .prepare, isBusy: true), .init(action: .cancelInstall)]
            )

        case .installFailed:
            return PickyGithubCardPresentation(
                stateLabel: nil,
                statusLine: commandLine ?? StatusLine(tone: .error, message: failureMessage(update.failure, fallbackKind: .install)),
                install: nil, codePanel: nil, watching: nil, toolLine: nil,
                actions: [.init(action: .retryInstall)]
            )

        case .signedOut:
            return PickyGithubCardPresentation(
                stateLabel: nil,
                statusLine: commandLine ?? loginFailureLine(update.failure) ?? StatusLine(tone: .neutral, message: L10n.t("hub.github.status.signedOut")),
                install: nil, codePanel: nil, watching: nil, toolLine: tool,
                actions: [.init(action: .login)]
            )

        case .signingIn:
            let session = update.loginSession
            let adding = session?.purpose == .scopes
            let label = L10n.t(adding ? "hub.github.state.addingScopes" : "hub.github.state.connecting")
            let ready = session?.code != nil && session?.url != nil
            return PickyGithubCardPresentation(
                stateLabel: connectingLabel(label),
                statusLine: commandLine,
                install: nil,
                codePanel: session.map { .init(purpose: $0.purpose, code: $0.code, expiresAt: $0.expiresAt) },
                watching: nil, toolLine: tool,
                actions: [.init(action: .copyCodeAndOpen, isEnabled: ready), .init(action: .cancelLogin)]
            )

        case .missingScopes:
            let line = StatusLine(
                tone: .warning,
                message: update.login.map { L10n.t("hub.github.status.missingScopes.account", $0) } ?? L10n.t("hub.github.status.missingScopes")
            )
            return PickyGithubCardPresentation(
                stateLabel: .init(
                    systemImage: "person.badge.key",
                    text: L10n.t("hub.github.state.missingScopes"),
                    accessibilityText: L10n.t("hub.github.state.missingScopes"),
                    tone: .warning
                ),
                statusLine: commandLine ?? loginFailureLine(update.failure) ?? line,
                install: nil, codePanel: nil, watching: nil, toolLine: tool,
                actions: [.init(action: .addScopes)]
            )

        case .connected:
            let label: PickyConnectorCardPresentation.StateLabel
            if let login = update.login {
                label = .init(
                    systemImage: "checkmark.circle.fill",
                    text: "@\(login)",
                    accessibilityText: L10n.t("hub.github.state.connected.account", login),
                    tone: .success
                )
            } else {
                let text = L10n.t("hub.connectors.state.connected")
                label = .init(systemImage: "checkmark.circle.fill", text: text, accessibilityText: text, tone: .success)
            }
            let throttle = throttleLine(update.throttledUntil, mode: update.throttleMode, now: now, locale: locale, timeZone: timeZone)
            // One line. A stopped watch (no automatic reads until a time) outranks the account note; a slowed one does not.
            return PickyGithubCardPresentation(
                stateLabel: label,
                statusLine: commandLine ?? (update.throttleMode == .stopped ? throttle : nil) ?? accountChangeLine(update.accountChanged) ?? throttle,
                install: nil, codePanel: nil,
                watching: watchingOverride ?? update.watching,
                toolLine: tool,
                actions: []
            )

        case .statusFailed:
            return PickyGithubCardPresentation(
                stateLabel: .init(
                    systemImage: "exclamationmark.triangle.fill",
                    text: L10n.t("hub.github.state.statusFailed"),
                    accessibilityText: L10n.t("hub.github.state.statusFailed"),
                    tone: .warning
                ),
                statusLine: commandLine ?? StatusLine(tone: .error, message: failureMessage(update.failure, fallbackKind: .status)),
                install: nil, codePanel: nil, watching: nil, toolLine: tool,
                actions: [.init(action: .recheck)]
            )
        }
    }

    // MARK: - Pieces

    private static func checking() -> PickyGithubCardPresentation {
        PickyGithubCardPresentation(
            stateLabel: connectingLabel(L10n.t("hub.github.state.checking")),
            statusLine: StatusLine(tone: .neutral, message: L10n.t("hub.github.status.checking")),
            install: nil, codePanel: nil, watching: nil, toolLine: nil, actions: []
        )
    }

    private static func connectingLabel(_ text: String) -> PickyConnectorCardPresentation.StateLabel {
        .init(systemImage: "arrow.triangle.2.circlepath", text: text, accessibilityText: text, tone: .neutral)
    }

    private static func install(_ progress: PickyGithubInstallProgress?, locale: Locale) -> Install {
        guard let progress else {
            return Install(fraction: nil, text: L10n.t("hub.github.install.starting"))
        }
        switch progress.phase {
        case .downloading:
            let received = byteText(progress.receivedBytes, locale: locale)
            guard let total = progress.totalBytes, total > 0 else {
                return Install(fraction: nil, text: L10n.t("hub.github.install.downloading.noTotal", received))
            }
            let fraction = min(1, max(0, Double(progress.receivedBytes) / Double(total)))
            return Install(fraction: fraction, text: L10n.t("hub.github.install.downloading", received, byteText(total, locale: locale)))
        case .verifying:
            return Install(fraction: nil, text: L10n.t("hub.github.install.verifying"))
        case .installing:
            return Install(fraction: nil, text: L10n.t("hub.github.install.installing"))
        }
    }

    private static func byteText(_ bytes: Int, locale: Locale) -> String {
        bytes.formatted(.byteCount(style: .file).locale(locale))
    }

    /// "gh 2.99.0 · Homebrew". The Host says which `gh` it runs so a user can tell which one is meant when something fails.
    private static func toolLine(_ tool: PickyGithubTool?) -> String? {
        guard let tool else { return nil }
        let source = L10n.t("hub.github.tool.source.\(tool.source.rawValue)")
        if let version = tool.version, !version.isEmpty { return L10n.t("hub.github.tool.line", version, source) }
        return L10n.t("hub.github.tool.line.noVersion", source)
    }

    /// Only while the Host is slowing or has stopped its own reads. The time is when it looks again (or starts again).
    private static func throttleLine(
        _ until: Date?, mode: PickyGithubThrottleMode?, now: Date, locale: Locale, timeZone: TimeZone
    ) -> StatusLine? {
        guard let until, until > now else { return nil }
        let time = until.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: .current, timeZone: timeZone))
        let key = mode == .stopped ? "hub.github.status.throttled.stopped" : "hub.github.status.throttled"
        return StatusLine(tone: .neutral, message: L10n.t(key, time))
    }

    /// The active gh account changed: said once on the card (docs/github-connector-plan.md 4.5).
    private static func accountChangeLine(_ change: PickyGithubAccountChange?) -> StatusLine? {
        guard let change else { return nil }
        return StatusLine(tone: .neutral, message: L10n.t("hub.github.status.accountChanged", change.from, change.to))
    }

    /// A failed login (or scope request) leaves the card in its signed-out or missing-scopes state with the reason attached.
    private static func loginFailureLine(_ failure: PickyGithubFailure?) -> StatusLine? {
        guard let failure, failure.kind == .login else { return nil }
        return StatusLine(tone: .error, message: failureMessage(failure, fallbackKind: .login))
    }

    /// The card writes its own sentence for each code; the Host's `message` is English, for logs.
    static func failureMessage(_ failure: PickyGithubFailure?, fallbackKind: PickyGithubFailure.Kind) -> String {
        switch failure?.code {
        case .unsupportedPlatform: L10n.t("hub.github.failure.unsupportedPlatform")
        case .downloadFailed: L10n.t("hub.github.failure.downloadFailed")
        // The two ways the downloaded file can fail the check read the same to a user: it was not GitHub's build, so it is gone.
        case .checksumMismatch, .signatureInvalid: L10n.t("hub.github.failure.notVerified")
        case .extractFailed: L10n.t("hub.github.failure.extractFailed")
        case .installFailed: L10n.t("hub.github.failure.installFailed")
        case .loginFailed: L10n.t("hub.github.failure.loginFailed")
        case .loginTimedOut: L10n.t("hub.github.failure.loginTimedOut")
        case .toolTooOld: L10n.t("hub.github.failure.toolTooOld")
        case .statusFailed: L10n.t("hub.github.failure.statusFailed")
        case .other, nil:
            switch fallbackKind {
            case .install: L10n.t("hub.github.failure.installFailed")
            case .login: L10n.t("hub.github.failure.loginFailed")
            case .status: L10n.t("hub.github.failure.statusFailed")
            }
        }
    }

    static func message(for error: PickyGithubCommandError) -> String {
        switch error {
        case .busy: L10n.t("hub.github.commandError.busy")
        case .toolMissing: L10n.t("hub.github.commandError.toolMissing")
        case .notSignedIn: L10n.t("hub.github.commandError.notSignedIn")
        case .other: L10n.t("hub.github.commandError.other")
        }
    }

    // MARK: - Code panel

    /// "4:12" until `expiresAt`, never below 0:00.
    static func remainingText(until expiresAt: Date, now: Date) -> String {
        let seconds = max(0, Int(expiresAt.timeIntervalSince(now).rounded(.up)))
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    /// The one-time code can be copied and the page opened only when `gh` printed both, and the page is GitHub's own.
    static func deviceURL(_ session: PickyGithubLoginSession?) -> URL? {
        guard let url = session?.url, url.scheme?.lowercased() == "https", url.host?.lowercased() == "github.com" else { return nil }
        return url
    }
}
