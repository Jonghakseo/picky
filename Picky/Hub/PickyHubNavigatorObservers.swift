//
//  PickyHubNavigatorObservers.swift
//  Picky
//
//  Hub pages stay mounted after their first visit (PickyHubPageMountLifecycle).
//  A page whose body observes `PickyHubNavigator` therefore re-renders on every
//  navigator change, including each page switch, while it is hidden. Entering
//  Settings re-ran the hidden calendar's layout this way (docs/perf-profiling.md,
//  2026-10 Hub settings entry). These modifiers observe the navigator in their
//  own body, so only the modifier re-renders; the page holds the navigator as a
//  plain reference for imperative calls.
//

import SwiftUI

private struct PickyHubNavigatorChangeModifier<Value: Equatable>: ViewModifier {
    @EnvironmentObject private var navigator: PickyHubNavigator
    let value: (PickyHubNavigator) -> Value
    let initial: Bool
    let action: (PickyHubNavigator, Value) -> Void

    func body(content: Content) -> some View {
        content.onChange(of: value(navigator), initial: initial) { _, newValue in
            action(navigator, newValue)
        }
    }
}

private struct PickyHubActivePageTaskModifier: ViewModifier {
    @EnvironmentObject private var navigator: PickyHubNavigator
    let page: PickyHubPage
    let work: @MainActor () async -> Void

    func body(content: Content) -> some View {
        let isActive = navigator.isWindowVisible && navigator.selectedPage == page
        content.task(id: isActive) {
            guard isActive else { return }
            await work()
        }
    }
}

extension View {
    /// `onChange(of:initial:)` for a navigator value, without making the
    /// calling page observe the navigator. The action also receives the
    /// navigator so it can read other state at the time of the change.
    func onPickyHubNavigatorChange<Value: Equatable>(
        of value: @escaping (PickyHubNavigator) -> Value,
        initial: Bool = false,
        perform action: @escaping (PickyHubNavigator, Value) -> Void
    ) -> some View {
        modifier(PickyHubNavigatorChangeModifier(value: value, initial: initial, action: action))
    }

    /// Runs `work` while `page` is selected in a visible Hub window and cancels
    /// it when the page or the window goes away.
    func pickyHubTaskWhileActive(
        _ page: PickyHubPage,
        _ work: @escaping @MainActor () async -> Void
    ) -> some View {
        modifier(PickyHubActivePageTaskModifier(page: page, work: work))
    }
}
