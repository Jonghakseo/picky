//
//  PickyHubOnboardingNextSteps.swift
//  Picky
//
//  Two optional next steps after the first answer: speak a request, or hand
//  longer work to a Pickle. They sit at the end of the conversation while it is
//  still new, and neither sends anything. Each one only asks the app to open
//  the place where the user takes that step.
//

import SwiftUI

enum PickyHubOnboardingNextStepsPolicy {
    /// Past this many messages from the user the conversation is no longer a first one.
    static let maximumUserMessages = 2

    /// Shown while the conversation still contains the first answer: the assistant
    /// message the onboarding store recorded by its time. A conversation reset
    /// removes that message, so the suggestion does not come back after "New
    /// session". The conversation must also still be short. A Task or a Pickle
    /// handoff means the user already found the second step.
    static func isVisible(firstReplyDate: Date?, items: [PickyMainConversationTimelineItem]) -> Bool {
        guard let firstReplyDate,
              PickyHubConversationReplyTarget.itemID(for: firstReplyDate, in: items) != nil else { return false }
        var userMessages = 0
        for item in items {
            switch item {
            case .message(let message):
                if message.role == .user { userMessages += 1 }
            case .task, .decision:
                return false
            }
        }
        return userMessages <= maximumUserMessages
    }
}

/// Observes the onboarding store itself, so the transcript above it does not
/// re-render when the first-request milestone flips.
struct PickyHubOnboardingNextStepsGate: View {
    @ObservedObject var onboarding: PickyOnboardingStore
    let items: [PickyMainConversationTimelineItem]
    var onOpenVoicePractice: (() -> Void)?
    var onPrepareFirstPickle: (() -> Void)?

    var body: some View {
        if PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: onboarding.firstReplyDate, items: items) {
            PickyHubOnboardingNextSteps(
                onOpenVoicePractice: onOpenVoicePractice,
                onPrepareFirstPickle: onPrepareFirstPickle
            )
        }
    }
}

struct PickyHubOnboardingNextSteps: View {
    var onOpenVoicePractice: (() -> Void)?
    var onPrepareFirstPickle: (() -> Void)?
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    /// Two cards share a row only while each keeps a readable measure. Text
    /// has no useful ideal width, so this reads the column instead of ViewThatFits.
    private var sitsSideBySide: Bool { contentWidth >= 600 * fontScale }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.onboarding.next.title")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .accessibilityAddTraits(.isHeader)
            if sitsSideBySide {
                // Equal height: the shorter card stretches to the taller one.
                HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) { cards }
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) { cards }
            }
            Text("hub.onboarding.menuBarHint")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
        // The whole conversation column, not the reading measure of a message.
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var cards: some View {
        if let onOpenVoicePractice {
            PickyHubNextStepCard(
                systemImage: "mic",
                title: "hub.onboarding.next.voice.title",
                detail: "hub.onboarding.next.voice.detail",
                action: onOpenVoicePractice
            )
        }
        if let onPrepareFirstPickle {
            PickyHubNextStepCard(
                systemImage: "square.stack.3d.up",
                title: "hub.onboarding.next.pickle.title",
                detail: "hub.onboarding.next.pickle.detail",
                action: onPrepareFirstPickle
            )
        }
    }
}

private struct PickyHubNextStepCard: View {
    let systemImage: String
    let title: LocalizedStringKey
    let detail: LocalizedStringKey
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Image(systemName: systemImage)
                        .pickyFont(size: 14, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.action)
                        .accessibilityHidden(true)
                    Text(title)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                }
                Text(detail)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(PickyHubTheme.Spacing.field)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .pickyHubCard(
                fill: isHovering ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.surface,
                border: isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.card)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
    }
}
