//
//  PickyPickleFoldersProtocol.swift
//  Picky
//
//  Wire models for the recent and pinned Pickle folders the Host keeps
//  (docs/multi-platform-plan.md step 2e). Like the dock layout messages
//  (PickyDockLayoutProtocol.swift) the Host answers these commands itself and
//  never forwards them to a daemon. A client opts in by naming `pickleFolders`
//  in `registerAppCapabilities`; the Host then sends `pickleFoldersSnapshot`
//  before any session frame of the bootstrap and again after every change.
//
//  Fixtures: contracts/pickle-folders-protocol/*.json.
//

import Foundation

/// The Host's lists. `seeded` is false until the app hands over its own copy.
/// `commandId` names the command this answers, also when it changed nothing.
struct PickyPickleFoldersSnapshot: Decodable, Equatable {
    let revision: Int
    let seeded: Bool
    /// In the order the user gave them.
    let pinned: [String]
    /// Newest first.
    let recent: [String]
    let commandId: String?

    init(revision: Int, seeded: Bool, pinned: [String], recent: [String], commandId: String? = nil) {
        self.revision = revision
        self.seeded = seeded
        self.pinned = pinned
        self.recent = recent
        self.commandId = commandId
    }
}

/// What the app asks the Host to do to the lists.
enum PickyPickleFoldersIntent: Equatable {
    /// Hands the app's copy over once; the Host normalizes it as it does every change.
    case seed(pinned: [String], recent: [String])
    /// A Pickle was started in this folder. Recording stays with the client that creates the Pickle.
    case record(cwd: String)
    case removeRecent(cwd: String)
    case pin(cwd: String)
    case unpin(cwd: String)
    case reorderPinned(cwds: [String])
}

extension PickyCommandEnvelope {
    static func pickleFolders(_ intent: PickyPickleFoldersIntent, id: String = "cmd-\(UUID().uuidString)") -> PickyCommandEnvelope {
        switch intent {
        case .seed(let pinned, let recent):
            var command = PickyCommandEnvelope(id: id, type: .seedPickleFolders)
            command.pinned = pinned
            command.recent = recent
            return command
        case .record(let cwd): return PickyCommandEnvelope(id: id, type: .recordPickleFolder, cwd: cwd)
        case .removeRecent(let cwd): return PickyCommandEnvelope(id: id, type: .removeRecentPickleFolder, cwd: cwd)
        case .pin(let cwd): return PickyCommandEnvelope(id: id, type: .pinPickleFolder, cwd: cwd)
        case .unpin(let cwd): return PickyCommandEnvelope(id: id, type: .unpinPickleFolder, cwd: cwd)
        case .reorderPinned(let cwds):
            var command = PickyCommandEnvelope(id: id, type: .reorderPinnedPickleFolders)
            command.cwds = cwds
            return command
        }
    }
}
