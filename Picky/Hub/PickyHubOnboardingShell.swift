import SwiftUI

/// Setup replaces the workspace rather than covering a still-interactive
/// composer. Settings and help remain reachable without completing setup.
struct PickyHubOnboardingShell<Content: View>: View {
    @ObservedObject var store: PickyOnboardingStore
    let coordinator: PickyOnboardingCoordinator
    let dependencies: PickyHubDependencies
    @ObservedObject private var navigator: PickyHubNavigator
    @ObservedObject private var permissions: PickyPermissionMonitor
    private let content: Content

    init(store: PickyOnboardingStore, coordinator: PickyOnboardingCoordinator, dependencies: PickyHubDependencies, @ViewBuilder content: () -> Content) {
        self.store = store
        self.coordinator = coordinator
        self.dependencies = dependencies
        _navigator = ObservedObject(wrappedValue: dependencies.navigator)
        _permissions = ObservedObject(wrappedValue: dependencies.permissions)
        self.content = content()
    }

    var body: some View {
        if store.isPresented && navigator.selectedPage != .settings && navigator.selectedPage != .guides {
            PickyOnboardingView(
                store: store,
                oauth: coordinator.oauth,
                permissions: permissions,
                loginItemController: dependencies.loginItemController,
                actions: coordinator.actions
            )
        } else {
            VStack(spacing: 0) {
                if store.isPresented {
                    HStack {
                        Button { navigator.showConversation() } label: {
                            Label("onboarding.backToSetup", systemImage: "arrow.left")
                        }
                        .buttonStyle(.plain)
                        .pickyFont(size: 13, weight: .medium)
                        .foregroundStyle(PickyHubTheme.Colors.action)
                        Spacer()
                    }
                    .padding(PickyHubTheme.Spacing.cardInset)
                }
                content
            }
        }
    }
}
