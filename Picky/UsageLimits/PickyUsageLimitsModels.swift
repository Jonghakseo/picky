//
//  PickyUsageLimitsModels.swift
//  Picky
//
//  Wire models for `getUsageLimits` -> `usageLimitsResult` plus the shared
//  presentation rules used by the Hub cards, the menu bar items, and the HUD
//  context popover, so all three describe a limit the same way.
//

import AppKit
import Foundation
import SwiftUI

enum PickyUsageLimitsProviderID: String, Codable, CaseIterable, Identifiable {
    case anthropic
    case openaiCodex = "openai-codex"

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .anthropic: "Claude"
        case .openaiCodex: "ChatGPT"
        }
    }

    /// Template SVG in the asset catalog.
    var logoAssetName: String {
        switch self {
        case .anthropic: "ProviderClaudeLogo"
        case .openaiCodex: "ProviderOpenAILogo"
        }
    }

    var statusURL: URL {
        switch self {
        case .anthropic: URL(string: "https://status.claude.com")!
        case .openaiCodex: URL(string: "https://status.openai.com")!
        }
    }

    var dashboardURL: URL {
        switch self {
        case .anthropic: URL(string: "https://claude.ai/settings/usage")!
        case .openaiCodex: URL(string: "https://chatgpt.com/settings/usage?tab=overview")!
        }
    }

    /// Subscription whose limits a model run counts against. Model ids arrive
    /// bare (`claude-opus-4-5`) or provider-qualified (`openai-codex/gpt-5.1`).
    static func forModel(_ rawModel: String?) -> PickyUsageLimitsProviderID? {
        guard let rawModel else { return nil }
        let lowered = rawModel.lowercased()
        let parts = lowered.split(separator: "/").map(String.init)
        if parts.count > 1, let provider = parts.first {
            if provider == "anthropic" { return .anthropic }
            if provider == "openai-codex" { return .openaiCodex }
            return nil
        }
        let leaf = parts.last ?? lowered
        if leaf.hasPrefix("claude") { return .anthropic }
        if leaf.hasPrefix("gpt") || leaf.contains("codex") { return .openaiCodex }
        return nil
    }
}

struct PickyUsageLimitWindow: Codable, nonisolated Equatable {
    let usedPercent: Double
    let resetsAt: Date?

    var remainingPercent: Int { Int(max(0, min(100, 100 - usedPercent)).rounded()) }

    /// The share shown in `mode`. Used is the complement of the rounded
    /// remaining share, so both views always add up to 100.
    func displayPercent(_ mode: PickyUsageLimitDisplayMode) -> Int {
        switch mode {
        case .remaining: remainingPercent
        case .used: 100 - remainingPercent
        }
    }

    func displayFraction(_ mode: PickyUsageLimitDisplayMode) -> Double {
        Double(displayPercent(mode)) / 100
    }
}

/// Whether plan limits read as what is left or what was used. Only the text,
/// the bar fill, and the pace tick follow it; tone and the pace warning keep
/// judging the remaining share so the same situation always warns the same way.
enum PickyUsageLimitDisplayMode: String, CaseIterable, Identifiable {
    case remaining, used

    var id: String { rawValue }
}

struct PickyUsageLimitResets: Codable, nonisolated Equatable {
    let available: Int
    let nextExpiresAt: Date?
}

/// A weekly allowance one model draws from inside the weekly window, such as Claude's "Fable".
struct PickyUsageLimitModelWindow: Codable, Equatable, Identifiable {
    /// The provider's display name for the model.
    let model: String
    let usedPercent: Double
    let resetsAt: Date?

    var id: String { model }
    var window: PickyUsageLimitWindow { PickyUsageLimitWindow(usedPercent: usedPercent, resetsAt: resetsAt) }
}

/// Resets that refill one model's allowance and leave the rest of the weekly window as it is.
struct PickyUsageLimitModelResets: Codable, Equatable, Identifiable {
    let model: String
    let available: Int
    let nextExpiresAt: Date?

    var id: String { model }
    var resets: PickyUsageLimitResets { PickyUsageLimitResets(available: available, nextExpiresAt: nextExpiresAt) }
}

struct PickyCodexCredits: Codable, Equatable {
    let balance: Double?
    let availability: String
}

struct PickyCodexCreditPresentation: Equatable {
    let balanceText: String
    let statusText: String

    init(_ credits: PickyCodexCredits?) {
        if let balance = credits?.balance {
            let format = FloatingPointFormatStyle<Double>.number
                .precision(.fractionLength(0...3)).rounded(rule: .down)
                .locale(LocaleManager.nonisolatedEffectiveLocale)
            let amount = balance > 0 && balance < 0.001 ? "<" + format.format(0.001) : format.format(balance)
            balanceText = L10n.t("usageLimits.credits.remaining", amount)
        } else {
            balanceText = L10n.t("usageLimits.credits.noBalance")
        }
        if credits?.balance == 0 {
            statusText = L10n.t("usageLimits.credits.empty")
        } else if credits?.availability == "blocked" {
            statusText = L10n.t("usageLimits.credits.blocked")
        } else if credits?.availability == "available", let balance = credits?.balance, balance > 0 {
            statusText = L10n.t("usageLimits.credits.available")
        } else {
            statusText = L10n.t("usageLimits.credits.unknown")
        }
    }
}

struct PickyUsageLimitsProvider: Codable, nonisolated Equatable, Identifiable {
    let provider: PickyUsageLimitsProviderID
    let plan: String?
    /// Last successful check.
    let checkedAt: Date?
    /// Present when the latest check failed; the windows then hold the last known values.
    var errorMessage: String?
    let session: PickyUsageLimitWindow?
    let weekly: PickyUsageLimitWindow?
    /// Resets that refill the whole weekly window. A model's own resets are in `modelResets`.
    let resets: PickyUsageLimitResets?
    /// Absent when the provider reports no per-model allowance, and from an older daemon.
    var models: [PickyUsageLimitModelWindow]? = nil
    var modelResets: [PickyUsageLimitModelResets]? = nil
    var credits: PickyCodexCredits? = nil

    var creditPresentation: PickyCodexCreditPresentation? {
        guard provider == .openaiCodex else { return nil }
        return PickyCodexCreditPresentation(isStale ? nil : credits)
    }

    var id: String { provider.rawValue }
    var isStale: Bool { errorMessage != nil }
}

/// One stored sign-in of a provider, the one in use included. Listed even on a free plan or after a failed check.
struct PickyUsageLimitsAccount: Codable, Equatable, Identifiable {
    let provider: PickyUsageLimitsProviderID
    let accountId: String
    let label: String?
    let name: String?
    let active: Bool
    let plan: String?
    let checkedAt: Date?
    @PickyDaemonErrorText var errorMessage: String?
    /// The stored sign-in stopped working; the user has to sign in again.
    let needsLogin: Bool
    let session: PickyUsageLimitWindow?
    let weekly: PickyUsageLimitWindow?
    var models: [PickyUsageLimitModelWindow]? = nil

    var id: String { "\(provider.rawValue)#\(accountId)" }
}

struct PickyUsageLimitsSnapshot: Codable, nonisolated Equatable {
    let checkedAt: Date
    /// The account in use of each subscribed provider.
    let providers: [PickyUsageLimitsProvider]
    /// Every stored sign-in. Absent from a daemon that keeps a single sign-in per provider.
    var accounts: [PickyUsageLimitsAccount]? = nil

    func accounts(of id: PickyUsageLimitsProviderID) -> [PickyUsageLimitsAccount] {
        (accounts ?? []).filter { $0.provider == id }
    }

    func account(_ accountId: String, of id: PickyUsageLimitsProviderID) -> PickyUsageLimitsAccount? {
        accounts?.first { $0.provider == id && $0.accountId == accountId }
    }

    func provider(_ id: PickyUsageLimitsProviderID) -> PickyUsageLimitsProvider? {
        providers.first { $0.provider == id }
    }
}

/// Reply to `getUsageLimits`. `snapshot` is present only on success.
nonisolated struct PickyUsageLimitsResultEvent: Decodable, Equatable {
    let commandId: String
    let ok: Bool
    @PickyDaemonErrorText var errorMessage: String?
    let snapshot: PickyUsageLimitsSnapshot?
}

// MARK: - Presentation

enum PickyUsageLimitWindowKind {
    case session, weekly

    var length: TimeInterval {
        switch self {
        case .session: 5 * 3600
        case .weekly: 7 * 24 * 3600
        }
    }
}

/// Where the remaining share would be if usage were spread evenly until the reset.
struct PickyUsageLimitPace: Equatable {
    /// Even-pace remaining share, 0...1.
    let expectedRemainingFraction: Double
    /// Remaining share trails even pace by more than the tolerance.
    let isAhead: Bool

    /// A few points of slack keep the warning from flickering on normal bursts.
    static let tolerancePercent = 5.0

    init?(window: PickyUsageLimitWindow?, kind: PickyUsageLimitWindowKind, now: Date) {
        guard let window, let resetsAt = window.resetsAt else { return nil }
        let left = resetsAt.timeIntervalSince(now)
        guard left > 0, left <= kind.length else { return nil }
        expectedRemainingFraction = left / kind.length
        isAhead = Double(window.remainingPercent) < expectedRemainingFraction * 100 - Self.tolerancePercent
    }
}

enum PickyUsageLimitTone: Equatable {
    case normal, warning, danger, unknown

    /// Remaining share drives the tone: 30% or less warns, 10% or less is critical.
    init(window: PickyUsageLimitWindow?) {
        guard let window else { self = .unknown; return }
        switch window.remainingPercent {
        case ...10: self = .danger
        case ...30: self = .warning
        default: self = .normal
        }
    }
}

enum PickyUsageResetDeadlineTone: Equatable {
    case later, withinWeek, within48Hours

    init(expiresAt: Date, now: Date) {
        let interval = expiresAt.timeIntervalSince(now)
        if interval <= 48 * 3600 { self = .within48Hours }
        else if interval <= 7 * 24 * 3600 { self = .withinWeek }
        else { self = .later }
    }
}

enum PickyUsageLimitsPresentation {
    /// "80% 남음" / "20% 사용".
    static func valueText(_ window: PickyUsageLimitWindow?, mode: PickyUsageLimitDisplayMode) -> String {
        guard let window else { return "—" }
        switch mode {
        case .remaining: return L10n.t("usageLimits.remaining", window.displayPercent(mode))
        case .used: return L10n.t("usageLimits.used", window.displayPercent(mode))
        }
    }

    /// Bare percentage for the menu bar.
    static func shortValueText(_ window: PickyUsageLimitWindow?, mode: PickyUsageLimitDisplayMode) -> String {
        guard let window else { return "—" }
        return "\(window.displayPercent(mode))%"
    }

    /// Where the even-pace tick sits on a bar drawn in `mode`.
    static func paceMarker(_ pace: PickyUsageLimitPace?, mode: PickyUsageLimitDisplayMode) -> Double? {
        guard let pace else { return nil }
        switch mode {
        case .remaining: return pace.expectedRemainingFraction
        case .used: return 1 - pace.expectedRemainingFraction
        }
    }

    static func paceHelp(_ pace: PickyUsageLimitPace, mode: PickyUsageLimitDisplayMode) -> String {
        let percent = Int(((paceMarker(pace, mode: mode) ?? 0) * 100).rounded())
        switch mode {
        case .remaining: return L10n.t("usageLimits.pace.help", percent)
        case .used: return L10n.t("usageLimits.pace.help.used", percent)
        }
    }

    /// "27분 후 초기화" / "Resets in 27m". Unknown reset times say so instead of guessing.
    static func resetText(_ window: PickyUsageLimitWindow?, now: Date) -> String {
        guard let window else { return L10n.t("usageLimits.noData") }
        guard let resetsAt = window.resetsAt else { return L10n.t("usageLimits.reset.unknown") }
        return L10n.t("usageLimits.reset.in", durationText(until: resetsAt, now: now))
    }

    static func durationText(until date: Date, now: Date) -> String {
        let totalMinutes = max(1, Int((date.timeIntervalSince(now) / 60).rounded(.up)))
        let days = totalMinutes / (24 * 60)
        let hours = (totalMinutes % (24 * 60)) / 60
        let minutes = totalMinutes % 60
        if days > 0 {
            return hours > 0 ? L10n.t("usageLimits.duration.daysHours", days, hours) : L10n.t("usageLimits.duration.days", days)
        }
        if hours > 0 {
            return minutes > 0 ? L10n.t("usageLimits.duration.hoursMinutes", hours, minutes) : L10n.t("usageLimits.duration.hours", hours)
        }
        return L10n.t("usageLimits.duration.minutes", minutes)
    }

    static func resetsText(_ resets: PickyUsageLimitResets?) -> String {
        guard let resets else { return L10n.t("usageLimits.noData") }
        return resets.available > 0 ? L10n.t("usageLimits.resets.available", resets.available) : L10n.t("usageLimits.resets.none")
    }

    static func checkedText(_ provider: PickyUsageLimitsProvider, now: Date) -> String {
        guard let checkedAt = provider.checkedAt else { return L10n.t("usageLimits.checked.never") }
        let minutes = Int(now.timeIntervalSince(checkedAt) / 60)
        if provider.isStale {
            return minutes < 1 ? L10n.t("usageLimits.checked.staleJustNow") : L10n.t("usageLimits.checked.staleMinutes", minutes)
        }
        return minutes < 1 ? L10n.t("usageLimits.checked.justNow") : L10n.t("usageLimits.checked.minutes", minutes)
    }
}
