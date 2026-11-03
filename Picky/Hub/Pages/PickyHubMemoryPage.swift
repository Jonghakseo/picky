//
//  PickyHubMemoryPage.swift
//  Picky
//
//  Saved memories and memory cleanup. Editing needs the Memory Layer plugin,
//  so the page installs or updates it in place and shows the plugin reload
//  banner that install can raise.
//

import SwiftUI

struct PickyHubMemoryPage: View {
    let dependencies: PickyHubDependencies
    @ObservedObject private var catalog: PickyHubPluginCatalogViewModel
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @Environment(\.pickyMainAgentName) private var mainAgentName
    @StateObject private var memory: PickyHubMemoryViewModel
    @StateObject private var dreaming: PickyHubMemoryDreamingViewModel

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        _catalog = ObservedObject(wrappedValue: dependencies.pluginCatalog)
        _memory = StateObject(wrappedValue: PickyHubMemoryViewModel(client: dependencies.agentClient))
        _dreaming = StateObject(wrappedValue: PickyHubMemoryDreamingViewModel(client: dependencies.agentClient))
    }

    var body: some View {
        PickyHubPageScroll(page: .memory) {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubPageHeader(title: PickyHubPage.memory.titleKey, subtitle: PickyL10nKey("hub.memory.intro", argument: mainAgentName))

                PickyHubPluginReloadBanner(
                    controller: dependencies.pluginReloadController,
                    onRetry: { Task { await dependencies.pluginReloadController.reload() } }
                )
                .padding(.bottom, dependencies.pluginReloadController.needsAttention ? PickyHubTheme.Spacing.field : 0)

                PickyHubMemorySection(model: memory, dreaming: dreaming, catalog: catalog, modalHost: modalHost)
            }
        }
        // The Memory Layer install state decides between the install card and the list.
        .onAppear { catalog.refresh() }
    }
}
