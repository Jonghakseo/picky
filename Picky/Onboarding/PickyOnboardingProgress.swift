//
//  PickyOnboardingProgress.swift
//  Picky
//
//  What setup persists, and what it reads live. Only milestones are stored in
//  settings.json: whether the user started the sample practice, when the first
//  reply arrived, and how setup ended. Accounts and permissions are never
//  stored here. They are read from the real owners every time, so a grant or
//  login made earlier survives reopening without a second source of truth.
//

import Foundation

struct PickyOnboardingProgress: Codable, Equatable {
    /// How setup ended. Absent while setup is still open.
    enum Completion: String, Codable, Equatable {
        /// The settings file predates onboarding. Those users are never sent through setup.
        case legacy
        /// The user chose to start using Picky without finishing the practice request.
        case skipped
        /// The user saw the first reply and went back to the conversation.
        case firstReply
    }

    /// True once the user opened the sample page. An unfinished practice
    /// restores as a retryable practice screen and never re-sends on launch.
    var practiceStarted: Bool
    /// Timestamp of the first assistant reply to the practice request. The
    /// reply text itself stays in the conversation transcript; this date is
    /// how setup finds it again. `PickyMainAgentMessage.id` is not stable
    /// across launches, so it is never stored.
    var firstReplyDate: Date?
    var completion: Completion?

    var isCompleted: Bool { completion != nil }

    init(practiceStarted: Bool = false, firstReplyDate: Date? = nil, completion: Completion? = nil) {
        self.practiceStarted = practiceStarted
        self.firstReplyDate = firstReplyDate
        self.completion = completion
    }

    /// A fresh install that has not been through setup.
    static let fresh = PickyOnboardingProgress()
    /// A settings file written before onboarding existed.
    static let legacyCompleted = PickyOnboardingProgress(completion: .legacy)

    private enum CodingKeys: String, CodingKey {
        case practiceStarted
        case firstReplyDate
        case completion
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        practiceStarted = (try? container.decodeIfPresent(Bool.self, forKey: .practiceStarted)) ?? false
        firstReplyDate = try? container.decodeIfPresent(Date.self, forKey: .firstReplyDate)
        // A value written by a newer build counts as completed instead of
        // sending an existing user back through setup.
        if container.contains(.completion), (try? container.decodeNil(forKey: .completion)) == false {
            completion = (try? container.decode(Completion.self, forKey: .completion)) ?? .legacy
        } else {
            completion = nil
        }
    }
}

/// A snapshot of the live conditions setup depends on. The app adapter builds
/// it from the real model list, permission monitor, and speech authorization.
struct PickyOnboardingReadiness: Equatable {
    /// Whether a usable model is available. "No account" and "could not check"
    /// stay separate so the screen can say what actually happened.
    enum ModelState: Equatable {
        case checking
        case ready
        case missing
        case failed(String)
    }

    enum Permission: CaseIterable, Equatable {
        case microphone
        case speechRecognition
        case accessibility
        case screenRecording
        case screenContent
    }

    var modelState: ModelState = .checking
    var accessibility = false
    var microphone = false
    var screenRecording = false
    var screenContent = false
    var speechRecognition = false
    /// Apple speech recognition is only needed while it is the selected provider.
    var requiresSpeechRecognition = false
    /// macOS will not show its prompt again, so the only way forward is System Settings.
    var speechAuthorizationDenied = false

    /// Permissions required right now, in the order the screen lists them.
    var requiredPermissions: [Permission] {
        Permission.allCases.filter { $0 != .speechRecognition || requiresSpeechRecognition }
    }

    func isGranted(_ permission: Permission) -> Bool {
        switch permission {
        case .microphone: microphone
        case .speechRecognition: speechRecognition
        case .accessibility: accessibility
        case .screenRecording: screenRecording
        case .screenContent: screenContent
        }
    }

    var grantedCount: Int { requiredPermissions.filter(isGranted).count }
    var requiredCount: Int { requiredPermissions.count }
    var permissionsReady: Bool { grantedCount == requiredCount }
    var accountReady: Bool { modelState == .ready }

    /// The one condition every entry point checks before capturing or sending.
    var canStartRequests: Bool { accountReady && permissionsReady }

    /// Everything granted and a model available, for tests and render fixtures.
    static func allReady(requiresSpeechRecognition: Bool = false) -> PickyOnboardingReadiness {
        PickyOnboardingReadiness(
            modelState: .ready,
            accessibility: true,
            microphone: true,
            screenRecording: true,
            screenContent: true,
            speechRecognition: true,
            requiresSpeechRecognition: requiresSpeechRecognition
        )
    }
}
