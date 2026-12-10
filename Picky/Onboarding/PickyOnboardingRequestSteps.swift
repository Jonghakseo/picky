//
//  PickyOnboardingRequestSteps.swift
//  Picky
//
//  Step 3: the first request. Ready summary, the sample-page practice, the
//  failed state, and the first reply. The sample preview is an illustration of
//  the page that opens in the browser. The reply shown here is only ever the
//  real reply the store matched to the practice request, never sample text.
//

import SwiftUI

// MARK: - Ready

struct PickyOnboardingReadyStep: View {
    @ObservedObject var store: PickyOnboardingStore
    @ObservedObject var oauth: PickyPiOAuthLoginController
    var loginItemController: PickyLoginItemController?
    let actions: PickyOnboardingActions

    private var connectedNames: [String] {
        PickyPiOAuthLoginProvider.allCases.compactMap { provider in
            guard case .configured = oauth.status(for: provider) else { return nil }
            let name = switch provider {
            case .openAICodex: L10n.t("onboarding.account.chatgpt.name")
            case .anthropic: L10n.t("onboarding.account.claude.name")
            case .googleAIUltra: L10n.t("settings.oauth.provider.googleAiUltra.title")
            }
            // Setup skipped the sign-in for this one; say where the sign-in came from.
            let takenFromPi = oauth.accounts(for: provider).first(where: \.active)?.importedFromPi == true
            return takenFromPi ? L10n.t("onboarding.ready.account.fromPi", name) : name
        }
    }

    private var accountDetail: String {
        connectedNames.isEmpty
            ? L10n.t("onboarding.ready.account.noName")
            : L10n.t("onboarding.ready.account", connectedNames.joined(separator: ", "))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.ready.title"),
                subtitle: L10n.t("onboarding.ready.subtitle")
            )
            PickyOnboardingCard {
                PickyOnboardingRow(
                    icon: "checkmark.circle.fill",
                    iconTone: .success,
                    title: L10n.t("onboarding.ready.accountTitle"),
                    detail: accountDetail
                ) { EmptyView() }
                PickyOnboardingHairline()
                PickyOnboardingRow(
                    icon: "checkmark.circle.fill",
                    iconTone: .success,
                    title: L10n.t("onboarding.ready.permissionsTitle"),
                    detail: L10n.t("onboarding.ready.permissions", store.readiness.requiredCount)
                ) { EmptyView() }
            }
            VStack(alignment: .leading, spacing: 12) {
                PickyOnboardingText(
                    text: L10n.t("onboarding.ready.practiceTitle"),
                    size: PickyOnboardingType.cardTitle,
                    weight: .semibold,
                    color: PickyOnboardingColors.textPrimary
                )
                PickyOnboardingText(text: L10n.t("onboarding.ready.practiceDetail"), size: PickyOnboardingType.body)
                HStack(spacing: 16) {
                    pickyOnboardingButton("onboarding.ready.openSample", minWidth: 140, action: actions.openSamplePage)
                    PickyHubTextLink(title: "onboarding.skip.start") { store.finishWithoutPractice() }
                }
                PickyOnboardingSampleOpenFailure(store: store)
            }
            if let loginItemController {
                PickyLoginItemSettingRow(controller: loginItemController, style: .hubChecklist)
            }
        }
    }
}

// MARK: - Practice

/// Shown whenever opening the sample page failed, so the button never looks dead.
struct PickyOnboardingSampleOpenFailure: View {
    @ObservedObject var store: PickyOnboardingStore

    var body: some View {
        if let message = store.sampleOpenFailure {
            PickyHubInlineStatus(tone: .error, message: message)
        }
    }
}

struct PickyOnboardingPracticeStep: View {
    @ObservedObject var store: PickyOnboardingStore
    let actions: PickyOnboardingActions
    @State private var didCopyExample = false

    var body: some View {
        if case .failed(let message) = store.requestState {
            PickyOnboardingFailedRequest(store: store, message: message, actions: actions)
        } else {
            instructions
        }
    }

    private var instructions: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 40) {
                left.frame(width: 290, alignment: .leading)
                right.frame(width: 480, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: 20) {
                left
                right
            }
        }
    }

    private var left: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.practice.title"),
                subtitle: L10n.t("onboarding.practice.subtitle")
            )
            VStack(alignment: .leading, spacing: 14) {
                PickyOnboardingNumberedStep(
                    number: 1,
                    text: L10n.t("onboarding.practice.step1", actions.quickInputShortcutLabel)
                )
                PickyOnboardingNumberedStep(number: 2, text: L10n.t("onboarding.practice.step2"))
                PickyOnboardingNumberedStep(number: 3, text: L10n.t("onboarding.practice.step3"))
            }
            exampleRequest
            requestStatus
            HStack(spacing: 12) {
                pickyOnboardingButton("onboarding.practice.reopenSample", role: .secondary, action: actions.openSamplePage)
            }
            PickyOnboardingSampleOpenFailure(store: store)
            PickyHubTextLink(title: "onboarding.practice.skip") { store.finishWithoutPractice() }
        }
    }

    private var right: some View {
        VStack(alignment: .leading, spacing: 12) {
            PickyOnboardingText(text: L10n.t("onboarding.practice.previewCaption"))
            PickyOnboardingSamplePreview()
            PickyOnboardingNotice(text: L10n.t("onboarding.practice.disclosure"))
        }
    }

    /// An example to type or paste. Copying happens only on the click and never
    /// touches a Quick Input draft or sends anything.
    private var exampleRequest: some View {
        VStack(alignment: .leading, spacing: 6) {
            PickyOnboardingText(
                text: L10n.t("onboarding.practice.example.label"),
                size: PickyOnboardingType.bodySmall,
                weight: .semibold,
                color: PickyOnboardingColors.textPrimary
            )
            PickyOnboardingText(
                text: L10n.t("onboarding.practice.example.text"),
                size: PickyOnboardingType.body,
                color: PickyOnboardingColors.textPrimary
            )
            PickyHubTextLink(title: didCopyExample ? "onboarding.practice.example.copied" : "onboarding.practice.example.copy") {
                actions.copyExample()
                didCopyExample = true
            }
        }
    }

    @ViewBuilder
    private var requestStatus: some View {
        switch store.requestState {
        case .idle, .failed:
            EmptyView()
        case .preparing:
            PickyOnboardingProgressLine(text: L10n.t("onboarding.practice.status.preparing"))
        case .sending:
            PickyOnboardingProgressLine(text: L10n.t("onboarding.practice.status.sending"))
        case .waitingForReply:
            PickyOnboardingProgressLine(text: L10n.t("onboarding.practice.status.waiting"))
        }
    }
}

struct PickyOnboardingFailedRequest: View {
    @ObservedObject var store: PickyOnboardingStore
    let message: String
    let actions: PickyOnboardingActions

    private var trimmedMessage: String {
        message.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.failed.title"),
                subtitle: L10n.t(trimmedMessage.isEmpty ? "onboarding.failed.subtitle.unknown" : "onboarding.failed.subtitle.known")
            )
            if !trimmedMessage.isEmpty {
                PickyOnboardingCard {
                    PickyOnboardingRow(
                        icon: "exclamationmark.triangle.fill",
                        iconTone: .danger,
                        title: L10n.t("onboarding.failed.causeTitle"),
                        detail: trimmedMessage
                    ) { EmptyView() }
                }
            }
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 12) {
                    pickyOnboardingButton("onboarding.failed.retry", minWidth: 104, action: actions.retryPractice)
                    pickyOnboardingButton("onboarding.failed.checkAccount", role: .secondary, action: actions.openSettings)
                }
                PickyOnboardingSampleOpenFailure(store: store)
                PickyOnboardingText(text: L10n.t("onboarding.failed.note"))
            }
            PickyHubTextLink(title: "onboarding.practice.skip") { store.finishWithoutPractice() }
        }
    }
}

// MARK: - Reply

struct PickyOnboardingReplyStep: View {
    @ObservedObject var store: PickyOnboardingStore
    let actions: PickyOnboardingActions

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.reply.title"),
                subtitle: L10n.t("onboarding.reply.subtitle")
            )
            PickyOnboardingCard {
                VStack(alignment: .leading, spacing: 8) {
                    PickyOnboardingText(
                        text: L10n.t("onboarding.reply.label"),
                        size: PickyOnboardingType.bodySmall,
                        weight: .semibold,
                        color: PickyOnboardingColors.textPrimary
                    )
                    if let text = store.firstReplyText {
                        Text(verbatim: text)
                            .pickyFont(size: PickyOnboardingType.body)
                            .foregroundColor(PickyOnboardingColors.textPrimary)
                            .lineLimit(12)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                    } else {
                        PickyOnboardingText(text: L10n.t("onboarding.reply.unavailable"))
                    }
                }
                .padding(PickyHubTheme.Spacing.cardInset)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 16) {
                pickyOnboardingButton("onboarding.reply.openConversation", minWidth: 140) {
                    store.returnToConversation()
                    actions.openConversation()
                }
                PickyHubTextLink(title: "onboarding.reply.finish") { store.finishWithoutPractice() }
            }
        }
    }
}

// MARK: - Pieces

private struct PickyOnboardingNumberedStep: View {
    let number: Int
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            ZStack {
                Circle().fill(PickyOnboardingColors.navHighlight)
                Text(verbatim: "\(number)")
                    .pickyFont(size: 13, weight: .semibold)
                    .foregroundColor(PickyOnboardingColors.textPrimary)
            }
            .frame(width: 24, height: 24)
            .accessibilityHidden(true)
            PickyOnboardingText(
                text: text,
                size: PickyOnboardingType.bodySmall,
                color: PickyOnboardingColors.textPrimary
            )
            .padding(.top, 2)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Illustration of the bundled sample page. It is not a live view of anything
/// and is hidden from accessibility so it cannot be mistaken for real content.
struct PickyOnboardingSamplePreview: View {
    private let lineKeys = [
        "onboarding.sample.day1",
        "onboarding.sample.day2",
        "onboarding.sample.day3",
        "onboarding.sample.day4",
    ]

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                ForEach(0..<3, id: \.self) { _ in
                    Circle().fill(PickyOnboardingColors.muted).frame(width: 10, height: 10)
                }
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(PickyOnboardingColors.canvas)
                    .frame(height: 26)
                    .overlay(
                        Text(verbatim: L10n.t("onboarding.sample.addressLabel"))
                            .pickyFont(size: 13)
                            .foregroundColor(PickyOnboardingColors.textSecondary)
                    )
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(PickyOnboardingColors.navHighlight)
            PickyOnboardingHairline()
            VStack(alignment: .leading, spacing: 10) {
                Text(verbatim: L10n.t("onboarding.sample.title"))
                    .pickyFont(size: 18, weight: .semibold)
                    .foregroundColor(PickyOnboardingColors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(lineKeys, id: \.self) { key in
                    Text(verbatim: L10n.t(key))
                        .pickyFont(size: 13)
                        .foregroundColor(PickyOnboardingColors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(PickyOnboardingColors.canvas)
        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        .padding(10)
        .background(PickyOnboardingColors.surface)
        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous)
                .stroke(PickyHubTheme.Colors.action, lineWidth: 2)
        )
        .accessibilityHidden(true)
    }
}
