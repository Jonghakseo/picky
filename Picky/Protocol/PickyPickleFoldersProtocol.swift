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
nonisolated struct PickyPickleFoldersSnapshot: Decodable, Equatable {
    let revision: Int
    let seeded: Bool
    /// In the order the user gave them.
    let pinned: [String]
    /// Newest first.
    let recent: [String]
    /// Most often started in the last 30 days first. Never pinned, but may also be recent.
    /// Hosts from before this list existed send none.
    let frequent: [String]
    let commandId: String?

    init(revision: Int, seeded: Bool, pinned: [String], recent: [String], frequent: [String] = [], commandId: String? = nil) {
        self.revision = revision
        self.seeded = seeded
        self.pinned = pinned
        self.recent = recent
        self.frequent = frequent
        self.commandId = commandId
    }

    private enum CodingKeys: String, CodingKey { case revision, seeded, pinned, recent, frequent, commandId }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        revision = try container.decode(Int.self, forKey: .revision)
        seeded = try container.decode(Bool.self, forKey: .seeded)
        pinned = try container.decode([String].self, forKey: .pinned)
        recent = try container.decode([String].self, forKey: .recent)
        frequent = try container.decodeIfPresent([String].self, forKey: .frequent) ?? []
        commandId = try container.decodeIfPresent(String.self, forKey: .commandId)
    }
}

/// What the app asks the Host to do to the lists.
enum PickyPickleFoldersIntent: Equatable {
    /// Hands the app's copy over once; the Host normalizes it as it does every change.
    case seed(pinned: [String], recent: [String])
    /// A Pickle was started in this folder. Sent for the Pickles the app creates; the Host records the ones it creates itself.
    case record(cwd: String)
    case removeRecent(cwd: String)
    /// Takes a folder out of the frequent ones: the Host forgets how often Pickles were started there.
    case forgetFrequent(cwd: String)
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
        case .forgetFrequent(let cwd): return PickyCommandEnvelope(id: id, type: .forgetFrequentPickleFolder, cwd: cwd)
        case .pin(let cwd): return PickyCommandEnvelope(id: id, type: .pinPickleFolder, cwd: cwd)
        case .unpin(let cwd): return PickyCommandEnvelope(id: id, type: .unpinPickleFolder, cwd: cwd)
        case .reorderPinned(let cwds):
            var command = PickyCommandEnvelope(id: id, type: .reorderPinnedPickleFolders)
            command.cwds = cwds
            return command
        }
    }
}
