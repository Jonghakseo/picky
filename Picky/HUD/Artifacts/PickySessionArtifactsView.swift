//
//  PickySessionArtifactsView.swift
//  Picky
//
//  File artifacts produced by one Pickle session.
//

import AppKit
import SwiftUI

struct PickySessionArtifactRowPresentation: Equatable, Identifiable {
    enum Availability: Equatable {
        case available(URL)
        case missing
        case unavailable
    }

    let artifact: PickyArtifact
    let title: String
    let directory: String
    let availability: Availability

    var id: String { artifact.id }
    var isMissing: Bool {
        if case .missing = availability { return true }
        return false
    }

    init(
        artifact: PickyArtifact,
        fileManager: FileManager = .default,
        homeURL: URL = FileManager.default.homeDirectoryForCurrentUser
    ) {
        self.artifact = artifact
        title = PickyArtifactTrayPresentation.title(for: artifact)
        let path = artifact.path ?? ""
        directory = PickyArtifactTrayPresentation.abbreviatedPath(
            URL(fileURLWithPath: path).deletingLastPathComponent().path,
            homeURL: homeURL
        )

        switch PickyArtifactTrayPresentation.primaryAction(
            for: artifact,
            fileManager: fileManager,
            homeURL: homeURL
        ) {
        case let .revealPath(url):
            availability = .available(url)
        case .missingPath:
            availability = .missing
        case .openURL, .unavailable:
            availability = .unavailable
        }
    }
}

enum PickySessionArtifactsPresentation {
    static func fileArtifacts(from artifacts: [PickyArtifact]) -> [PickyArtifact] {
        artifacts
            .filter { $0.kind == "file" }
            .sorted { lhs, rhs in
                if lhs.updatedAt != rhs.updatedAt { return lhs.updatedAt > rhs.updatedAt }
                return lhs.id < rhs.id
            }
    }

    static func unseenCount(artifacts: [PickyArtifact], lastSeenArtifactsAt: Date?) -> Int {
        let files = fileArtifacts(from: artifacts)
        guard let lastSeenArtifactsAt else { return files.count }
        return files.count { $0.updatedAt > lastSeenArtifactsAt }
    }

    static func latestUpdatedAt(artifacts: [PickyArtifact]) -> Date? {
        fileArtifacts(from: artifacts).map(\.updatedAt).max()
    }
}
