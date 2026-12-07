import Foundation

/// Identity remains stable across progress/revision updates and distinct across provider restarts.
struct PickyAsyncTaskShelfIdentity: Hashable {
    let owner: PickyAsyncTaskOwner
    let taskID: String

    init(owner: PickyAsyncTaskOwner, taskID: String) {
        self.owner = owner
        self.taskID = taskID
    }

    init(_ task: PickyAsyncTask) {
        owner = task.owner
        taskID = task.taskId
    }
}

enum PickyAsyncTaskShelfAction {
    case cancel(owner: PickyAsyncTaskOwner, taskID: String)
    case detail(owner: PickyAsyncTaskOwner, taskID: String)
}

/// Supplied by the command owner. The view never derives provider support from a task's kind.
enum PickyAsyncTaskCancelAvailability: Equatable {
    case available
    case unsupported
    case unavailable(String)
    case pending
    case failed(String)

    var isAvailable: Bool {
        switch self {
        case .available, .failed: true // Keep the rejected/unknown result visible while allowing an explicit retry.
        case .unsupported, .unavailable, .pending: false
        }
    }

    var explanation: String? {
        switch self {
        case .available: nil
        case .unsupported: L10n.t("hud.asyncTasks.cancelUnsupported")
        case .unavailable(let reason), .failed(let reason): reason
        case .pending: L10n.t("hud.asyncTasks.cancelPending")
        }
    }
}

/// A detail's tasks and tickets grouped by the root they belong to, built once per detail.
/// A long Pickle keeps hundreds of settled tasks; filtering the whole list for every root,
/// inside a sort comparator, held the main thread for seconds when such a Pickle opened.
struct PickyAsyncTaskRootIndex {
    private let membersByRoot: [PickyAsyncTaskShelfIdentity: [PickyAsyncTask]]
    private let ticketsByRoot: [PickyAsyncTaskShelfIdentity: [PickyCompletionTicket]]

    init(_ detail: PickyAsyncTaskDetail) {
        membersByRoot = Dictionary(grouping: detail.tasks) {
            PickyAsyncTaskShelfIdentity(owner: $0.owner, taskID: $0.rootTaskId)
        }
        ticketsByRoot = Dictionary(grouping: detail.tickets) {
            PickyAsyncTaskShelfIdentity(owner: $0.owner, taskID: $0.rootTaskId)
        }
    }

    func members(of root: PickyAsyncTask) -> [PickyAsyncTask] {
        membersByRoot[PickyAsyncTaskShelfIdentity(root)] ?? []
    }

    func tickets(for root: PickyAsyncTask) -> [PickyCompletionTicket] {
        ticketsByRoot[PickyAsyncTaskShelfIdentity(root)] ?? []
    }
}

enum PickyAsyncTaskShelfPresentation {
    struct RankedRoot {
        let task: PickyAsyncTask
        /// Something of its own is unfinished or its result is still unresolved.
        let isCurrent: Bool
    }

    static func roots(in detail: PickyAsyncTaskDetail) -> [PickyAsyncTask] {
        rankedRoots(in: detail, index: PickyAsyncTaskRootIndex(detail)).map(\.task)
    }

    /// The shelf's roots, current work first and then newest first.
    static func rankedRoots(in detail: PickyAsyncTaskDetail, index: PickyAsyncTaskRootIndex) -> [RankedRoot] {
        detail.tasks.filter { $0.taskId == $0.rootTaskId && $0.parentTaskId == nil }
            .compactMap { root -> RankedRoot? in
                let members = index.members(of: root)
                let current = members.contains(where: { hasWork($0) }) || hasPendingResult(index.tickets(for: root))
                guard current || members.contains(where: { $0.execution == .failed || $0.execution == .interrupted })
                else { return nil }
                return RankedRoot(task: root, isCurrent: current)
            }
            .sorted { left, right in
                if left.isCurrent != right.isCurrent { return left.isCurrent }
                return left.task.createdAt > right.task.createdAt
            }
    }

    static func isVisible(summary: PickyAsyncWorkSummary, detail: PickyProjectionSectionState<PickyAsyncTaskDetail>) -> Bool {
        // Reconciliation and omitted detail do not imply work, even after a previous session cycle.
        // Canonical counts still keep work and unresolved owner state visible until detail arrives.
        if summary.activeRootCount > 0 || summary.pendingCompletionCount > 0
            || summary.uncertainExecutionCount > 0 || summary.attentionCount > 0 { return true }
        guard case .loaded(let value) = detail else { return false }
        return !roots(in: value).isEmpty
    }

    private static func hasWork(_ task: PickyAsyncTask) -> Bool {
        task.presence != .settled || [.queued, .running, .cancelling].contains(task.execution)
            || [.reserved, .approved].contains(task.registration)
    }

    private static func hasPendingResult(_ tickets: [PickyCompletionTicket]) -> Bool {
        tickets.contains { $0.state != .handled && $0.state != .suppressed }
    }

    /// A detail fetch may add provider notes, but it never owns current lifecycle or ticket state.
    static func supplementalLines(for root: PickyAsyncTask, in fetched: PickyAsyncTaskDetail?) -> [String] {
        guard let fetchedRoot = fetched?.tasks.first(where: { $0.shelfIdentity == root.shelfIdentity }),
              fetchedRoot.providerRevision == root.providerRevision,
              fetchedRoot.controlGeneration == root.controlGeneration,
              fetchedRoot.updatedAt == root.updatedAt else { return detailLines(root) }
        var enriched = root
        enriched.details = fetchedRoot.details ?? root.details
        return detailLines(enriched)
    }

    static func members(of root: PickyAsyncTask, in detail: PickyAsyncTaskDetail) -> [PickyAsyncTask] {
        detail.tasks.filter { $0.owner == root.owner && $0.rootTaskId == root.taskId }
    }

    static func tickets(for root: PickyAsyncTask, in detail: PickyAsyncTaskDetail) -> [PickyCompletionTicket] {
        detail.tickets.filter { $0.owner == root.owner && $0.rootTaskId == root.taskId }
    }

    static func canCancel(_ root: PickyAsyncTask, in detail: PickyAsyncTaskDetail,
                          summary: PickyAsyncWorkSummary, availability: PickyAsyncTaskCancelAvailability) -> Bool {
        guard summary.tracking == .ready, availability.isAvailable,
              root.parentTaskId == nil, root.taskId == root.rootTaskId else { return false }
        return members(of: root, in: detail).contains {
            $0.execution != .cancelling && ($0.presence != .settled || [.reserved, .approved].contains($0.registration))
        } && root.execution != .cancelling
    }

    static func detailLines(_ task: PickyAsyncTask) -> [String] {
        (task.details ?? [:]).keys.sorted().compactMap { key in
            guard let value = task.details?[key] else { return nil }
            let text: String
            if case .string(let string) = value { text = string }
            else if let data = try? JSONEncoder().encode(value), let json = String(data: data, encoding: .utf8) {
                text = json
            } else { return nil }
            return "\(key): \(text)"
        }
    }

    static func executionKey(_ task: PickyAsyncTask, summary: PickyAsyncWorkSummary,
                             runtimeInstanceId: String? = nil) -> String {
        // Only a ready, canonically non-uncertain grant belonging to this runtime can still register.
        let registering = summary.tracking == .ready && summary.uncertainExecutionCount == 0
            && (runtimeInstanceId == nil || runtimeInstanceId == task.runtimeInstanceId)
            && task.execution == .queued && [.reserved, .approved].contains(task.registration)
        if task.presence == .unknown && !registering {
            return "hud.asyncTasks.execution.unknown"
        }
        return "hud.asyncTasks.execution.\(task.execution.rawValue)"
    }

    static func isEmptyAttention(summary: PickyAsyncWorkSummary,
                                 detail: PickyProjectionSectionState<PickyAsyncTaskDetail>) -> Bool {
        guard summary.attentionCount > 0, summary.activeRootCount == 0,
              summary.pendingCompletionCount == 0, summary.uncertainExecutionCount == 0,
              case .loaded(let value) = detail else { return false }
        return roots(in: value).isEmpty
    }

    /// The header's attention count. Attention the list cannot itemize is explained by
    /// its own message row, so the count is not repeated beside the title.
    static func showsAttentionCount(summary: PickyAsyncWorkSummary,
                                    detail: PickyProjectionSectionState<PickyAsyncTaskDetail>) -> Bool {
        summary.attentionCount > 0 && !isEmptyAttention(summary: summary, detail: detail)
    }

    /// An unanswered stop or release request reads as a failed request; attention with
    /// no owner of its own only asks the person to check the work's status.
    static func emptyAttentionKey(controlUnresolved: Bool) -> String {
        controlUnresolved ? "hud.asyncTasks.controlUnresolved" : "hud.asyncTasks.attentionUnknown"
    }

    static func unresolvedControlReason(summary: PickyAsyncWorkSummary,
                                        detail: PickyProjectionSectionState<PickyAsyncTaskDetail>,
                                        control: PickyProjectionSectionState<PickyAsyncControlState>) -> String? {
        guard isEmptyAttention(summary: summary, detail: detail),
              case .loaded(let state) = control else { return nil }
        guard let latest = state.operations.last,
              [.rejected, .blocked_cleanup, .blocked_delivery, .unsupported, .stale].contains(latest.outcome) else {
            return nil
        }
        // The daemon's reason is internal English; the line says what failed and what to do next.
        return L10n.t(PickyAsyncControlFailureCopy.messageKey(for: latest.outcome, action: .stop))
    }

    static func hasUnresolvedControl(summary: PickyAsyncWorkSummary,
                                     detail: PickyProjectionSectionState<PickyAsyncTaskDetail>,
                                     control: PickyProjectionSectionState<PickyAsyncControlState>) -> Bool {
        guard isEmptyAttention(summary: summary, detail: detail),
              case .loaded(let state) = control else { return false }
        guard let latest = state.operations.last else { return false }
        return [.rejected, .blocked_cleanup, .blocked_delivery, .unsupported, .stale].contains(latest.outcome)
    }

    static func primaryStateKey(_ root: PickyAsyncTask, tickets: [PickyCompletionTicket],
                                summary: PickyAsyncWorkSummary, runtimeInstanceId: String? = nil) -> String {
        if root.presence == .settled, root.execution == .succeeded, let result = resultKey(tickets) { return result }
        return executionKey(root, summary: summary, runtimeInstanceId: runtimeInstanceId)
    }

    static func resultKey(_ tickets: [PickyCompletionTicket]) -> String? {
        // An unverified delivery is not a confirmed failure; it needs checking.
        if tickets.contains(where: { $0.state == .failed }) { return "hud.asyncTasks.result.failed" }
        if tickets.contains(where: { $0.state == .unknown }) { return "hud.asyncTasks.result.unknown" }
        if tickets.contains(where: { $0.state == .processing }) { return "hud.asyncTasks.result.processing" }
        if tickets.contains(where: { [.pending, .submitted, .observed].contains($0.state) }) {
            return "hud.asyncTasks.result.pending"
        }
        return nil
    }
}
