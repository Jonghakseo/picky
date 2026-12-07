//
//  PickyRemoteOverlayBuilder.swift
//  Picky
//
//  Pure projection from app-owned state into the `hub.overlay` payload. The
//  gateway uses it to decide which rooms exist, which are archived, and how the
//  Mac Dock orders and groups them; it carries nothing the session projection
//  already streams (unread is a session field the owning daemon keeps).
//

import Foundation

enum PickyRemoteOverlayBuilder {
    /// The gateway validates `hub.overlay` against a schema and drops the whole
    /// message when any array is too long, so a Mac with thousands of archived
    /// Pickles would silently stop updating the phone. Mirrors the limits in
    /// `agentd/src/remote/hub-protocol.ts`.
    enum Limits {
        static let activeSessions = 2000
        static let archivedSessions = 5000
        static let groups = 200
        static let groupMembers = 2000
        static let groupNameCharacters = 200
        static let folders = 100
        static let cronSchedulesPerSession = 20
        static let cronNameCharacters = 200
        static let cronScheduleCharacters = 200
    }

    static func build(
        activeSessionIDs: [String],
        archivedSessionIDs: [String],
        dockLayout: PickyDockLayout,
        pinnedFolders: [String],
        recentFolders: [String],
        frequentFolders: [String] = [],
        cronSchedules: [String: [PickyCronSessionSchedule]] = [:]
    ) -> PickyRemoteOverlaySnapshot {
        // Mac Dock order, not the registry's: the phone list keeps rows where the
        // dock keeps tiles, so a reply arriving never moves a Pickle. Group
        // members stay contiguous, which is how the phone rebuilds its sections.
        let active = PickyDockProjector.cycleSessionIDs(
            layout: dockLayout,
            activeSessionIDs: deduplicated(activeSessionIDs)
        )
        let activeSet = Set(active)
        // A session can only be in one list. The archive list wins for an id
        // that somehow appears in both so the phone never shows it twice.
        let archived = deduplicated(archivedSessionIDs)
        let archivedSet = Set(archived)
        let knownIDs = activeSet.union(archivedSet)

        let groups = dockLayout.groups.prefix(Limits.groups).map { group in
            // The wire name stays locale-independent; the Mac's localized
            // `displayName` fallback is for Mac UI only.
            let trimmedName = group.name.trimmingCharacters(in: .whitespacesAndNewlines)
            return PickyRemoteOverlayGroup(
                id: group.id,
                name: String((trimmedName.isEmpty ? "Untitled" : trimmedName).prefix(Limits.groupNameCharacters)),
                color: String(describing: group.color),
                memberIds: Array(
                    deduplicated(group.memberSessionIDs)
                        .filter { knownIDs.contains($0) }
                        .prefix(Limits.groupMembers)
                )
            )
        }

        let activeIDs = Array(active.filter { !archivedSet.contains($0) }.prefix(Limits.activeSessions))

        // Only rooms the phone lists as active show a schedule, matching the dock.
        var remoteCron: [String: [PickyRemoteCronSchedule]] = [:]
        for id in activeIDs {
            guard let schedules = cronSchedules[id], !schedules.isEmpty else { continue }
            remoteCron[id] = schedules.prefix(Limits.cronSchedulesPerSession).map { remoteCronSchedule($0) }
        }

        return PickyRemoteOverlaySnapshot(
            activeSessionIds: activeIDs,
            archivedSessionIds: Array(archived.prefix(Limits.archivedSessions)),
            groups: Array(groups),
            folders: PickyRemoteOverlayFolders(
                pinned: Array(deduplicated(pinnedFolders).prefix(Limits.folders)),
                recent: Array(deduplicated(recentFolders).prefix(Limits.folders)),
                frequent: Array(deduplicated(frequentFolders).prefix(Limits.folders))
            ),
            cronSchedules: remoteCron
        )
    }

    private static func remoteCronSchedule(_ schedule: PickyCronSessionSchedule) -> PickyRemoteCronSchedule {
        PickyRemoteCronSchedule(
            id: schedule.id,
            name: String(schedule.name.prefix(Limits.cronNameCharacters)),
            nextRunAt: schedule.nextRunAt.formatted(.iso8601),
            schedule: schedule.once ? nil : schedule.schedule.map { String($0.prefix(Limits.cronScheduleCharacters)) },
            once: schedule.once ? true : nil
        )
    }

    private static func deduplicated(_ values: [String]) -> [String] {
        var seen = Set<String>()
        return values.filter { seen.insert($0).inserted }
    }
}
