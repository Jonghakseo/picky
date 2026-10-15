import Foundation

/// Bridge lists expose recent session summaries, not message or activity journals.
/// Keeping histories out prevents retained Pickles from exceeding the daemon's
/// WebSocket frame limit. Single-session commands still use the full live state.
enum PickyPickleListProjectionPolicy {
    static func summaries(from sessions: [PickyAgentSession]) -> [PickyAgentSession] {
        sessions
            .sorted { $0.updatedAt > $1.updatedAt }
            .map { session in
                var summary = session
                summary.messages = []
                summary.messageJournalAvailable = false
                summary.logs = []
                summary.tools = []
                summary.subagentRuns = []
                summary.asyncTasks = nil
                summary.completionTickets = nil
                return summary
            }
    }
}
