import CoreGraphics
import Foundation

struct PickyInteractionState: Equatable, Codable {
    var input: PickyInputPhase
    var output: PickyOutputPhase
    var pointer: PickyPointerPhase
    /// FIFO visits for streamed annotation anchors. The reducer advances this only after
    /// the active buddy flight reports completion, so overlays are never traversed in parallel.
    var pendingAnnotationPointerTargets: [PickyPointerTarget]
    var activeAnnotationPointerID: String?
    var activeAnnotationPointerReturnsToCursor: Bool
    /// True while a streamed annotation turn may still add targets. Its final target parks
    /// rather than returning until a reply, settlement, or clear explicitly ends the turn.
    var annotationPointerTurnActive: Bool
    /// Set by the view after the active target's hover completes and it remains in place.
    var annotationPointerIsParked: Bool
    /// Mirrors the active target's hold policy so the reducer can change it when a turn ends.
    var activeAnnotationPointerParksAtTarget: Bool
    /// Transient AI visual guidance. Kept separate from pointer animations and user ink.
    /// During narration, geometry remains here while the captured desktop context is
    /// temporarily absent; the projection hides it until the matching scene is restored.
    var agentAnnotations: [PickyAgentAnnotation]
    var annotationSceneIdentity: PickyAnnotationSceneIdentity?
    var annotationScenePhase: PickyAnnotationScenePhase
    /// Scene recovery is useful only while narration may still need the annotation.
    /// Once the final TTS queue drains, the next mismatch clears the geometry permanently.
    var annotationSceneRecoveryAllowed: Bool
    /// Enables the explicit close control only after narration has fully concluded and
    /// the annotation is still projected on its original scene.
    var agentAnnotationsDismissible: Bool
    var overlay: PickyOverlayPhase
    var pendingTextInputs: [UUID: PickyTextInputState]
    var pendingVoiceInputs: [UUID: PickyVoiceInputState]
    var contextOwnership: [String: PickyContextOwner]
    var queuedSpeechReplies: [PickyQueuedSpeechReply]
    /// Sentence-complete response text shown independently from provider playback.
    var streamedResponseContextID: String?
    var streamedResponseText: String?
    /// Context ids that must synthesize the final full reply because their provider
    /// cannot play incremental narration chunks.
    var finalNarrationSpeechContextIDs: Set<String>
    /// Prepared visual segments keyed by protocol segment id. Geometry may arrive
    /// before prose, and prose may arrive before local geometry resolution completes.
    var visualNarrationSegments: [String: PickyVisualNarrationSegmentState]
    var visualNarrationOrder: [String]
    /// The only visual turn allowed to mutate segment state. Completed/cleared turns
    /// move to the bounded tombstone list so delayed events cannot resurrect them.
    var activeVisualNarrationTurnIdentity: PickyVisualNarrationTurnIdentity?
    var invalidatedVisualNarrationTurnIdentities: [PickyVisualNarrationTurnIdentity]
    var activeVisualNarrationIdentity: PickyVisualNarrationSegmentIdentity?
    var activeVisualNarrationSentenceCount: Int
    var visualNarrationSpeechMarkers: [UUID: PickyVisualNarrationSpeechMarker]
    /// Ordinary narration that follows a malformed visual barrier clears the prior
    /// visual only when this exact utterance starts, preserving playback alignment.
    var visualNarrationClearSpeechIDs: Set<UUID>
    /// Empty visual-only segments wait for preceding incremental speech to drain.
    var pendingVisualOnlyNarrationIdentities: [PickyVisualNarrationSegmentIdentity]
    /// Context ids whose incremental narration has already entered the TTS queue.
    /// A later final quick reply for the same context updates visible text but must not
    /// enqueue the full reply a second time.
    var streamedNarrationContextIDs: Set<String>
    /// Annotations received from the streamed DSL wait here until narration reaches
    /// their preceding-text position. They are deliberately absent from
    /// `agentAnnotations` so the overlay cannot render them early.
    var pendingAgentAnnotations: [PickyPendingAgentAnnotation]
    /// Reveal timers can wake in any order when several deadlines coincide. Keep
    /// fired timer ids until every earlier annotation has become due, then drain FIFO.
    var dueAgentAnnotationIDs: Set<UUID>
    /// Cumulative weighted narration units received for the current main-agent turn.
    var annotationNarrationWeight: Double
    /// The first accepted TTS start for this turn. It anchors visual reveal timing.
    var annotationSpeechAnchor: Date?
    /// A terminal reply/settlement was received; wait for queued speech to drain before
    /// surfacing any still-buffered shapes and sending the buddy back to the cursor.
    var annotationTurnSettled: Bool
    /// Monotonic arrival order used only to gently stagger a silent annotation-only turn.
    var annotationArrivalSequence: Int
    var lastDisplayMessage: PickyDisplayMessage?
    /// sessionID -> (inputID, contextID) captured at `agentSubmissionAccepted` so a later
    /// `.sessionTerminated` can release the matching `.waitingForAgent` output even when
    /// no `quickReply` ever arrives (HUD abort / runtime cancel). Cleared on `quickReply`
    /// for the same sessionID and on `.sessionTerminated`. Codable with a default so older
    /// on-disk journals stay loadable.
    var pendingAgentRequestsBySession: [String: PickyPendingAgentRequest]
    /// Main-turn contexts whose reply the user closed from the cancel pill, oldest first and
    /// bounded. Reply, narration, and visual narration events for these contexts present
    /// nothing; the turn itself still runs and settles normally.
    var dismissedReplyContextIDs: [String]

    nonisolated init(
        input: PickyInputPhase = .idle,
        output: PickyOutputPhase = .idle,
        pointer: PickyPointerPhase = .idle,
        pendingAnnotationPointerTargets: [PickyPointerTarget] = [],
        activeAnnotationPointerID: String? = nil,
        activeAnnotationPointerReturnsToCursor: Bool = true,
        annotationPointerTurnActive: Bool = false,
        annotationPointerIsParked: Bool = false,
        activeAnnotationPointerParksAtTarget: Bool = false,
        agentAnnotations: [PickyAgentAnnotation] = [],
        annotationSceneIdentity: PickyAnnotationSceneIdentity? = nil,
        annotationScenePhase: PickyAnnotationScenePhase = .inactive,
        annotationSceneRecoveryAllowed: Bool = false,
        agentAnnotationsDismissible: Bool = false,
        overlay: PickyOverlayPhase = .hidden,
        pendingTextInputs: [UUID: PickyTextInputState] = [:],
        pendingVoiceInputs: [UUID: PickyVoiceInputState] = [:],
        contextOwnership: [String: PickyContextOwner] = [:],
        queuedSpeechReplies: [PickyQueuedSpeechReply] = [],
        streamedResponseContextID: String? = nil,
        streamedResponseText: String? = nil,
        finalNarrationSpeechContextIDs: Set<String> = [],
        visualNarrationSegments: [String: PickyVisualNarrationSegmentState] = [:],
        visualNarrationOrder: [String] = [],
        activeVisualNarrationTurnIdentity: PickyVisualNarrationTurnIdentity? = nil,
        invalidatedVisualNarrationTurnIdentities: [PickyVisualNarrationTurnIdentity] = [],
        activeVisualNarrationIdentity: PickyVisualNarrationSegmentIdentity? = nil,
        activeVisualNarrationSentenceCount: Int = 0,
        visualNarrationSpeechMarkers: [UUID: PickyVisualNarrationSpeechMarker] = [:],
        visualNarrationClearSpeechIDs: Set<UUID> = [],
        pendingVisualOnlyNarrationIdentities: [PickyVisualNarrationSegmentIdentity] = [],
        streamedNarrationContextIDs: Set<String> = [],
        pendingAgentAnnotations: [PickyPendingAgentAnnotation] = [],
        dueAgentAnnotationIDs: Set<UUID> = [],
        annotationNarrationWeight: Double = 0,
        annotationSpeechAnchor: Date? = nil,
        annotationTurnSettled: Bool = false,
        annotationArrivalSequence: Int = 0,
        lastDisplayMessage: PickyDisplayMessage? = nil,
        pendingAgentRequestsBySession: [String: PickyPendingAgentRequest] = [:],
        dismissedReplyContextIDs: [String] = []
    ) {
        self.input = input
        self.output = output
        self.pointer = pointer
        self.pendingAnnotationPointerTargets = pendingAnnotationPointerTargets
        self.activeAnnotationPointerID = activeAnnotationPointerID
        self.activeAnnotationPointerReturnsToCursor = activeAnnotationPointerReturnsToCursor
        self.annotationPointerTurnActive = annotationPointerTurnActive
        self.annotationPointerIsParked = annotationPointerIsParked
        self.activeAnnotationPointerParksAtTarget = activeAnnotationPointerParksAtTarget
        self.agentAnnotations = agentAnnotations
        self.annotationSceneIdentity = annotationSceneIdentity
        self.annotationScenePhase = annotationScenePhase
        self.annotationSceneRecoveryAllowed = annotationSceneRecoveryAllowed
        self.agentAnnotationsDismissible = agentAnnotationsDismissible
        self.overlay = overlay
        self.pendingTextInputs = pendingTextInputs
        self.pendingVoiceInputs = pendingVoiceInputs
        self.contextOwnership = contextOwnership
        self.queuedSpeechReplies = queuedSpeechReplies
        self.streamedResponseContextID = streamedResponseContextID
        self.streamedResponseText = streamedResponseText
        self.finalNarrationSpeechContextIDs = finalNarrationSpeechContextIDs
        self.visualNarrationSegments = visualNarrationSegments
        self.visualNarrationOrder = visualNarrationOrder
        self.activeVisualNarrationTurnIdentity = activeVisualNarrationTurnIdentity
        self.invalidatedVisualNarrationTurnIdentities = invalidatedVisualNarrationTurnIdentities
        self.activeVisualNarrationIdentity = activeVisualNarrationIdentity
        self.activeVisualNarrationSentenceCount = activeVisualNarrationSentenceCount
        self.visualNarrationSpeechMarkers = visualNarrationSpeechMarkers
        self.visualNarrationClearSpeechIDs = visualNarrationClearSpeechIDs
        self.pendingVisualOnlyNarrationIdentities = pendingVisualOnlyNarrationIdentities
        self.streamedNarrationContextIDs = streamedNarrationContextIDs
        self.pendingAgentAnnotations = pendingAgentAnnotations
        self.dueAgentAnnotationIDs = dueAgentAnnotationIDs
        self.annotationNarrationWeight = annotationNarrationWeight
        self.annotationSpeechAnchor = annotationSpeechAnchor
        self.annotationTurnSettled = annotationTurnSettled
        self.annotationArrivalSequence = annotationArrivalSequence
        self.lastDisplayMessage = lastDisplayMessage
        self.pendingAgentRequestsBySession = pendingAgentRequestsBySession
        self.dismissedReplyContextIDs = dismissedReplyContextIDs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.input = try container.decode(PickyInputPhase.self, forKey: .input)
        self.output = try container.decode(PickyOutputPhase.self, forKey: .output)
        self.pointer = try container.decode(PickyPointerPhase.self, forKey: .pointer)
        self.pendingAnnotationPointerTargets = try container.decodeIfPresent([PickyPointerTarget].self, forKey: .pendingAnnotationPointerTargets) ?? []
        self.activeAnnotationPointerID = try container.decodeIfPresent(String.self, forKey: .activeAnnotationPointerID)
        self.activeAnnotationPointerReturnsToCursor = try container.decodeIfPresent(Bool.self, forKey: .activeAnnotationPointerReturnsToCursor) ?? true
        self.annotationPointerTurnActive = try container.decodeIfPresent(Bool.self, forKey: .annotationPointerTurnActive) ?? false
        self.annotationPointerIsParked = try container.decodeIfPresent(Bool.self, forKey: .annotationPointerIsParked) ?? false
        self.activeAnnotationPointerParksAtTarget = try container.decodeIfPresent(Bool.self, forKey: .activeAnnotationPointerParksAtTarget) ?? false
        self.agentAnnotations = try container.decodeIfPresent([PickyAgentAnnotation].self, forKey: .agentAnnotations) ?? []
        self.annotationSceneIdentity = try container.decodeIfPresent(PickyAnnotationSceneIdentity.self, forKey: .annotationSceneIdentity)
        self.annotationScenePhase = try container.decodeIfPresent(PickyAnnotationScenePhase.self, forKey: .annotationScenePhase) ?? .inactive
        self.annotationSceneRecoveryAllowed = try container.decodeIfPresent(Bool.self, forKey: .annotationSceneRecoveryAllowed) ?? false
        self.agentAnnotationsDismissible = try container.decodeIfPresent(Bool.self, forKey: .agentAnnotationsDismissible) ?? false
        self.overlay = try container.decode(PickyOverlayPhase.self, forKey: .overlay)
        self.pendingTextInputs = try container.decode([UUID: PickyTextInputState].self, forKey: .pendingTextInputs)
        self.pendingVoiceInputs = try container.decode([UUID: PickyVoiceInputState].self, forKey: .pendingVoiceInputs)
        self.contextOwnership = try container.decode([String: PickyContextOwner].self, forKey: .contextOwnership)
        self.queuedSpeechReplies = try container.decode([PickyQueuedSpeechReply].self, forKey: .queuedSpeechReplies)
        self.streamedResponseContextID = try container.decodeIfPresent(String.self, forKey: .streamedResponseContextID)
        self.streamedResponseText = try container.decodeIfPresent(String.self, forKey: .streamedResponseText)
        self.finalNarrationSpeechContextIDs = try container.decodeIfPresent(Set<String>.self, forKey: .finalNarrationSpeechContextIDs) ?? []
        self.visualNarrationSegments = try container.decodeIfPresent([String: PickyVisualNarrationSegmentState].self, forKey: .visualNarrationSegments) ?? [:]
        self.visualNarrationOrder = try container.decodeIfPresent([String].self, forKey: .visualNarrationOrder) ?? []
        self.activeVisualNarrationTurnIdentity = try container.decodeIfPresent(PickyVisualNarrationTurnIdentity.self, forKey: .activeVisualNarrationTurnIdentity)
        self.invalidatedVisualNarrationTurnIdentities = try container.decodeIfPresent([PickyVisualNarrationTurnIdentity].self, forKey: .invalidatedVisualNarrationTurnIdentities) ?? []
        self.activeVisualNarrationIdentity = try container.decodeIfPresent(PickyVisualNarrationSegmentIdentity.self, forKey: .activeVisualNarrationIdentity)
        self.activeVisualNarrationSentenceCount = try container.decodeIfPresent(Int.self, forKey: .activeVisualNarrationSentenceCount) ?? 0
        self.visualNarrationSpeechMarkers = try container.decodeIfPresent([UUID: PickyVisualNarrationSpeechMarker].self, forKey: .visualNarrationSpeechMarkers) ?? [:]
        self.visualNarrationClearSpeechIDs = try container.decodeIfPresent(Set<UUID>.self, forKey: .visualNarrationClearSpeechIDs) ?? []
        self.pendingVisualOnlyNarrationIdentities = try container.decodeIfPresent([PickyVisualNarrationSegmentIdentity].self, forKey: .pendingVisualOnlyNarrationIdentities) ?? []
        self.streamedNarrationContextIDs = try container.decodeIfPresent(Set<String>.self, forKey: .streamedNarrationContextIDs) ?? []
        self.pendingAgentAnnotations = try container.decodeIfPresent([PickyPendingAgentAnnotation].self, forKey: .pendingAgentAnnotations) ?? []
        self.dueAgentAnnotationIDs = try container.decodeIfPresent(Set<UUID>.self, forKey: .dueAgentAnnotationIDs) ?? []
        self.annotationNarrationWeight = try container.decodeIfPresent(Double.self, forKey: .annotationNarrationWeight) ?? 0
        self.annotationSpeechAnchor = try container.decodeIfPresent(Date.self, forKey: .annotationSpeechAnchor)
        self.annotationTurnSettled = try container.decodeIfPresent(Bool.self, forKey: .annotationTurnSettled) ?? false
        self.annotationArrivalSequence = try container.decodeIfPresent(Int.self, forKey: .annotationArrivalSequence) ?? 0
        self.lastDisplayMessage = try container.decodeIfPresent(PickyDisplayMessage.self, forKey: .lastDisplayMessage)
        // Older journals do not encode this field; treat absence as an empty map.
        self.pendingAgentRequestsBySession = try container.decodeIfPresent([String: PickyPendingAgentRequest].self, forKey: .pendingAgentRequestsBySession) ?? [:]
        self.dismissedReplyContextIDs = try container.decodeIfPresent([String].self, forKey: .dismissedReplyContextIDs) ?? []
    }
}

struct PickyPendingAgentRequest: Equatable, Codable {
    let inputID: UUID?
    let contextID: String?
}

enum PickyInputPhase: Equatable, Codable {
    case idle
    case voiceListening(inputID: UUID, targetSessionID: String?)
    case voiceFinalizing(inputID: UUID, targetSessionID: String?, transcriptPreview: String?)
    case voiceSubmitting(inputID: UUID, targetSessionID: String?, transcript: String)
    case textSubmitting(inputID: UUID, text: String)
}

enum PickyOutputPhase: Equatable, Codable {
    case idle
    case waitingForAgent(inputID: UUID?, contextID: String?, promptPreview: String?)
    case showingTextReply(contextID: String, text: String, minimumDisplayTimerID: UUID?, minimumDisplayUntil: Date?)
    case speaking(contextID: String?, speechID: UUID, text: String, minimumDisplayTimerID: UUID?, minimumDisplayUntil: Date?, finishPending: Bool)
    case suppressedReply(contextID: String, text: String, reason: PickyReplySuppressionReason, minimumDisplayTimerID: UUID?, minimumDisplayUntil: Date?)
}

struct PickyQueuedSpeechReply: Equatable, Codable {
    let contextID: String
    let text: String
    let timerID: UUID
    let speechID: UUID
    let inputID: UUID?
    let displaySource: PickyDisplaySource
    let visualNarrationMarker: PickyVisualNarrationSpeechMarker?
    /// What the bubble must show when this sentence takes the bubble over, instead of rebuilding
    /// it from the narrated sentences alone. It holds the final reply text when the final arrived
    /// while another reply was being heard (so parts the narrator never spoke, like a table, are
    /// not lost), or the text the bubble showed when another reply cut into this one (so a reply
    /// that is resumed comes back whole). It lives with the queue: clearing the queue drops it too.
    var takeoverText: String?
    /// How this sentence joins the one before it when the bubble is rebuilt from queued sentences.
    let leadingBreak: PickyNarrationLeadingBreak

    nonisolated init(
        contextID: String,
        text: String,
        timerID: UUID,
        speechID: UUID,
        inputID: UUID?,
        displaySource: PickyDisplaySource,
        visualNarrationMarker: PickyVisualNarrationSpeechMarker? = nil,
        takeoverText: String? = nil,
        leadingBreak: PickyNarrationLeadingBreak = .space
    ) {
        self.contextID = contextID
        self.text = text
        self.timerID = timerID
        self.speechID = speechID
        self.inputID = inputID
        self.displaySource = displaySource
        self.visualNarrationMarker = visualNarrationMarker
        self.takeoverText = takeoverText
        self.leadingBreak = leadingBreak
    }

    private enum CodingKeys: String, CodingKey {
        case contextID, text, timerID, speechID, inputID, displaySource, visualNarrationMarker, takeoverText, leadingBreak
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        contextID = try container.decode(String.self, forKey: .contextID)
        text = try container.decode(String.self, forKey: .text)
        timerID = try container.decode(UUID.self, forKey: .timerID)
        speechID = try container.decode(UUID.self, forKey: .speechID)
        inputID = try container.decodeIfPresent(UUID.self, forKey: .inputID)
        displaySource = try container.decode(PickyDisplaySource.self, forKey: .displaySource)
        visualNarrationMarker = try container.decodeIfPresent(PickyVisualNarrationSpeechMarker.self, forKey: .visualNarrationMarker)
        takeoverText = try container.decodeIfPresent(String.self, forKey: .takeoverText)
        leadingBreak = try container.decodeIfPresent(PickyNarrationLeadingBreak.self, forKey: .leadingBreak) ?? .space
    }
}

nonisolated struct PickyVisualNarrationTurnIdentity: Hashable, Codable {
    let contextId: String
    let generation: Int
    let turnToken: String

    init(segmentIdentity: PickyVisualNarrationSegmentIdentity) {
        contextId = segmentIdentity.contextId
        generation = segmentIdentity.contextGeneration
        turnToken = segmentIdentity.turnToken
    }
}

enum PickyVisualNarrationPlaybackMode: String, Equatable, Codable {
    case incremental
    case finalReply
    case silent
}

enum PickyResolvedVisualNarrationVisual: Equatable, Codable {
    case point(PickyPointerTarget)
    case annotations([PickyAgentAnnotation])
}

struct PickyVisualNarrationSentenceState: Equatable, Codable {
    let index: Int
    let text: String
    let precedingNarrationWeight: Double
    let playbackMode: PickyVisualNarrationPlaybackMode
    let originSource: PickyQuickReplyOriginSource?
    let replyKind: PickyQuickReplyKind?
    let sessionID: String?
}

struct PickyVisualNarrationSegmentState: Equatable, Codable, Identifiable {
    var id: String { identity.segmentId }
    let identity: PickyVisualNarrationSegmentIdentity
    var visual: PickyResolvedVisualNarrationVisual?
    var sentences: [PickyVisualNarrationSentenceState]
    var committedText: String?
    var expectedSentenceCount: Int?
}

nonisolated struct PickyVisualNarrationSpeechMarker: Equatable, Codable {
    let identity: PickyVisualNarrationSegmentIdentity
    let sentenceIndex: Int
}

enum PickyPointerPhase: Equatable, Codable {
    case idle
    case requested(PickyPointerTarget)
    case navigating(PickyPointerTarget)
    case pointing(PickyPointerTarget)
    case returning(PickyPointerTarget)

    nonisolated var target: PickyPointerTarget? {
        switch self {
        case .idle: nil
        case .requested(let target), .navigating(let target), .pointing(let target), .returning(let target): target
        }
    }
}

nonisolated extension PickyInteractionState {
    /// True while a device control run owns the mascot. Agent pointing, annotation visits, and
    /// narration points skip their mascot visit then; their drawings still render.
    var deviceControlHoldsPointer: Bool { pointer.target?.source == .deviceControl }
}

enum PickyOverlayPhase: Equatable, Codable {
    case hidden
    case visible(reason: Set<PickyOverlayReason>)
    case hiding(timerID: UUID, reason: PickyOverlayReason)
}

struct PickyTextInputState: Equatable, Codable {
    var text: String
    var contextID: String?
    var source: PickyInteractionSource

    nonisolated init(text: String, contextID: String? = nil, source: PickyInteractionSource = .text) {
        self.text = text
        self.contextID = contextID
        self.source = source
    }
}

struct PickyVoiceInputState: Equatable, Codable {
    var transcript: String?
    var targetSessionID: String?
    var contextID: String?

    nonisolated init(transcript: String? = nil, targetSessionID: String? = nil, contextID: String? = nil) {
        self.transcript = transcript
        self.targetSessionID = targetSessionID
        self.contextID = contextID
    }
}

nonisolated enum PickyContextOwner: Equatable, Codable {
    case text(inputID: UUID)
    case quickInputText(inputID: UUID)
    case voice(inputID: UUID)
    case metadataText
    case metadataVoice
    /// Armed Quick Input bypasses the ordinary text capture reducer and is recovered from
    /// the protocol's dedicated text-follow-up origin so its reply still uses cursor + TTS.
    case metadataQuickInput
    /// Synthetic owner attached when a quick reply carries the "cli" originSource. The
    /// picky CLI does not register a local interactionOwner before submitting (the
    /// submission originates outside the app), so the reducer's ownerFromMetadata maps
    /// the protocol-level origin tag to this case. It intentionally mirrors
    /// .quickInputText for presentation (cursor bubble + TTS).
    case cli
    /// Submitted from a paired phone over remote access. Nobody is necessarily
    /// at the Mac, so this owner deliberately shows no cursor bubble and plays
    /// no speech: the reply belongs on the phone, not on the desktop.
    case remote
    /// A guide-mode step follow-up the app raised after the user clicked a TARGET or HOVER
    /// (docs/device-control-design.md 8.1). The user is at the Mac, following along, so the
    /// reply uses the cursor bubble and speech like Quick Input.
    case guide
    case system
    case unknown

    var isVoiceOwned: Bool {
        switch self {
        case .voice, .metadataVoice:
            true
        case .text, .quickInputText, .metadataText, .metadataQuickInput, .cli, .remote, .guide, .system, .unknown:
            false
        }
    }

    var isTextOwned: Bool {
        switch self {
        case .text, .quickInputText, .metadataText, .metadataQuickInput, .cli, .guide:
            true
        case .voice, .metadataVoice, .remote, .system, .unknown:
            false
        }
    }

    var usesCursorResponsePresentation: Bool {
        switch self {
        case .quickInputText, .metadataQuickInput, .cli, .guide:
            true
        case .text, .voice, .metadataText, .metadataVoice, .remote, .system, .unknown:
            false
        }
    }
}

struct PickyDisplayMessage: Equatable, Codable, Identifiable {
    let id: String
    let contextID: String?
    let text: String
    let source: PickyDisplaySource
    let updatedAt: Date
}

enum PickyDisplaySource: String, Equatable, Codable {
    case textReply
    case voiceReply
    case passiveSummary
    case pickleCompletion
    case suppressed
}

/// Resolved, display-point annotation geometry rendered on a transparent overlay.
/// It is intentionally separate from both `PickyPointerTarget` and user ink.
struct PickyAgentAnnotation: Equatable, Codable, Identifiable {
    let id: String
    let shape: PickyAnnotationOverlayShape
    let displayFrame: CGRect
    var point: CGPoint?
    var endPoint: CGPoint?
    var rect: CGRect?
    var pathCommands: [PickyAgentAnnotationPathCommand]?
    var spotlight: Bool
    let label: String?
    /// Guide-mode progress such as "2/3" (guide shapes only).
    let step: String?
    /// Optional callout body for `.rect` annotations; `rect` is the source box.
    var text: String?
    /// Optional in-place translation drawn over a `.rect` annotation's area.
    var replaceText: String?
    /// Pixel sample state for `replaceText`. Without a sample the translation
    /// falls back to a callout so it never disappears.
    var replaceAppearance: PickyReplaceTextAppearance?
    let visualStyle: PickyAnnotationVisualStyle

    /// False for a guide `.step`: nothing is drawn, so there is no region for the scene monitor to watch
    /// (scrolling or typing must not clear it) and nothing for the dismiss control to take down.
    var drawsOnScreen: Bool { shape != .step }

    init(
        id: String,
        shape: PickyAnnotationOverlayShape,
        displayFrame: CGRect,
        point: CGPoint? = nil,
        endPoint: CGPoint? = nil,
        rect: CGRect? = nil,
        pathCommands: [PickyAgentAnnotationPathCommand]? = nil,
        spotlight: Bool = false,
        label: String?,
        step: String? = nil,
        text: String? = nil,
        replaceText: String? = nil,
        replaceAppearance: PickyReplaceTextAppearance? = nil,
        visualStyle: PickyAnnotationVisualStyle = .fallback
    ) {
        self.id = id
        self.shape = shape
        self.displayFrame = displayFrame
        self.point = point
        self.endPoint = endPoint
        self.rect = rect
        self.pathCommands = pathCommands
        self.spotlight = spotlight
        self.label = label
        self.step = step
        self.text = text
        self.replaceText = replaceText
        self.replaceAppearance = replaceAppearance
        self.visualStyle = visualStyle
    }

    private enum CodingKeys: String, CodingKey {
        case id, shape, displayFrame, point, endPoint, rect, pathCommands, spotlight, label, step, text, replaceText, replaceAppearance, visualStyle
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        shape = try container.decode(PickyAnnotationOverlayShape.self, forKey: .shape)
        displayFrame = try container.decode(CGRect.self, forKey: .displayFrame)
        point = try container.decodeIfPresent(CGPoint.self, forKey: .point)
        endPoint = try container.decodeIfPresent(CGPoint.self, forKey: .endPoint)
        rect = try container.decodeIfPresent(CGRect.self, forKey: .rect)
        pathCommands = try container.decodeIfPresent([PickyAgentAnnotationPathCommand].self, forKey: .pathCommands)
        spotlight = try container.decodeIfPresent(Bool.self, forKey: .spotlight) ?? false
        label = try container.decodeIfPresent(String.self, forKey: .label)
        step = try container.decodeIfPresent(String.self, forKey: .step)
        text = try container.decodeIfPresent(String.self, forKey: .text)
        replaceText = try container.decodeIfPresent(String.self, forKey: .replaceText)
        replaceAppearance = try container.decodeIfPresent(PickyReplaceTextAppearance.self, forKey: .replaceAppearance)
        visualStyle = try container.decodeIfPresent(PickyAnnotationVisualStyle.self, forKey: .visualStyle) ?? .fallback
    }
}

/// Buffered annotation metadata. `id` is a timer token rather than the visual
/// annotation id, so a later replacement cannot be revealed by an old timer.
struct PickyPendingAgentAnnotation: Equatable, Codable, Identifiable {
    let id: UUID
    let annotation: PickyAgentAnnotation
    let precedingNarrationWeight: Double
    let silentTurnSequence: Int
}

struct PickyPointerTarget: Equatable, Codable, Identifiable {
    let id: String
    let source: PickyPointerSource
    let screenLocation: CGPoint
    let displayFrame: CGRect
    let bubbleText: String?
    let duration: TimeInterval
    /// False only for an annotation visit that has another queued anchor; that visit
    /// hops directly to the next shape instead of returning to the real cursor.
    let returnsToCursor: Bool
    /// Keeps a final annotation target hovering until its streaming turn settles.
    let parksAtTarget: Bool

    nonisolated init(
        id: String,
        source: PickyPointerSource = .agent,
        screenLocation: CGPoint,
        displayFrame: CGRect,
        bubbleText: String? = nil,
        duration: TimeInterval,
        returnsToCursor: Bool = true,
        parksAtTarget: Bool = false
    ) {
        self.id = id
        self.source = source
        self.screenLocation = screenLocation
        self.displayFrame = displayFrame
        self.bubbleText = bubbleText
        self.duration = duration
        self.returnsToCursor = returnsToCursor
        self.parksAtTarget = parksAtTarget
    }

    private enum CodingKeys: String, CodingKey {
        case id, source, screenLocation, displayFrame, bubbleText, duration, returnsToCursor, parksAtTarget
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        source = try container.decode(PickyPointerSource.self, forKey: .source)
        screenLocation = try container.decode(CGPoint.self, forKey: .screenLocation)
        displayFrame = try container.decode(CGRect.self, forKey: .displayFrame)
        bubbleText = try container.decodeIfPresent(String.self, forKey: .bubbleText)
        duration = try container.decode(TimeInterval.self, forKey: .duration)
        returnsToCursor = try container.decodeIfPresent(Bool.self, forKey: .returnsToCursor) ?? true
        parksAtTarget = try container.decodeIfPresent(Bool.self, forKey: .parksAtTarget) ?? false
    }
}

nonisolated enum PickyPointerSource: String, Equatable, Codable {
    case agent
    case system
    /// The mascot's visit to the element a device control run is operating. While one holds
    /// the pointer, no other source may take the mascot (the reducer enforces it).
    case deviceControl
    /// The mascot waiting beside the last element while the caller prepares its next run (design 8.12). It
    /// yields: any other pointer may take the mascot.
    case deviceControlWaiting

    var isDeviceControl: Bool { self == .deviceControl || self == .deviceControlWaiting }
}

enum PickyPointerCancelReason: String, Equatable, Codable {
    case superseded
    case userInput
    case hidden
    case failed
    case unknown
}

enum PickyReplySuppressionReason: String, Equatable, Codable {
    case activeVoiceInput
    case staleContext
    case pickleCompletionPolicy
    case unknown
}

nonisolated enum PickyOverlayReason: String, Equatable, Codable, Hashable {
    case cursorPreferenceEnabled
    case activeVoiceInput
    case waitingForVoiceResponse
    case speakingResponse
    case activePointerAnimation
    case activeAgentAnnotations
    case activeInkCapture
    case screenContextTarget
    case transientPointerDisplay
}

enum PickySpeechStopReason: String, Equatable, Codable {
    case superseded
    case userInterrupted
    case failed
    case unknown
}
