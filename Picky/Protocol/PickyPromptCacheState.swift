import Foundation

/// The provider prompt cache entry a Pickle's last model request wrote (agentd
/// `PickyPromptCacheStateSchema`). A turn or Pi's idle cache warm moves it.
struct PickyPromptCacheState: Codable, nonisolated Equatable {
    /// When that request started.
    var usedAt: Date
    /// When its entry lapses; the next message after this rereads the whole conversation uncached.
    var expiresAt: Date
    /// Compacting this Pickle runs without a model request (the user's vcc-ko compactor handles it).
    var freeCompaction: Bool
}
