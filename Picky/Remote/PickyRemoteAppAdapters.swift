//
//  PickyRemoteAppAdapters.swift
//  Picky
//
//  Bridges between the remote hub and the app objects that own the actions a
//  phone can trigger. Each adapter exists so `Picky/Remote` depends on narrow
//  protocols instead of the view models themselves, and so tests can drive the
//  request handler with fakes.
//

import Combine
import Foundation

/// Everything `hub.overlay` needs, as one deduplicated stream.
@MainActor
protocol PickyRemoteOverlaySource: AnyObject {
    func currentRemoteOverlay() -> PickyRemoteOverlaySnapshot
    var remoteOverlayPublisher: AnyPublisher<PickyRemoteOverlaySnapshot, Never> { get }
}

/// Where the gateway reaches the Host's session endpoint, which presents every daemon as one.
/// `url` is nil while the app knows no Host endpoint (not started yet, or restarting).
struct PickyRemoteHostEndpoint: Equatable {
    var token: String
    var url: String?

    var hubMessage: PickyHubToGatewayMessage {
        .host(token: token, url: url)
    }
}

@MainActor
protocol PickyRemoteHostEndpointSource: AnyObject {
    func currentRemoteHostEndpoint() -> PickyRemoteHostEndpoint
    var remoteHostEndpointPublisher: AnyPublisher<PickyRemoteHostEndpoint, Never> { get }
}

// MARK: - Session list

extension PickySessionListViewModel: PickyRemoteOverlaySource, PickyRemoteSessionActions {
    func currentRemoteOverlay() -> PickyRemoteOverlaySnapshot {
        Self.remoteOverlay(
            dock: dockState.snapshot,
            archivedSessionIDs: archivedSessions.map(\.id)
        )
    }

    /// Built from the dock's own observation boundary so the hub never
    /// subscribes to the view model at large. The dock state republishes only
    /// after a logically complete mutation, which is exactly the cadence the
    /// phone needs.
    var remoteOverlayPublisher: AnyPublisher<PickyRemoteOverlaySnapshot, Never> {
        dockState.$snapshot
            .combineLatest(archivedSessionIDsPublisher)
            .map { dock, archived in
                Self.remoteOverlay(dock: dock, archivedSessionIDs: archived.sorted())
            }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    private static func remoteOverlay(
        dock: PickyHUDDockSnapshot,
        archivedSessionIDs: [String]
    ) -> PickyRemoteOverlaySnapshot {
        PickyRemoteOverlayBuilder.build(
            activeSessionIDs: dock.activeSessions.map(\.id),
            archivedSessionIDs: archivedSessionIDs,
            dockLayout: dock.dockLayout,
            pinnedFolders: dock.pinnedPickleCwds,
            recentFolders: dock.recentPickleCwds
        )
    }

    // MARK: PickyRemoteSessionActions

    /// `createEmptyPickleSession` asks the Host to create the Pickle in a child
    /// daemon of its own and records the folder, but never selects a card or
    /// opens a panel, so the remote path can use it unchanged.
    func createRemotePickle(cwd: String) async throws -> String {
        try await createEmptyPickleSession(cwd: cwd)
    }

    func setRemoteSessionArchived(sessionID: String, archived: Bool) async throws {
        guard (sessions + archivedSessions).contains(where: { $0.id == sessionID }) else {
            throw PickyRemoteHubError(
                code: PickyRemoteHubErrorCode.invalidRequest,
                message: L10n.t("settings.remote.error.sessionMissing")
            )
        }
        if archived {
            try await archiveSessionConfirmed(sessionID: sessionID, mode: nil)
        } else {
            unarchive(sessionID: sessionID)
        }
    }
}

// MARK: - Host endpoint

/// Builds the hub's Host endpoint from the launcher's published `PickyHostEndpoint` (its
/// `sessionURL`) and the token every daemon and the Host share.
@MainActor
final class PickyRemoteHostEndpointProvider: PickyRemoteHostEndpointSource {
    private let token: String
    private let currentEndpoint: () -> PickyHostEndpoint?
    private let endpoints: AnyPublisher<PickyHostEndpoint?, Never>

    init(
        token: String,
        currentEndpoint: @escaping () -> PickyHostEndpoint?,
        endpoints: AnyPublisher<PickyHostEndpoint?, Never>
    ) {
        self.token = token
        self.currentEndpoint = currentEndpoint
        self.endpoints = endpoints
    }

    func currentRemoteHostEndpoint() -> PickyRemoteHostEndpoint {
        remoteEndpoint(for: currentEndpoint())
    }

    var remoteHostEndpointPublisher: AnyPublisher<PickyRemoteHostEndpoint, Never> {
        endpoints
            .map { [weak self] endpoint in
                self?.remoteEndpoint(for: endpoint) ?? PickyRemoteHostEndpoint(token: "", url: nil)
            }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    private func remoteEndpoint(for endpoint: PickyHostEndpoint?) -> PickyRemoteHostEndpoint {
        PickyRemoteHostEndpoint(token: token, url: endpoint.map { $0.sessionURL.absoluteString })
    }
}
