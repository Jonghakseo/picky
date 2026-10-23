//
//  PickySlashCommandPluginReloadTests.swift
//  PickyTests
//
//  A plugin reload changes slash commands for every Pickle, but only a Pickle
//  whose composer is on screen needs them again. Re-requesting for every
//  session the user ever viewed would wake each sleeping child, archived ones
//  included (field evidence 2026-10-23: six listSlashCommands in one
//  millisecond for an archived Pickle).
//
//  Events enter through `apply(_:)`, the view model's event seam: the fake
//  client's stream has a single consumer and other readers of it can take an
//  event, so `client.emit` drops some while a composer is mounted.
//

import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickySlashCommandPluginReloadTests {
    @MainActor
    private final class Harness {
        let client = FakePickyAgentClient()
        let model: PickySessionListViewModel
        private var windows: [NSWindow] = []

        init() {
            let suite = "PickySlashCommandPluginReload-\(UUID().uuidString)"
            let defaults = UserDefaults(suiteName: suite)!
            defaults.removePersistentDomain(forName: suite)
            model = PickySessionListViewModel(
                client: client,
                notificationCenter: PickyNoopNotificationCenter(),
                composerDraftStore: PickyUserDefaultsComposerDraftStore(defaults: defaults),
                composerAttachmentDraftStore: PickyUserDefaultsComposerAttachmentDraftStore(defaults: defaults)
            )
        }

        var requestedSessionIDs: [String] {
            client.sentCommands.filter { $0.type == .listSlashCommands }.compactMap(\.sessionId)
        }

        /// The real composer, mounted in a window; its appearance asks for its own session's commands.
        func mountComposer(sessionID: String) {
            let date = Date(timeIntervalSince1970: 1_800_000_000)
            let session = PickyConversationSessionCard.fromAgentSession(PickyAgentSession(
                id: sessionID, title: sessionID, status: .completed, cwd: "/tmp/picky",
                createdAt: date, updatedAt: date, logs: [], tools: [], artifacts: [], changedFiles: []))
            let host = NSHostingView(rootView: PickyConversationComposerView(session: session, viewModel: model))
            host.frame = NSRect(x: 0, y: 0, width: 520, height: 200)
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            windows.append(window)
        }

        func waitForRequests(_ count: Int) async throws {
            for _ in 0..<2000 {
                if requestedSessionIDs.count >= count { return }
                try await Task.sleep(for: .milliseconds(5))
            }
            Issue.record("Timed out waiting for \(count) listSlashCommands; got \(requestedSessionIDs)")
        }

        /// Answers every outstanding request, so each session counts as previously requested.
        func answerAllRequests() async throws {
            for command in client.sentCommands where command.type == .listSlashCommands {
                let sessionID = command.sessionId ?? ""
                model.apply(.protocolEvent(PickyEventEnvelope(
                    id: "evt-\(UUID().uuidString)",
                    protocolVersion: pickyAgentProtocolVersion,
                    timestamp: Date(),
                    event: .slashCommandsSnapshot(
                        sessionId: sessionID,
                        requestId: command.id,
                        commands: [PickySlashCommand(name: "help", description: nil, source: .builtin)]
                    )
                )))
                for _ in 0..<2000 where !model.hasLoadedSlashCommands(sessionID: sessionID) {
                    try await Task.sleep(for: .milliseconds(5))
                }
                #expect(model.hasLoadedSlashCommands(sessionID: sessionID))
            }
        }

        func emitPluginsReloaded() {
            model.apply(.protocolEvent(PickyEventEnvelope(
                id: "evt-\(UUID().uuidString)",
                protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(),
                event: .pluginsReloaded(PickyPluginsReloadedEvent(
                    requestId: nil, pickyReloaded: true,
                    pickleReloadedCount: 0, pickleAbortedCount: 0, pickleDeferredCount: 0
                ))
            )))
        }
    }

    @Test func pluginsReloadedRefreshesOnlyTheSessionWhoseComposerIsMounted() async throws {
        let harness = Harness()
        harness.mountComposer(sessionID: "pickle-mounted")
        harness.model.ensureSlashCommandsLoaded(sessionID: "pickle-viewed-before")
        harness.model.ensureSlashCommandsLoaded(sessionID: "pickle-archived")
        try await harness.waitForRequests(3)
        try await harness.answerAllRequests()
        let before = harness.requestedSessionIDs.count

        harness.emitPluginsReloaded()
        try await harness.waitForRequests(before + 1)
        try await Task.sleep(for: .milliseconds(100))

        #expect(Array(harness.requestedSessionIDs.dropFirst(before)) == ["pickle-mounted"])
        #expect(!harness.model.hasLoadedSlashCommands(sessionID: "pickle-viewed-before"))
        #expect(!harness.model.hasLoadedSlashCommands(sessionID: "pickle-archived"))
    }

    @Test func aComposerMountedAfterTheReloadRequestsItsOwnCommandsOnAppearing() async throws {
        let harness = Harness()
        harness.model.ensureSlashCommandsLoaded(sessionID: "pickle-later")
        try await harness.waitForRequests(1)
        try await harness.answerAllRequests()

        harness.emitPluginsReloaded()
        try await Task.sleep(for: .milliseconds(100))
        #expect(harness.requestedSessionIDs == ["pickle-later"], "the reload alone asks no one")

        harness.mountComposer(sessionID: "pickle-later")
        try await harness.waitForRequests(2)
        try await Task.sleep(for: .milliseconds(60))
        #expect(harness.requestedSessionIDs == ["pickle-later", "pickle-later"])
    }
}
