//
//  PickyAppChildHostGuard.swift
//  Picky
//
//  An app that starts its own Host (app-child mode) on a Mac where another Picky's background Host already runs, for
//  example a development build next to a release build that keeps its Host running (docs/host-background-mode.md). Both
//  use the same support folder and port, so the app's Host cannot start; stopping the other one would cut the user's
//  running Pickles. The app therefore never stops it by itself: the launcher ends in a failure the status panel shows,
//  with a confirmed action to stop that work and start.
//

import Foundation

enum PickyAppChildHostGuard {
    /// The exit code of an app-mode Host that found another Host holding the support folder (EX_CANTCREAT). The Host
    /// also prints `supportFolderBusyMarker` on stderr. The launcher does not restart it: it would find the same Host.
    nonisolated static let supportFolderBusyExitCode: Int32 = 73
    nonisolated static let supportFolderBusyMarker = "PICKY_HOST_SUPPORT_FOLDER_BUSY"

    /// The background Host that holds this support folder now, if one runs.
    static func runningBackgroundHost(
        appSupportRoot: URL,
        fileManager: FileManager = .default,
        processes: PickyProcessProbing
    ) -> PickyHostConnectionRecord? {
        guard let record = try? PickyHostConnectionRecordReader.read(appSupportRoot: appSupportRoot, fileManager: fileManager).get(),
              record.hostLifetime == PickyHostLifetimeMode.background.hostLifetimeValue,
              processes.isAlive(pid: record.pid) else { return nil }
        return record
    }
}
