//
//  PickyOverlayPreferences.swift
//  Picky
//
//  Settings values for the cursor overlay: the Pi cursor buddy and the
//  speech and response bubbles next to it. Stored inside PickySettings.
//

import Foundation

/// User-configurable behavior toggles for the Pi cursor buddy overlay.
struct PickyCursorPreferences: Codable, Equatable {
    var showPiCursor: Bool
    var enableFollowSpringAnimation: Bool
    var enableIdleAnimations: Bool

    static let defaults = PickyCursorPreferences(
        showPiCursor: true,
        enableFollowSpringAnimation: true,
        enableIdleAnimations: true
    )

    enum CodingKeys: String, CodingKey {
        case showPiCursor
        case enableFollowSpringAnimation
        case enableIdleAnimations
    }

    init(
        showPiCursor: Bool,
        enableFollowSpringAnimation: Bool = true,
        enableIdleAnimations: Bool
    ) {
        self.showPiCursor = showPiCursor
        self.enableFollowSpringAnimation = enableFollowSpringAnimation
        self.enableIdleAnimations = enableIdleAnimations
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = PickyCursorPreferences.defaults
        showPiCursor = try container.decodeIfPresent(Bool.self, forKey: .showPiCursor) ?? defaults.showPiCursor
        enableFollowSpringAnimation = try container.decodeIfPresent(Bool.self, forKey: .enableFollowSpringAnimation) ?? defaults.enableFollowSpringAnimation
        enableIdleAnimations = try container.decodeIfPresent(Bool.self, forKey: .enableIdleAnimations) ?? defaults.enableIdleAnimations
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(showPiCursor, forKey: .showPiCursor)
        try container.encode(enableFollowSpringAnimation, forKey: .enableFollowSpringAnimation)
        try container.encode(enableIdleAnimations, forKey: .enableIdleAnimations)
    }
}

struct PickyOverlayBubblePreferences: Codable, Equatable {
    var showUserSpeechRecognitionBubble: Bool
    var showPickyResponseBubble: Bool

    static let defaults = PickyOverlayBubblePreferences(
        showUserSpeechRecognitionBubble: true,
        showPickyResponseBubble: true
    )

    enum CodingKeys: String, CodingKey {
        case showUserSpeechRecognitionBubble
        case showPickyResponseBubble
    }

    init(
        showUserSpeechRecognitionBubble: Bool,
        showPickyResponseBubble: Bool
    ) {
        self.showUserSpeechRecognitionBubble = showUserSpeechRecognitionBubble
        self.showPickyResponseBubble = showPickyResponseBubble
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = PickyOverlayBubblePreferences.defaults
        showUserSpeechRecognitionBubble = try container.decodeIfPresent(Bool.self, forKey: .showUserSpeechRecognitionBubble)
            ?? defaults.showUserSpeechRecognitionBubble
        showPickyResponseBubble = try container.decodeIfPresent(Bool.self, forKey: .showPickyResponseBubble)
            ?? defaults.showPickyResponseBubble
    }
}
