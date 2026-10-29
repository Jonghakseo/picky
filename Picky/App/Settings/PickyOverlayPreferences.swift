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

/// Text size of the reply bubble next to the cursor. Four fixed steps instead of
/// a free scale: the bubble follows the cursor and can hold up to 16 lines, so
/// every allowed size has to be checked against the screen edge.
enum PickyCursorBubbleTextSize: String, Codable, CaseIterable, Equatable {
    case small
    case standard
    case large
    case extraLarge

    var fontSize: CGFloat {
        switch self {
        case .small: 12
        case .standard: 13
        case .large: 15
        case .extraLarge: 17
        }
    }

    var titleKey: String {
        switch self {
        case .small: "settings.cursorBubbles.textSize.small"
        case .standard: "settings.cursorBubbles.textSize.standard"
        case .large: "settings.cursorBubbles.textSize.large"
        case .extraLarge: "settings.cursorBubbles.textSize.extraLarge"
        }
    }
}

struct PickyOverlayBubblePreferences: Codable, Equatable {
    var showUserSpeechRecognitionBubble: Bool
    var showPickyResponseBubble: Bool
    var responseTextSize: PickyCursorBubbleTextSize

    static let defaults = PickyOverlayBubblePreferences(
        showUserSpeechRecognitionBubble: true,
        showPickyResponseBubble: true,
        responseTextSize: .standard
    )

    enum CodingKeys: String, CodingKey {
        case showUserSpeechRecognitionBubble
        case showPickyResponseBubble
        case responseTextSize
    }

    init(
        showUserSpeechRecognitionBubble: Bool,
        showPickyResponseBubble: Bool,
        responseTextSize: PickyCursorBubbleTextSize = .standard
    ) {
        self.showUserSpeechRecognitionBubble = showUserSpeechRecognitionBubble
        self.showPickyResponseBubble = showPickyResponseBubble
        self.responseTextSize = responseTextSize
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = PickyOverlayBubblePreferences.defaults
        showUserSpeechRecognitionBubble = try container.decodeIfPresent(Bool.self, forKey: .showUserSpeechRecognitionBubble)
            ?? defaults.showUserSpeechRecognitionBubble
        showPickyResponseBubble = try container.decodeIfPresent(Bool.self, forKey: .showPickyResponseBubble)
            ?? defaults.showPickyResponseBubble
        // An unknown step written by a newer build falls back instead of failing the file.
        responseTextSize = (try? container.decodeIfPresent(PickyCursorBubbleTextSize.self, forKey: .responseTextSize))
            ?? defaults.responseTextSize
    }
}
