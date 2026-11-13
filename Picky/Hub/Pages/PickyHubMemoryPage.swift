//
//  PickyHubMemoryPage.swift
//  Picky
//
//  Saved memories and memory cleanup.
//

import SwiftUI

struct PickyHubMemoryPage: View {
    let dependencies: PickyHubDependencies
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @Environment(\.pickyMainAgentName) private var mainAgentName
    @StateObject private var memory: PickyHubMemoryViewModel
    @StateObject private var dreaming: PickyHubMemoryDreamingViewModel

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        _memory = StateObject(wrappedValue: PickyHubMemoryViewModel(client: dependencies.agentClient))
        _dreaming = StateObject(wrappedValue: PickyHubMemoryDreamingViewModel(client: dependencies.agentClient))
    }

    var body: some View {
        PickyHubPageScroll(page: .memory) {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubPageHeader(title: PickyHubPage.memory.titleKey, subtitle: PickyL10nKey("hub.memory.intro", argument: mainAgentName))
                PickyHubMemorySection(model: memory, dreaming: dreaming, modalHost: modalHost)
            }
        }
    }
}
