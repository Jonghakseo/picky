//
//  PickyOnboardingView.swift
//  Picky
//
//  Root of first-run setup. It shows the step the store derives from live
//  readiness and starts nothing on its own: accounts, permissions, the sample
//  page, and retries all go through `PickyOnboardingActions`.
//

import SwiftUI

struct PickyOnboardingView: View {
    @ObservedObject var store: PickyOnboardingStore
    @ObservedObject var oauth: PickyPiOAuthLoginController
    @ObservedObject var permissions: PickyPermissionMonitor
    var loginItemController: PickyLoginItemController?
    let actions: PickyOnboardingActions

    init(
        store: PickyOnboardingStore,
        oauth: PickyPiOAuthLoginController,
        permissions: PickyPermissionMonitor,
        loginItemController: PickyLoginItemController? = nil,
        actions: PickyOnboardingActions = PickyOnboardingActions()
    ) {
        self.store = store
        self.oauth = oauth
        self.permissions = permissions
        self.loginItemController = loginItemController
        self.actions = actions
    }

    private var stepStates: [PickyOnboardingStepState] {
        switch store.stage {
        case .account:
            // A user repairing a lost account already made a first request.
            return [.active, .pending, store.isRepairing ? .done : .pending]
        case .permissions:
            return [.done, .active, store.isRepairing ? .done : .pending]
        case .ready:
            return [.done, .done, .active]
        case .practice:
            if case .failed = store.requestState { return [.done, .done, .attention] }
            return [.done, .done, .active]
        case .reply, .completed:
            return [.done, .done, .done]
        }
    }

    var body: some View {
        PickyOnboardingShell(
            states: stepStates,
            maxColumn: store.stage == .practice ? 880 : 560,
            persistenceFailed: store.persistenceFailure != nil,
            showsContinueLater: store.isRepairing,
            actions: actions
        ) {
            switch store.stage {
            case .account:
                PickyOnboardingAccountStep(store: store, oauth: oauth, actions: actions)
            case .permissions:
                PickyOnboardingPermissionsStep(store: store, permissions: permissions, actions: actions)
            case .ready:
                PickyOnboardingReadyStep(
                    store: store,
                    oauth: oauth,
                    loginItemController: loginItemController,
                    actions: actions
                )
            case .practice:
                PickyOnboardingPracticeStep(store: store, actions: actions)
            case .reply:
                PickyOnboardingReplyStep(store: store, actions: actions)
            case .completed:
                // Reachable only while the final save failed and is unacknowledged.
                PickyOnboardingSaveFailedStep(store: store, actions: actions)
            }
        }
        .environment(\.pickyHubTypographyEnabled, true)
        .environment(\.pickySubtleMenuPalette, .hub)
        .environment(\.pickyHubTextSelectionEnabled, true)
    }
}

/// Finishing setup could not be saved. The user decides whether to retry or to
/// continue anyway; either way the tutorial is never replayed from here.
struct PickyOnboardingSaveFailedStep: View {
    @ObservedObject var store: PickyOnboardingStore
    let actions: PickyOnboardingActions

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.saveFailed.title"),
                subtitle: L10n.t("onboarding.saveFailed.subtitle")
            )
            HStack(spacing: 12) {
                pickyOnboardingButton("onboarding.footer.retrySave", minWidth: 104, action: actions.retrySave)
                pickyOnboardingButton(
                    "onboarding.saveFailed.continue",
                    role: .secondary,
                    action: store.acknowledgePersistenceFailure
                )
            }
        }
    }
}
