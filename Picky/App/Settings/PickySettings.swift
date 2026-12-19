//
//  PickySettings.swift
//  Picky
//
//  Lightweight persisted settings for the local-first MVP.
//

import CoreGraphics
import Foundation

enum PickyVoiceProviderSelection: String, Codable, CaseIterable, Identifiable {
    case local
    case openai
    case azure
    case elevenLabs
    /// Online, explicit opt-in only; unavailable for speech transcription.
    case edge
    /// Groq-hosted Whisper through its OpenAI-compatible API. Transcription only.
    case groq

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .local: "Local"
        case .openai: "OpenAI"
        case .azure: "Azure OpenAI"
        case .elevenLabs: "ElevenLabs"
        case .edge: L10n.t("settings.voice.edge.provider")
        case .groq: "Groq"
        }
    }

    func displayName(for capability: PickyVoiceProviderCapability) -> String {
        switch self {
        case .local:
            switch capability {
            case .transcription: return "Apple Speech"
            case .speechPlayback: return "macOS Speech"
            }
        case .openai:
            return "OpenAI"
        case .azure:
            return "Azure OpenAI"
        case .elevenLabs:
            return "ElevenLabs"
        case .edge:
            return L10n.t("settings.voice.edge.provider")
        case .groq:
            return L10n.t("settings.voice.groq.provider")
        }
    }

    static func cases(for capability: PickyVoiceProviderCapability) -> [PickyVoiceProviderSelection] {
        switch capability {
        case .transcription:
            [.local, .groq, .openai, .azure, .elevenLabs]
        case .speechPlayback:
            [.local, .openai, .azure, .elevenLabs, .edge]
        }
    }

    /// Legacy migration: existing settings.json files may contain an `"automatic"`
    /// raw value. Treat it, and any unknown raw value, as the local provider.
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let rawValue = try container.decode(String.self)
        if rawValue == "automatic" {
            self = .local
            return
        }
        self = PickyVoiceProviderSelection(rawValue: rawValue) ?? .local
    }
}

enum PickyVoiceProviderCapability {
    case transcription
    case speechPlayback
}

enum PickyMainAgentThinkingLevel: String, Codable, CaseIterable, Identifiable {
    case off
    case minimal
    case low
    case medium
    case high
    case xhigh
    case max

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .off: L10n.t("enum.thinking.off")
        case .minimal: L10n.t("enum.thinking.minimal")
        case .low: L10n.t("enum.thinking.low")
        case .medium: L10n.t("enum.thinking.medium")
        case .high: L10n.t("enum.thinking.high")
        case .xhigh: L10n.t("enum.thinking.xhigh")
        case .max: L10n.t("enum.thinking.max")
        }
    }
}

enum PickyPickleAgentThinkingLevel: String, Codable, CaseIterable, Identifiable {
    case automatic
    case off
    case minimal
    case low
    case medium
    case high
    case xhigh
    case max

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .automatic: L10n.t("enum.thinking.pickleAuto")
        case .off: L10n.t("enum.thinking.off")
        case .minimal: L10n.t("enum.thinking.minimal")
        case .low: L10n.t("enum.thinking.low")
        case .medium: L10n.t("enum.thinking.medium")
        case .high: L10n.t("enum.thinking.high")
        case .xhigh: L10n.t("enum.thinking.xhigh")
        case .max: L10n.t("enum.thinking.max")
        }
    }

    var agentdValue: String? {
        switch self {
        case .automatic: nil
        case .off, .minimal, .low, .medium, .high, .xhigh, .max: rawValue
        }
    }
}

/// Legacy Sparkle update channel value kept for settings-file compatibility.
/// Runtime update eligibility is now fixed by the app bundle's release channel;
/// see docs/auto-update.md.
enum PickyUpdateChannel: String, Codable, CaseIterable, Identifiable {
    case stable
    case beta

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .stable: "Stable"
        case .beta: "Beta"
        }
    }
}

enum PickyScreenContextScope: String, Codable, CaseIterable, Identifiable {
    case allScreens
    case focusedScreen

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .allScreens: L10n.t("enum.screenScope.allScreens")
        case .focusedScreen: L10n.t("enum.screenScope.focused")
        }
    }
}

enum PickyArmedPickleDispatchMode: String, Codable, CaseIterable, Identifiable {
    case followUp
    case steer

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .followUp: L10n.t("enum.armedPickleDispatchMode.followUp")
        case .steer: L10n.t("enum.armedPickleDispatchMode.steer")
        }
    }
}

enum PickyScreenshotQuality: String, Codable, CaseIterable, Identifiable {
    case standard
    case onePointFive
    case double

    static let defaultMaximumDimension = 1280

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .standard: "1× (1280 px)"
        case .onePointFive: "1.5× (1920 px)"
        case .double: "2× (2560 px)"
        }
    }

    var maximumDimension: Int {
        switch self {
        case .standard: Self.defaultMaximumDimension
        case .onePointFive: 1920
        case .double: 2560
        }
    }
}

/// Whether the dock rail runs vertically along a screen side or horizontally
/// along the screen top/bottom. Derived from `PickyHUDDockSide`; the side enum
/// is the source of truth so per-display state stays a single field on disk.
enum PickyHUDDockOrientation: String, Codable, CaseIterable, Equatable {
    case vertical
    case horizontal
}

/// Screen edge where the Pickle HUD dock is anchored.
/// Defaults to `.right` to preserve existing behavior for users without the key
/// in their settings file. The dock handle double-click toggles between the
/// vertical and horizontal layouts; `.left/.right` map to the vertical layout
/// pinned to a screen side, `.top/.bottom` map to the horizontal layout pinned
/// to a screen top/bottom edge.
enum PickyHUDDockSide: String, Codable, CaseIterable, Identifiable {
    case right
    case left
    case top
    case bottom

    var id: String { rawValue }

    var orientation: PickyHUDDockOrientation {
        switch self {
        case .left, .right: .vertical
        case .top, .bottom: .horizontal
        }
    }

    /// Switch orientation while preserving a sensible side on the new axis.
    /// `anchorPercent` is interpreted as the long-axis position (Y% in vertical,
    /// X% in horizontal); a value below 50 in vertical mode means the dock is
    /// in the upper half of the screen, so flipping to horizontal lands on `.top`.
    func orientationToggled(anchorPercent: Double) -> PickyHUDDockSide {
        switch self {
        case .left, .right:
            return anchorPercent < 50 ? .top : .bottom
        case .top, .bottom:
            // Always return to `.right` when toggling back to vertical so the
            // dock lands somewhere predictable; users can drag to `.left` again.
            return .right
        }
    }
}

/// Per-display dock position state. Each display keeps its own side, anchor percent,
/// and horizontal offset so users can place the dock differently on each monitor.
struct PickyHUDDockPosition: Codable, Equatable {
    static let defaultKey = "default"

    var side: PickyHUDDockSide
    var anchorPercent: Double
    /// Cross-axis nudge in vertical mode (left/right pixel delta from the
    /// natural pinned X) and along-axis pixel delta from screen center in
    /// horizontal mode.
    var xOffset: CGFloat
    /// Cross-axis nudge in horizontal mode (Y pixel delta from the natural
    /// top/bottom pinned position). Unused in vertical mode. Defaults to 0
    /// so existing per-display settings on disk decode without migration.
    var yOffset: CGFloat

    init(
        side: PickyHUDDockSide,
        anchorPercent: Double,
        xOffset: CGFloat,
        yOffset: CGFloat = 0
    ) {
        self.side = side
        self.anchorPercent = anchorPercent
        self.xOffset = xOffset
        self.yOffset = yOffset
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        side = try container.decode(PickyHUDDockSide.self, forKey: .side)
        anchorPercent = try container.decode(Double.self, forKey: .anchorPercent)
        xOffset = try container.decode(CGFloat.self, forKey: .xOffset)
        yOffset = try container.decodeIfPresent(CGFloat.self, forKey: .yOffset) ?? 0
    }

    static func defaults() -> PickyHUDDockPosition {
        PickyHUDDockPosition(
            side: .right,
            anchorPercent: PickySettings.defaultDockTopAnchorPercent,
            xOffset: 0,
            yOffset: 0
        )
    }

    static func resolved(in positions: [String: PickyHUDDockPosition], displayKey: String) -> PickyHUDDockPosition {
        positions[displayKey] ?? positions[defaultKey] ?? defaults()
    }
}

/// User-facing size preset for the Pickle HUD dock rail. Large maps to the
/// original redesigned dimensions; Medium and Small step down from there.
enum PickyHUDDockSizePreset: String, Codable, CaseIterable, Identifiable {
    case small = "s"
    case medium = "m"
    case large = "l"

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .small: "S"
        case .medium: "M"
        case .large: "L"
        }
    }

    var scale: Double {
        switch self {
        case .small: 0.72
        case .medium: 0.86
        case .large: 1.0
        }
    }
}

/// User-resized conversation card dimensions for the Pickle HUD. Stored per display
/// so a large external monitor can keep a wider card without making the laptop HUD
/// unusable. Missing entries mean "use the built-in automatic size".
struct PickyHUDCardSize: Codable, Equatable {
    var width: CGFloat
    var height: CGFloat

    static let defaultWidth: CGFloat = PickyHUDDockLayout.detailWidth
    static let defaultHeight: CGFloat = 420
    // Hard cap is intentionally large; the real ceiling is computed per-screen at
    // runtime by `PickyHUDOverlayManager.computeAvailableCardMaxWidth/Height` so the
    // card can grow to nearly the full visibleFrame on big external displays.
    static let widthRange: ClosedRange<CGFloat> = 360...10_000
    static let heightRange: ClosedRange<CGFloat> = 320...10_000

    static func clamped(
        width: CGFloat,
        height: CGFloat,
        maxWidth: CGFloat = widthRange.upperBound,
        maxHeight: CGFloat = heightRange.upperBound
    ) -> PickyHUDCardSize {
        let resolvedMaxWidth = max(widthRange.lowerBound, min(widthRange.upperBound, maxWidth))
        let resolvedMaxHeight = max(heightRange.lowerBound, min(heightRange.upperBound, maxHeight))
        return PickyHUDCardSize(
            width: min(max(width, widthRange.lowerBound), resolvedMaxWidth).rounded(.toNearestOrAwayFromZero),
            height: min(max(height, heightRange.lowerBound), resolvedMaxHeight).rounded(.toNearestOrAwayFromZero)
        )
    }

    func clamped(maxWidth: CGFloat = widthRange.upperBound, maxHeight: CGFloat = heightRange.upperBound) -> PickyHUDCardSize {
        Self.clamped(width: width, height: height, maxWidth: maxWidth, maxHeight: maxHeight)
    }
}

/// Persisted frame for one of Picky's detached AppKit panels (markdown report viewer,
/// tool history viewer). Replaces NSWindow's `setFrameAutosaveName`,
/// which silently no-ops on every panel after the first when several share the same
/// autosave slot. Saving a single struct per panel kind makes the latest user-moved
/// frame win regardless of how many panels of that kind are simultaneously open.
struct PickyDetachedPanelFrame: Codable, Equatable {
    var x: CGFloat
    var y: CGFloat
    var width: CGFloat
    var height: CGFloat

    init(x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    init(_ rect: CGRect) {
        self.init(x: rect.origin.x, y: rect.origin.y, width: rect.size.width, height: rect.size.height)
    }

    var cgRect: CGRect { CGRect(x: x, y: y, width: width, height: height) }

    /// Parses the screen-relative frame string AppKit writes for `setFrameAutosaveName(_:)`
    /// (e.g. `"0 12 960 1055 0 0 1728 1079"`). Used as a one-shot migration so users who
    /// already have a saved position in `UserDefaults` don't lose it when we move
    /// persistence into `PickySettings`. Returns nil for any malformed value.
    static func parseLegacyAutosave(_ raw: String) -> PickyDetachedPanelFrame? {
        let parts = raw.split(separator: " ", omittingEmptySubsequences: true).compactMap { Double($0) }
        guard parts.count >= 4 else { return nil }
        let width = CGFloat(parts[2])
        let height = CGFloat(parts[3])
        guard width > 0, height > 0 else { return nil }
        return PickyDetachedPanelFrame(x: CGFloat(parts[0]), y: CGFloat(parts[1]), width: width, height: height)
    }
}

/// User zoom level for the markdown report viewer and the
/// global app surface (HUD/Conversation/Companion/Settings/Feedback). Each surface
/// keeps its own multiplier so increasing terminal cell density does not also blow up
/// the markdown body. Bounded by `PickyFontScales.minimum`/`.maximum` (or the
/// narrower app range) before persisting so a corrupted settings file can't push the
/// UI into an unusable scale on next launch.
struct PickyFontScales: Codable, Equatable {
    var markdownReport: Double
    var terminal: Double
    /// Global app font scale. Narrower range than report/terminal because the app
    /// surface has fixed-width controls that can't absorb arbitrary zoom.
    var app: Double

    static let minimum: Double = 0.7
    static let maximum: Double = 2.5
    static let step: Double = 0.1
    /// App-wide scale stays within 0.9...1.3 (10% steps) — outside this band the
    /// Companion/Settings forms truncate fixed-width controls.
    static let appMinimum: Double = 0.9
    static let appMaximum: Double = 1.3
    static let appStep: Double = 0.1
    static let defaults = PickyFontScales(markdownReport: 1.0, terminal: 1.0, app: 1.0)

    static func clamped(_ value: Double) -> Double {
        // Round to one decimal to avoid floating-point drift accumulating across `+0.1` taps.
        let rounded = (value * 10).rounded() / 10
        return min(max(rounded, minimum), maximum)
    }

    static func clampedApp(_ value: Double) -> Double {
        let rounded = (value * 10).rounded() / 10
        return min(max(rounded, appMinimum), appMaximum)
    }
}

/// Defaults captured only when a new Pickle is created. Existing Pickles own
/// their independent Main Picky and macOS completion settings.
struct PickyNotificationPreferences: Codable, Equatable {
    var notifyMainOnCompletionForNewPickles: Bool
    var notifyMacOSOnCompletionForNewPickles: Bool
    var notifyOnFailed: Bool
    var notifyOnWaitingForInput: Bool

    /// Source compatibility for settings callers from the released global
    /// macOS success toggle. It now controls only the future-Pickle default.
    var notifyOnCompleted: Bool {
        get { notifyMacOSOnCompletionForNewPickles }
        set { notifyMacOSOnCompletionForNewPickles = newValue }
    }

    init(
        notifyMainOnCompletionForNewPickles: Bool = false,
        notifyMacOSOnCompletionForNewPickles: Bool = false,
        notifyOnFailed: Bool = true,
        notifyOnWaitingForInput: Bool = true
    ) {
        self.notifyMainOnCompletionForNewPickles = notifyMainOnCompletionForNewPickles
        self.notifyMacOSOnCompletionForNewPickles = notifyMacOSOnCompletionForNewPickles
        self.notifyOnFailed = notifyOnFailed
        self.notifyOnWaitingForInput = notifyOnWaitingForInput
    }

    init(
        notifyOnCompleted: Bool,
        notifyOnFailed: Bool,
        notifyOnWaitingForInput: Bool
    ) {
        self.init(
            notifyMacOSOnCompletionForNewPickles: notifyOnCompleted,
            notifyOnFailed: notifyOnFailed,
            notifyOnWaitingForInput: notifyOnWaitingForInput
        )
    }

    enum CodingKeys: String, CodingKey {
        case notifyMainOnCompletionForNewPickles
        case notifyMacOSOnCompletionForNewPickles
        case notifyOnFailed
        case notifyOnWaitingForInput
        // Released global macOS completion toggle. It seeds future Pickles only.
        case notifyOnCompleted
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        notifyMainOnCompletionForNewPickles = try container.decodeIfPresent(Bool.self, forKey: .notifyMainOnCompletionForNewPickles) ?? false
        notifyMacOSOnCompletionForNewPickles = try container.decodeIfPresent(Bool.self, forKey: .notifyMacOSOnCompletionForNewPickles)
            ?? container.decodeIfPresent(Bool.self, forKey: .notifyOnCompleted)
            ?? false
        notifyOnFailed = try container.decodeIfPresent(Bool.self, forKey: .notifyOnFailed) ?? true
        notifyOnWaitingForInput = try container.decodeIfPresent(Bool.self, forKey: .notifyOnWaitingForInput) ?? true
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(notifyMainOnCompletionForNewPickles, forKey: .notifyMainOnCompletionForNewPickles)
        try container.encode(notifyMacOSOnCompletionForNewPickles, forKey: .notifyMacOSOnCompletionForNewPickles)
        try container.encode(notifyOnFailed, forKey: .notifyOnFailed)
        try container.encode(notifyOnWaitingForInput, forKey: .notifyOnWaitingForInput)
    }

    static let defaults = PickyNotificationPreferences()
}

struct PickySettings: Codable, Equatable {
    var defaultCwd: String
    var mainAgentCwd: String
    var worktreeParent: String
    var preferredToolVisibility: String
    var readOnlyInvestigationPreference: Bool
    var daemonPath: String
    var logPath: String
    /// Empty means auto-discover: PI_CODING_AGENT_DIR/bin/pi, PATH (`which pi`),
    /// then the legacy ~/.pi/agent/bin/pi fallback.
    var piBinaryPath: String
    /// Empty means use PI_CODING_AGENT_DIR from the launch environment when present,
    /// then fallback to ~/.pi/agent.
    var piCodingAgentDir: String
    var sttProvider: PickyVoiceProviderSelection
    var ttsProvider: PickyVoiceProviderSelection
    /// When false, Picky still shows text replies but skips spoken TTS playback.
    var ttsEnabled: Bool
    /// When true, paid TTS providers (ElevenLabs, OpenAI, Azure) skip synthesis
    /// while the Mac's output is muted. Off by default.
    var ttsSkipWhileMuted: Bool
    /// Selected Microsoft Edge Read Aloud voice when `.edge` is the TTS provider.
    /// This has no effect until the user explicitly selects Edge TTS.
    var edgeTTSVoice: String
    /// Picky built-in tools the user has explicitly disabled. Pickle CLI
    /// operations are always available and are not represented here. Retired
    /// or unknown raw values from older settings files are discarded on load.
    var disabledBuiltinTools: Set<PickyBuiltinTool>
    /// Bundle identifiers the user never wants operated, on top of the fixed list that cannot be lifted.
    var deviceControlBlockedBundleIDs: [String]
    /// Whether Picky presses Allow, or Cancel to deny, in Chrome's own "Allow remote debugging?" dialog while
    /// `picky chrome` connects, and after how long a countdown the user can stop.
    var chromeAutoAllow: PickyChromeAutoAllowMode
    /// How long a `picky device` input waits for the mascot to reach and press its target.
    var deviceControlActionSpeed: PickyDeviceControlActionSpeed
    /// When `picky device` counts the user as away and may finish a step in front (design 8.5.6).
    var deviceControlAwayDelay: PickyDeviceControlAwayDelay
    var deviceControlIgnoresKeepAwakeTools: Bool
    // Voice provider API keys live in `PickySecretStore` (Keychain), not here.
    /// Full Azure OpenAI audio/transcriptions URL copied from the Azure portal.
    /// Picky parses the base endpoint, deployment name, and api-version from it.
    var azureOpenAIEndpoint: String
    /// Full Azure OpenAI audio/speech URL copied from the Azure portal.
    /// Kept separate from STT because speech usually uses a different deployment/path.
    var azureOpenAITTSEndpoint: String
    var azureOpenAITTSVoice: String
    var azureSTTPreferredLanguage: String
    // OpenAI direct (api.openai.com). Empty values mean "not configured".
    var openAITTSVoice: String
    var openAITTSModel: String
    var openAISTTModel: String
    var openAISTTPreferredLanguage: String
    /// OpenAI TTS base URL override. Empty = default api.openai.com. Setting this
    /// lets the user point Picky at any OpenAI-compatible HTTP server (e.g. a
    /// local proxy that translates to Edge TTS, LocalAI, Piper, Together, Groq,
    /// or self-hosted inference). Picky never reads what runs behind this URL —
    /// it just speaks the standard OpenAI Audio protocol. Validation happens at
    /// trim time; an unparseable string falls back to the default at runtime.
    var openAITTSBaseURL: String

    /// OpenAI STT base URL override. Same semantics as `openAITTSBaseURL` for
    /// the transcriptions endpoint.
    var openAISTTBaseURL: String
    // ElevenLabs TTS — empty values fall back to environment variables.
    var elevenLabsTTSVoiceID: String
    var elevenLabsTTSModel: String
    var elevenLabsTTSOutputFormat: String
    var elevenLabsTTSBaseURL: String
    // ElevenLabs STT — empty `elevenLabsSTTModel` falls back to
    // `ElevenLabsTranscriptionProvider.defaultModelID` (currently `scribe_v2`;
    // the legacy `scribe_v1` is deprecated by ElevenLabs as of 2026).
    var elevenLabsSTTModel: String
    var elevenLabsSTTLanguage: String
    // Groq STT (OpenAI-compatible Whisper). Empty model falls back to
    // `GroqTranscriptionDefaults.accurateModelName`; empty language means auto-detect.
    var groqSTTModel: String
    var groqSTTLanguage: String
    /// Comma- or newline-separated spellings sent as transcription hints by
    /// prompt-capable providers (Groq, OpenAI, Azure). Placed before automatic
    /// context terms so they survive prompt truncation.
    var sttVocabulary: String
    /// Whether the frontmost app/window terms are added to transcription hints.
    var sttIncludesContextTerms: Bool
    var appearance: PickyAppearanceMode
    var notifications: PickyNotificationPreferences
    var cursor: PickyCursorPreferences
    var overlayBubbles: PickyOverlayBubblePreferences
    var showOverlayInScreenRecordings: Bool // Overlay in other apps' recordings (PickyOverlayScreenRecordingPolicy).
    var fontScales: PickyFontScales
    /// The colors Picky draws with instead of its own (`picky ui-theme-apply`). Nil is Picky's own look.
    var uiTheme: PickyThemeDocument?
    /// Empty means Picky follows Pi's own default model/settings. Non-empty is a
    /// provider/model pattern returned by picky-agentd, for example `anthropic/claude-sonnet-4-5`.
    var mainAgentModelPattern: String
    var mainAgentThinkingLevel: PickyMainAgentThinkingLevel
    /// Provider fast mode for the main agent. Off by default because it costs more;
    /// it applies only while the main model supports it.
    var mainAgentFastMode: Bool
    /// Empty/automatic means new Pickles follow Pi's global defaults. Non-empty values are
    /// initial overrides applied only when a Pickle runtime is created; users can still cycle
    /// model/thinking level inside the running Pickle afterward.
    var pickleAgentModelPattern: String
    var pickleAgentThinkingLevel: PickyPickleAgentThinkingLevel
    /// Models for Picky's Tasks, one per level. Automatic follows the main model's provider.
    var taskModelPresets: PickyTaskModelPresetSettings
    /// Model for memory cleanup (`provider/id`). Empty follows the Task fast level.
    var memoryCleanupModelPattern: String
    /// Model for meeting notes (`provider/id`). Empty follows the Task fast level.
    var meetingNotesModelPattern: String
    /// Whether Picky names a new Pickle from its first message. A name the user gives always wins.
    var pickleAutoNameEnabled: Bool
    /// Model that names Pickles (`provider/id`). Empty follows the Task fast level.
    var pickleAutoNameModelPattern: String
    /// Whether Picky decides how a message sent to a working Pickle is delivered (Hub > Plugins > Auto delivery). Off: every plain send is a steer.
    var pickleAutoRouteEnabled: Bool
    /// Model that decides how a message sent to a working Pickle is delivered (`provider/id`). Empty follows the Task fast level.
    var pickleAutoRouteModelPattern: String
    /// Model a virtual meeting talks with (`provider/id`). Empty follows the Task fast level.
    var virtualMeetingModelPattern: String
    var screenContextScope: PickyScreenContextScope
    var armedPickleDispatchMode: PickyArmedPickleDispatchMode
    var screenshotQuality: PickyScreenshotQuality
    /// When `true`, Picky includes screenshots only for displays where the user
    /// drew a freehand mark during this turn. Per-display choices made from the
    /// capture-context status control override this automatic gate. Displays
    /// that do not survive the gate are skipped before screenshot capture.
    /// Default is `false` for parity with the long-standing always-attach behavior.
    var attachScreenshotsOnlyWhenInked: Bool
    var useConversationCard: Bool
    var pushToTalkShortcut: PickyShortcutSpec
    var quickInputShortcut: PickyShortcutSpec
    var focusPickleShortcut: PickyShortcutSpec
    /// Vertical anchor for the HUD dock's top edge, expressed as a percentage of the
    /// current screen's `visibleFrame` height measured from the top. Synced across all
    /// Per-display dock position state keyed by display ID. Each monitor remembers
    /// its own dock side, anchor percent, and horizontal offset so users can place
    /// the dock independently on each screen. Falls back to `PickyHUDDockPosition.defaults()`
    /// when a display has not yet been configured.
    var hudDockPositions: [String: PickyHUDDockPosition]
    /// Whether the list dock's one-time group expansion has run. The folder
    /// dock persisted every group as collapsed; the list dock shows members
    /// inline, so groups are expanded once on the first list-dock load.
    var hudDockGroupsExpandedForListDock: Bool
    /// Legacy default visibility for HUD dock panels. Existing settings files
    /// use this value for every display until a display-specific override exists.
    var hudDockVisible: Bool
    /// Per-display HUD dock visibility overrides keyed by display ID. A missing
    /// entry inherits `hudDockVisible`, preserving legacy all-display behavior.
    var hudDockVisibilityByDisplayID: [String: Bool]
    /// Legacy default for displays without a user-selected dock size.
    var hudDockSizePreset: PickyHUDDockSizePreset
    /// Explicit screen-local sizes. No display-type inference is applied.
    var hudDockSizePresetsByDisplayID: [String: PickyHUDDockSizePreset]
    /// Screen-local group presentation; membership and ordering remain shared.
    /// Missing group entries inherit the legacy layout collapse state.
    var hudDockGroupCollapseByDisplayID: [String: [String: Bool]]
    /// Displays whose vertical dock the user pinned open with the dock ribbon.
    /// Only pinned displays have an entry; a missing entry auto-collapses.
    var hudDockExpansionPinnedByDisplayID: [String: Bool]
    /// Per-display user-resized conversation card dimensions. Missing display entries
    /// use the built-in automatic card size.
    var hudCardSizes: [String: PickyHUDCardSize]
    /// Legacy Sparkle channel preference kept for settings-file compatibility.
    /// Current builds derive update eligibility from `PickyBuildInfo.releaseChannel`.
    var updateChannel: PickyUpdateChannel
    /// When false, Sparkle only checks for updates when the user picks
    /// "Check for Updates…" from the menu or the Status panel.
    var updatesAutomaticChecksEnabled: Bool
    /// `true` once the user explicitly **uninstalled** the `/usr/local/bin/picky`
    /// shell wrapper from Settings. Set so the app-launch auto-installer does
    /// not silently re-add the command after they removed it. The Settings
    /// Install button flips this back to `false` so they can opt back in.
    var shellCommandAutoInstallOptedOut: Bool
    /// When true (default) the main-thread watchdog runs and offers a
    /// recovery dialog when the UI becomes unresponsive. Off-switch is
    /// exposed for developers/QA who deliberately freeze the UI to debug.
    var mainThreadWatchdogEnabled: Bool
    /// When true (default) agentd permanently deletes every Pickle archived
    /// more than 30 days ago, whatever its status, each time it starts. Passed
    /// to every daemon launch as `PICKY_ARCHIVED_PICKLE_AUTO_DELETE`.
    var archivedPickleAutoDeleteEnabled: Bool
    /// Set once the open-at-login choice exists (default on a fresh install, an
    /// explicit switch, or an upgrade keeping its state). After that Picky never
    /// registers the login item on its own; macOS holds the current on/off state.
    var loginItemChoiceRecorded: Bool
    /// True from the moment a fresh install registers the login item by default
    /// until the user has seen or changed the choice in the Hub. Absent in files
    /// written by earlier builds, so upgrades never see the first-run row.
    var loginItemFirstRunReviewPending: Bool
    /// True on a fresh install until the open-at-login switch is first shown. The default
    /// registration waits for that moment, so macOS's "Login Item Added" notice arrives
    /// while the user is looking at the switch that turns it off. Absent in earlier files.
    var loginItemDefaultRegistrationPending: Bool
    /// User-facing chrome language. `.system` follows whatever language macOS
    /// surfaces via `Locale.preferredLanguages`; the explicit cases pin the
    /// app even when the OS is set to something else. Adding a language is
    /// just a new `PickyLanguage` case + catalog entry.
    var appLanguage: PickyLanguage
    /// Recently used working folders for manual Pickle creation. Kept small so
    /// the dock picker stays lightweight and focused on the common paths.
    var recentPickleCwds: [String]
    /// User-pinned working folders for manual Pickle creation. Pinned folders are
    /// shown ahead of recent folders and are not capped by the recent-folder limit.
    var pinnedPickleCwds: [String]
    /// Last user-moved frame for each kind of detached panel (markdown report
    /// viewer, tool history viewer), keyed by
    /// `PickyDetachedPanelKind.rawValue`. Empty/missing entries fall back to
    /// the panel's built-in `targetFrame()`.
    var detachedPanelFrames: [String: PickyDetachedPanelFrame]
    /// Last user-selected outline visibility for detached markdown report viewers.
    /// Shared across reports so each newly opened viewer restores the most recent choice.
    var reportViewerOutlinePresented: Bool
    /// Last diff layout chosen in a review window; new windows open with it.
    var reviewDiffLayout: PickyReviewDiffLayout
    /// Review window sidebar width the user dragged to; nil keeps the default.
    var reviewSidebarWidth: Double?
    /// Height of the review sidebar's branch and commit area the user dragged
    /// to; nil fits the commits.
    var reviewTimelineHeight: Double?
    /// Whether review windows wrap long lines instead of scrolling sideways.
    var reviewWrapsLines: Bool
    /// Persisted dock layout for user-created Pickle groups. Source of truth
    /// for top-level icon/group order; ungrouped sessions live as
    /// `.session(id)` entries and groups as `.group(PickyDockGroup)` with
    /// their own ordered member lists. Empty on fresh installs and on builds
    /// older than the grouping feature — `PickySessionListViewModel` seeds it
    /// from the legacy `manualOrder` UserDefaults on first migration.
    var dockLayout: PickyDockLayout
    /// Remote phone access over the user's own tailnet or tunnel. Off by
    /// default; see docs/remote-pwa-plan.md.
    var remoteAccess: PickyRemoteAccessSettings
    /// Inbox choices of this Mac; see `PickyInboxSettings`. Files from before the inbox decode to the defaults; files 0.20.7 and
    /// 0.20.8-beta.1 wrote keep them under `reminders` (`LegacyCodingKeys`).
    var inbox: PickyInboxSettings
    /// The virtual meeting start sheet's last choices; see `PickyVirtualMeetingSettings`. Files from before decode to the defaults.
    var virtualMeeting = PickyVirtualMeetingSettings.defaults
    /// Whether the Host keeps running after Picky quits; see `PickyBackgroundHostSettings`. Files from before decode to off.
    var backgroundHost = PickyBackgroundHostSettings.defaults
    /// User-chosen display name of the always-on main agent. Picky stays the
    /// product name; this value is display data only (never an identifier).
    /// Malformed stored values read as `Picky` without writing. An explicit
    /// later settings save persists that fallback alongside the requested change.
    var mainAgentDisplayName: String
    /// True once the user has picked a name (the default included). Fresh
    /// installs start `false`; files written before this field existed decode
    /// as `true` so existing users are not sent through naming.
    var mainAgentNameSetupCompleted: Bool
    /// First-run setup milestones. Fresh installs start in setup; files written
    /// before this field existed decode as completed, so existing users are never
    /// sent back through it. Accounts and permissions are not stored here.
    var onboardingProgress: PickyOnboardingProgress

    /// Absolute persistence bounds. The live drag clamp narrows the upper bound
    /// further per-screen so at least one dock handle slot (`keepVisible`) stays
    /// on-screen; this wide range only exists so a value dragged on a tall display
    /// survives reload instead of being snapped back to the old 70% cap.
    static let dockTopAnchorPercentRange: ClosedRange<Double> = 1.0...98.0
    static let defaultDockTopAnchorPercent: Double = 22.0
    static let maxStoredRecentPickleCwds = 8
    static let maxVisibleRecentPickleCwds = 5
    static let maxVisibleRecentPickleCwdsWhenPinned = 3

    /// Clamp any incoming value (slider, persisted file, programmatic) to the supported
    /// range. Out-of-range values can come from corrupted settings files or a future
    /// version that widens the range; clamping keeps the runtime in a known-good zone.
    static func clampedDockTopAnchorPercent(_ value: Double) -> Double {
        if !value.isFinite { return defaultDockTopAnchorPercent }
        return min(max(value, dockTopAnchorPercentRange.lowerBound), dockTopAnchorPercentRange.upperBound)
    }

    init(
        defaultCwd: String,
        mainAgentCwd: String? = nil,
        worktreeParent: String,
        preferredToolVisibility: String,
        readOnlyInvestigationPreference: Bool,
        daemonPath: String,
        logPath: String,
        piBinaryPath: String = "",
        piCodingAgentDir: String = "",
        sttProvider: PickyVoiceProviderSelection = .local,
        ttsProvider: PickyVoiceProviderSelection = .local,
        ttsEnabled: Bool = true,
        ttsSkipWhileMuted: Bool = false,
        edgeTTSVoice: String = "ko-KR-SunHiNeural",
        disabledBuiltinTools: Set<PickyBuiltinTool> = [],
        deviceControlBlockedBundleIDs: [String] = [],
        chromeAutoAllow: PickyChromeAutoAllowMode = .standard,
        deviceControlActionSpeed: PickyDeviceControlActionSpeed = .standard,
        deviceControlAwayDelay: PickyDeviceControlAwayDelay = .standard,
        deviceControlIgnoresKeepAwakeTools: Bool = false,
        azureOpenAIEndpoint: String = "",
        azureOpenAITTSEndpoint: String = "",
        azureOpenAITTSVoice: String = "",
        azureSTTPreferredLanguage: String = "",
        openAITTSVoice: String = "",
        openAITTSModel: String = "",
        openAISTTModel: String = "",
        openAISTTPreferredLanguage: String = "",
        openAITTSBaseURL: String = "",
        openAISTTBaseURL: String = "",
        elevenLabsTTSVoiceID: String = "",
        elevenLabsTTSModel: String = "",
        elevenLabsTTSOutputFormat: String = "",
        elevenLabsTTSBaseURL: String = "",
        elevenLabsSTTModel: String = "",
        elevenLabsSTTLanguage: String = "",
        groqSTTModel: String = "",
        groqSTTLanguage: String = "",
        sttVocabulary: String = PickyTranscriptionVocabulary.defaultTermsText,
        sttIncludesContextTerms: Bool = true,
        appearance: PickyAppearanceMode = .dark,
        notifications: PickyNotificationPreferences = .defaults,
        cursor: PickyCursorPreferences = .defaults,
        overlayBubbles: PickyOverlayBubblePreferences = .defaults,
        showOverlayInScreenRecordings: Bool = false,
        fontScales: PickyFontScales = .defaults,
        uiTheme: PickyThemeDocument? = nil,
        mainAgentModelPattern: String = "",
        mainAgentThinkingLevel: PickyMainAgentThinkingLevel = .off,
        mainAgentFastMode: Bool = false,
        pickleAgentModelPattern: String = "",
        pickleAgentThinkingLevel: PickyPickleAgentThinkingLevel = .automatic,
        taskModelPresets: PickyTaskModelPresetSettings = .automatic,
        memoryCleanupModelPattern: String = "",
        meetingNotesModelPattern: String = "",
        pickleAutoNameEnabled: Bool = true,
        pickleAutoNameModelPattern: String = "",
        pickleAutoRouteEnabled: Bool = false,
        pickleAutoRouteModelPattern: String = "",
        virtualMeetingModelPattern: String = "",
        screenContextScope: PickyScreenContextScope = .focusedScreen,
        armedPickleDispatchMode: PickyArmedPickleDispatchMode = .followUp,
        screenshotQuality: PickyScreenshotQuality = .onePointFive,
        attachScreenshotsOnlyWhenInked: Bool = false,
        useConversationCard: Bool = true,
        pushToTalkShortcut: PickyShortcutSpec = .defaultPushToTalk,
        quickInputShortcut: PickyShortcutSpec = .defaultQuickInput,
        focusPickleShortcut: PickyShortcutSpec = .defaultFocusPickle,
        hudDockPositions: [String: PickyHUDDockPosition] = [:],
        hudDockGroupsExpandedForListDock: Bool = false,
        hudDockVisible: Bool = true,
        hudDockVisibilityByDisplayID: [String: Bool] = [:],
        hudDockSizePreset: PickyHUDDockSizePreset = .medium,
        hudDockSizePresetsByDisplayID: [String: PickyHUDDockSizePreset] = [:],
        hudDockGroupCollapseByDisplayID: [String: [String: Bool]] = [:],
        hudDockExpansionPinnedByDisplayID: [String: Bool] = [:],
        hudCardSizes: [String: PickyHUDCardSize] = [:],
        updateChannel: PickyUpdateChannel = .stable,
        updatesAutomaticChecksEnabled: Bool = true,
        shellCommandAutoInstallOptedOut: Bool = false,
        mainThreadWatchdogEnabled: Bool = true,
        archivedPickleAutoDeleteEnabled: Bool = true,
        loginItemChoiceRecorded: Bool = false,
        loginItemFirstRunReviewPending: Bool = false,
        loginItemDefaultRegistrationPending: Bool = false,
        appLanguage: PickyLanguage = .system,
        recentPickleCwds: [String] = [],
        pinnedPickleCwds: [String] = [],
        detachedPanelFrames: [String: PickyDetachedPanelFrame] = [:],
        reportViewerOutlinePresented: Bool = false,
        reviewDiffLayout: PickyReviewDiffLayout = .unified,
        reviewSidebarWidth: Double? = nil,
        reviewTimelineHeight: Double? = nil,
        reviewWrapsLines: Bool = false,
        dockLayout: PickyDockLayout = .empty,
        remoteAccess: PickyRemoteAccessSettings = .defaults,
        inbox: PickyInboxSettings = .defaults,
        mainAgentDisplayName: String = PickyMainAgentNamePolicy.defaultName,
        mainAgentNameSetupCompleted: Bool = true,
        onboardingProgress: PickyOnboardingProgress = .legacyCompleted
    ) {
        self.defaultCwd = defaultCwd
        self.mainAgentCwd = mainAgentCwd ?? defaultCwd
        self.worktreeParent = worktreeParent
        self.preferredToolVisibility = preferredToolVisibility
        self.readOnlyInvestigationPreference = readOnlyInvestigationPreference
        self.daemonPath = daemonPath
        self.logPath = logPath
        self.piBinaryPath = piBinaryPath
        self.piCodingAgentDir = piCodingAgentDir
        self.sttProvider = sttProvider
        self.ttsProvider = ttsProvider
        self.ttsEnabled = ttsEnabled
        self.ttsSkipWhileMuted = ttsSkipWhileMuted
        self.edgeTTSVoice = edgeTTSVoice
        self.disabledBuiltinTools = disabledBuiltinTools
        self.deviceControlBlockedBundleIDs = deviceControlBlockedBundleIDs
        self.chromeAutoAllow = chromeAutoAllow
        self.deviceControlActionSpeed = deviceControlActionSpeed
        self.deviceControlAwayDelay = deviceControlAwayDelay
        self.deviceControlIgnoresKeepAwakeTools = deviceControlIgnoresKeepAwakeTools
        self.azureOpenAIEndpoint = azureOpenAIEndpoint
        self.azureOpenAITTSEndpoint = azureOpenAITTSEndpoint
        self.azureOpenAITTSVoice = azureOpenAITTSVoice
        self.azureSTTPreferredLanguage = azureSTTPreferredLanguage
        self.openAITTSVoice = openAITTSVoice
        self.openAITTSModel = openAITTSModel
        self.openAISTTModel = openAISTTModel
        self.openAISTTPreferredLanguage = openAISTTPreferredLanguage
        self.openAITTSBaseURL = openAITTSBaseURL
        self.openAISTTBaseURL = openAISTTBaseURL
        self.elevenLabsTTSVoiceID = elevenLabsTTSVoiceID
        self.elevenLabsTTSModel = elevenLabsTTSModel
        self.elevenLabsTTSOutputFormat = elevenLabsTTSOutputFormat
        self.elevenLabsTTSBaseURL = elevenLabsTTSBaseURL
        self.elevenLabsSTTModel = elevenLabsSTTModel
        self.elevenLabsSTTLanguage = elevenLabsSTTLanguage
        self.groqSTTModel = groqSTTModel
        self.groqSTTLanguage = groqSTTLanguage
        self.sttVocabulary = sttVocabulary
        self.sttIncludesContextTerms = sttIncludesContextTerms
        self.appearance = appearance
        self.notifications = notifications
        self.cursor = cursor
        self.overlayBubbles = overlayBubbles
        self.showOverlayInScreenRecordings = showOverlayInScreenRecordings
        self.fontScales = fontScales
        self.uiTheme = uiTheme
        self.mainAgentModelPattern = mainAgentModelPattern
        self.mainAgentThinkingLevel = mainAgentThinkingLevel
        self.mainAgentFastMode = mainAgentFastMode
        self.pickleAgentModelPattern = pickleAgentModelPattern
        self.pickleAgentThinkingLevel = pickleAgentThinkingLevel
        self.taskModelPresets = taskModelPresets
        self.memoryCleanupModelPattern = memoryCleanupModelPattern
        self.meetingNotesModelPattern = meetingNotesModelPattern
        self.pickleAutoNameEnabled = pickleAutoNameEnabled
        self.pickleAutoNameModelPattern = pickleAutoNameModelPattern
        self.pickleAutoRouteEnabled = pickleAutoRouteEnabled
        self.pickleAutoRouteModelPattern = pickleAutoRouteModelPattern
        self.virtualMeetingModelPattern = virtualMeetingModelPattern
        self.screenContextScope = screenContextScope
        self.armedPickleDispatchMode = armedPickleDispatchMode
        self.screenshotQuality = screenshotQuality
        self.attachScreenshotsOnlyWhenInked = attachScreenshotsOnlyWhenInked
        self.useConversationCard = useConversationCard
        self.pushToTalkShortcut = pushToTalkShortcut
        self.quickInputShortcut = quickInputShortcut
        self.focusPickleShortcut = focusPickleShortcut
        self.hudDockPositions = hudDockPositions
        self.hudDockGroupsExpandedForListDock = hudDockGroupsExpandedForListDock
        self.hudDockVisible = hudDockVisible
        self.hudDockVisibilityByDisplayID = hudDockVisibilityByDisplayID
        self.hudDockSizePreset = hudDockSizePreset
        self.hudDockSizePresetsByDisplayID = hudDockSizePresetsByDisplayID
        self.hudDockGroupCollapseByDisplayID = hudDockGroupCollapseByDisplayID
        self.hudDockExpansionPinnedByDisplayID = hudDockExpansionPinnedByDisplayID
        self.hudCardSizes = hudCardSizes
        self.updateChannel = updateChannel
        self.updatesAutomaticChecksEnabled = updatesAutomaticChecksEnabled
        self.shellCommandAutoInstallOptedOut = shellCommandAutoInstallOptedOut
        self.mainThreadWatchdogEnabled = mainThreadWatchdogEnabled
        self.archivedPickleAutoDeleteEnabled = archivedPickleAutoDeleteEnabled
        self.loginItemChoiceRecorded = loginItemChoiceRecorded
        self.loginItemFirstRunReviewPending = loginItemFirstRunReviewPending
        self.loginItemDefaultRegistrationPending = loginItemDefaultRegistrationPending
        self.appLanguage = appLanguage
        let normalizedPinnedPickleCwds = PickySettings.normalizedPinnedPickleCwds(pinnedPickleCwds)
        self.pinnedPickleCwds = normalizedPinnedPickleCwds
        self.recentPickleCwds = PickySettings.normalizedRecentPickleCwds(recentPickleCwds, excluding: normalizedPinnedPickleCwds)
        self.detachedPanelFrames = detachedPanelFrames
        self.reportViewerOutlinePresented = reportViewerOutlinePresented
        self.reviewDiffLayout = reviewDiffLayout
        self.reviewSidebarWidth = reviewSidebarWidth
        self.reviewTimelineHeight = reviewTimelineHeight
        self.reviewWrapsLines = reviewWrapsLines
        self.dockLayout = dockLayout
        self.remoteAccess = remoteAccess
        self.inbox = inbox
        self.mainAgentDisplayName = mainAgentDisplayName
        self.mainAgentNameSetupCompleted = mainAgentNameSetupCompleted
        self.onboardingProgress = onboardingProgress
    }

    static func defaultUpdateChannel(forReleaseChannel releaseChannel: String) -> PickyUpdateChannel {
        releaseChannel.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "beta" ? .beta : .stable
    }

    static func defaults(
        appSupportRoot: URL = PickyAppSupport.defaultRoot(),
        seedDefaultWorkspace: Bool = true
    ) -> PickySettings {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        // The Picky workspace seeded under appSupportRoot is the default cwd
        // for both ad-hoc tasks and the always-on Picky main agent so Pi
        // auto-loads its `AGENTS.md` (persona + Pickle routing rules) without
        // any extra wiring. Decode fallback construction opts out because
        // Codable decoding must not create Pi-only workspace files as a side
        // effect.
        let workspace = seedDefaultWorkspace
            ? PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: appSupportRoot)
            : PickyWorkspaceSeeder.defaultWorkspacePath(appSupportRoot: appSupportRoot)
        return PickySettings(
            defaultCwd: workspace,
            mainAgentCwd: workspace,
            worktreeParent: home,
            preferredToolVisibility: "visible in context only",
            readOnlyInvestigationPreference: true,
            daemonPath: "bundled picky-agentd or local development agentd",
            logPath: appSupportRoot.appendingPathComponent("Logs", isDirectory: true).path,
            piBinaryPath: "",
            piCodingAgentDir: "",
            // Fresh installs default to Apple Speech so push-to-talk works
            // without requiring Codex/ChatGPT OAuth, OpenAI API keys, or Azure
            // credentials. Existing users keep whatever they previously chose
            // because settings.json is restored from disk and only overrides
            // explicit keys, not these defaults.
            sttProvider: .local,
            ttsProvider: .local,
            ttsEnabled: true,
            ttsSkipWhileMuted: false,
            edgeTTSVoice: "ko-KR-SunHiNeural",
            disabledBuiltinTools: [],
            azureOpenAIEndpoint: "",
            azureOpenAITTSEndpoint: "",
            azureOpenAITTSVoice: "",
            azureSTTPreferredLanguage: "",
            openAITTSVoice: "",
            openAITTSModel: "",
            openAISTTModel: "",
            openAISTTPreferredLanguage: "",
            openAITTSBaseURL: "",
            openAISTTBaseURL: "",
            elevenLabsTTSVoiceID: "",
            elevenLabsTTSModel: "",
            elevenLabsTTSOutputFormat: "",
            elevenLabsTTSBaseURL: "",
            elevenLabsSTTModel: "",
            elevenLabsSTTLanguage: "",
            appearance: .dark,
            notifications: .defaults,
            cursor: .defaults,
            overlayBubbles: .defaults,
            fontScales: .defaults,
            mainAgentModelPattern: "",
            mainAgentThinkingLevel: .off,
            mainAgentFastMode: false,
            pickleAgentModelPattern: "",
            pickleAgentThinkingLevel: .automatic,
            screenContextScope: .focusedScreen,
            armedPickleDispatchMode: .followUp,
            screenshotQuality: .onePointFive,
            attachScreenshotsOnlyWhenInked: false,
            useConversationCard: true,
            pushToTalkShortcut: .defaultPushToTalk,
            quickInputShortcut: .defaultQuickInput,
            focusPickleShortcut: .defaultFocusPickle,
            hudDockPositions: [:],
            hudDockGroupsExpandedForListDock: false,
            hudDockVisible: true,
            hudDockVisibilityByDisplayID: [:],
            hudDockSizePreset: .medium,
            hudCardSizes: [:],
            updateChannel: defaultUpdateChannel(forReleaseChannel: AppBundleConfiguration.releaseChannel),
            updatesAutomaticChecksEnabled: true,
            shellCommandAutoInstallOptedOut: false,
            mainThreadWatchdogEnabled: true,
            archivedPickleAutoDeleteEnabled: true,
            loginItemChoiceRecorded: false,
            loginItemFirstRunReviewPending: false,
            loginItemDefaultRegistrationPending: false,
            appLanguage: .system,
            recentPickleCwds: [],
            pinnedPickleCwds: [],
            detachedPanelFrames: [:],
            reportViewerOutlinePresented: false,
            reviewDiffLayout: .unified,
            reviewSidebarWidth: nil,
            reviewTimelineHeight: nil,
            reviewWrapsLines: false,
            dockLayout: .empty,
            remoteAccess: .defaults,
            inbox: .defaults,
            // A fresh install has not named its agent yet. Only a missing
            // settings file reaches this value; the decoder below treats a
            // missing field in an existing file as already completed.
            mainAgentDisplayName: PickyMainAgentNamePolicy.defaultName,
            mainAgentNameSetupCompleted: false,
            // Same rule as the name: only a missing settings file starts setup.
            onboardingProgress: .fresh
        )
    }

    func normalizedPaths() -> PickySettings {
        var copy = self
        copy.defaultCwd = NSString(string: defaultCwd).expandingTildeInPath
        copy.mainAgentCwd = NSString(string: mainAgentCwd).expandingTildeInPath
        if !worktreeParent.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            copy.worktreeParent = NSString(string: worktreeParent).expandingTildeInPath
        }
        if let normalizedPiBinaryPath = PickyPiInstallation.normalizedPath(piBinaryPath) {
            copy.piBinaryPath = normalizedPiBinaryPath
        } else {
            copy.piBinaryPath = ""
        }
        if let normalizedPiCodingAgentDir = PickyPiInstallation.normalizedPath(piCodingAgentDir) {
            copy.piCodingAgentDir = normalizedPiCodingAgentDir
        } else {
            copy.piCodingAgentDir = ""
        }
        copy.azureOpenAIEndpoint = azureOpenAIEndpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.azureOpenAITTSEndpoint = azureOpenAITTSEndpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.azureOpenAITTSVoice = azureOpenAITTSVoice.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.azureSTTPreferredLanguage = azureSTTPreferredLanguage.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.openAITTSVoice = openAITTSVoice.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.openAITTSModel = openAITTSModel.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.openAISTTModel = openAISTTModel.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.openAISTTPreferredLanguage = openAISTTPreferredLanguage.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.openAITTSBaseURL = openAITTSBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.openAISTTBaseURL = openAISTTBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.elevenLabsTTSVoiceID = elevenLabsTTSVoiceID.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.elevenLabsTTSModel = elevenLabsTTSModel.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.elevenLabsTTSOutputFormat = elevenLabsTTSOutputFormat.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.elevenLabsTTSBaseURL = elevenLabsTTSBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.elevenLabsSTTModel = elevenLabsSTTModel.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.elevenLabsSTTLanguage = elevenLabsSTTLanguage.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.groqSTTModel = groqSTTModel.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.groqSTTLanguage = groqSTTLanguage.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.sttVocabulary = sttVocabulary.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.edgeTTSVoice = edgeTTSVoice.trimmingCharacters(in: .whitespacesAndNewlines)
        if copy.edgeTTSVoice.isEmpty { copy.edgeTTSVoice = "ko-KR-SunHiNeural" }
        copy.mainAgentModelPattern = mainAgentModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.pickleAgentModelPattern = pickleAgentModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.taskModelPresets = taskModelPresets.normalized
        copy.memoryCleanupModelPattern = memoryCleanupModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.meetingNotesModelPattern = meetingNotesModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.pickleAutoNameModelPattern = pickleAutoNameModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.pickleAutoRouteModelPattern = pickleAutoRouteModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.virtualMeetingModelPattern = virtualMeetingModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.hudCardSizes = hudCardSizes.mapValues { $0.clamped() }
        copy.pinnedPickleCwds = Self.normalizedPinnedPickleCwds(pinnedPickleCwds)
        copy.recentPickleCwds = Self.normalizedRecentPickleCwds(recentPickleCwds, excluding: copy.pinnedPickleCwds)
        // Invalid names from explicit mutations stay invalid so validation rejects the save.
        if let normalizedName = try? PickyMainAgentNamePolicy.normalize(mainAgentDisplayName) {
            copy.mainAgentDisplayName = normalizedName
        }
        return copy
    }

    enum CodingKeys: String, CodingKey {
        case defaultCwd
        case mainAgentCwd
        case worktreeParent
        case preferredToolVisibility
        case readOnlyInvestigationPreference
        case daemonPath
        case logPath
        case piBinaryPath
        case piCodingAgentDir
        case sttProvider
        case ttsProvider
        case ttsEnabled
        case ttsSkipWhileMuted
        case edgeTTSVoice
        case disabledBuiltinTools
        case deviceControlBlockedBundleIDs
        case chromeAutoAllow
        case deviceControlActionSpeed
        case deviceControlAwayDelay
        case deviceControlIgnoresKeepAwakeTools
        case azureOpenAIEndpoint
        case azureOpenAITTSEndpoint
        case azureOpenAITTSVoice
        case azureSTTPreferredLanguage
        case openAITTSVoice
        case openAITTSModel
        case openAISTTModel
        case openAISTTPreferredLanguage
        case openAITTSBaseURL
        case openAISTTBaseURL
        case elevenLabsTTSVoiceID
        case elevenLabsTTSModel
        case elevenLabsTTSOutputFormat
        case elevenLabsTTSBaseURL
        case elevenLabsSTTModel
        case elevenLabsSTTLanguage
        case groqSTTModel
        case groqSTTLanguage
        case sttVocabulary
        case sttIncludesContextTerms
        case appearance
        case notifications
        case cursor
        case overlayBubbles
        case showOverlayInScreenRecordings
        case fontScales
        case uiTheme
        case mainAgentModelPattern
        case mainAgentThinkingLevel
        case mainAgentFastMode
        case pickleAgentModelPattern
        case pickleAgentThinkingLevel
        case taskModelPresets
        case memoryCleanupModelPattern
        case meetingNotesModelPattern
        case pickleAutoNameEnabled
        case pickleAutoNameModelPattern
        case pickleAutoRouteEnabled
        case pickleAutoRouteModelPattern
        case virtualMeetingModelPattern
        case screenContextScope
        case armedPickleDispatchMode
        case screenshotQuality
        case attachScreenshotsOnlyWhenInked
        case useConversationCard
        case pushToTalkShortcut
        case quickInputShortcut
        case focusPickleShortcut
        case hudDockPositions
        case hudDockGroupsExpandedForListDock
        case hudDockVisible
        case hudDockVisibilityByDisplayID
        case hudDockSizePreset
        case hudDockSizePresetsByDisplayID
        case hudDockGroupCollapseByDisplayID
        case hudDockExpansionPinnedByDisplayID
        case hudCardSizes
        case updateChannel
        case updatesAutomaticChecksEnabled
        case shellCommandAutoInstallOptedOut
        case mainThreadWatchdogEnabled
        case archivedPickleAutoDeleteEnabled
        case loginItemChoiceRecorded
        case loginItemFirstRunReviewPending
        case loginItemDefaultRegistrationPending
        case appLanguage
        case recentPickleCwds
        case pinnedPickleCwds
        case detachedPanelFrames
        case reportViewerOutlinePresented
        case reviewDiffLayout
        case reviewSidebarWidth
        case reviewTimelineHeight
        case reviewWrapsLines
        case dockLayout
        case remoteAccess
        case inbox
        case virtualMeeting
        case backgroundHost
        case mainAgentDisplayName
        case mainAgentNameSetupCompleted
        case onboardingProgress
    }

    /// Keys older settings files used. Only decoding reads them; the next save writes the current key.
    private enum LegacyCodingKeys: String, CodingKey {
        /// The inbox's choices, written as `reminders` while the inbox was called reminders (0.20.7, 0.20.8-beta.1).
        case reminders
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = PickySettings.defaults(seedDefaultWorkspace: false)

        defaultCwd = try container.decodeIfPresent(String.self, forKey: .defaultCwd) ?? defaults.defaultCwd
        mainAgentCwd = try container.decodeIfPresent(String.self, forKey: .mainAgentCwd) ?? defaultCwd
        worktreeParent = try container.decodeIfPresent(String.self, forKey: .worktreeParent) ?? defaults.worktreeParent
        preferredToolVisibility = try container.decodeIfPresent(String.self, forKey: .preferredToolVisibility) ?? defaults.preferredToolVisibility
        readOnlyInvestigationPreference = try container.decodeIfPresent(Bool.self, forKey: .readOnlyInvestigationPreference) ?? defaults.readOnlyInvestigationPreference
        daemonPath = try container.decodeIfPresent(String.self, forKey: .daemonPath) ?? defaults.daemonPath
        logPath = try container.decodeIfPresent(String.self, forKey: .logPath) ?? defaults.logPath
        piBinaryPath = try container.decodeIfPresent(String.self, forKey: .piBinaryPath) ?? defaults.piBinaryPath
        piCodingAgentDir = try container.decodeIfPresent(String.self, forKey: .piCodingAgentDir) ?? defaults.piCodingAgentDir
        sttProvider = try container.decodeIfPresent(PickyVoiceProviderSelection.self, forKey: .sttProvider) ?? defaults.sttProvider
        ttsProvider = try container.decodeIfPresent(PickyVoiceProviderSelection.self, forKey: .ttsProvider) ?? defaults.ttsProvider
        ttsEnabled = try container.decodeIfPresent(Bool.self, forKey: .ttsEnabled) ?? defaults.ttsEnabled
        ttsSkipWhileMuted = try container.decodeIfPresent(Bool.self, forKey: .ttsSkipWhileMuted) ?? defaults.ttsSkipWhileMuted
        edgeTTSVoice = try container.decodeIfPresent(String.self, forKey: .edgeTTSVoice) ?? defaults.edgeTTSVoice
        let rawDisabled = try container.decodeIfPresent([String].self, forKey: .disabledBuiltinTools) ?? []
        disabledBuiltinTools = Set(rawDisabled.compactMap(PickyBuiltinTool.init(rawValue:)))
        deviceControlBlockedBundleIDs = try container.decodeIfPresent([String].self, forKey: .deviceControlBlockedBundleIDs) ?? []
        // An unknown value from a newer build falls back to the default instead of failing the whole file.
        chromeAutoAllow = (try? container.decodeIfPresent(String.self, forKey: .chromeAutoAllow))
            .flatMap { $0.flatMap(PickyChromeAutoAllowMode.init(rawValue:)) } ?? defaults.chromeAutoAllow
        deviceControlActionSpeed = (try? container.decodeIfPresent(String.self, forKey: .deviceControlActionSpeed))
            .flatMap { $0.flatMap(PickyDeviceControlActionSpeed.init(rawValue:)) } ?? defaults.deviceControlActionSpeed
        deviceControlAwayDelay = PickyDeviceControlAwayDelay(storedMinutes: (try? container.decodeIfPresent(Int.self, forKey: .deviceControlAwayDelay)) ?? nil)
        deviceControlIgnoresKeepAwakeTools = ((try? container.decodeIfPresent(Bool.self, forKey: .deviceControlIgnoresKeepAwakeTools)) ?? nil) ?? false
        azureOpenAIEndpoint = try container.decodeIfPresent(String.self, forKey: .azureOpenAIEndpoint) ?? defaults.azureOpenAIEndpoint
        azureOpenAITTSEndpoint = try container.decodeIfPresent(String.self, forKey: .azureOpenAITTSEndpoint) ?? defaults.azureOpenAITTSEndpoint
        azureOpenAITTSVoice = try container.decodeIfPresent(String.self, forKey: .azureOpenAITTSVoice) ?? defaults.azureOpenAITTSVoice
        azureSTTPreferredLanguage = try container.decodeIfPresent(String.self, forKey: .azureSTTPreferredLanguage) ?? defaults.azureSTTPreferredLanguage
        openAITTSVoice = try container.decodeIfPresent(String.self, forKey: .openAITTSVoice) ?? defaults.openAITTSVoice
        openAITTSModel = try container.decodeIfPresent(String.self, forKey: .openAITTSModel) ?? defaults.openAITTSModel
        openAISTTModel = try container.decodeIfPresent(String.self, forKey: .openAISTTModel) ?? defaults.openAISTTModel
        openAISTTPreferredLanguage = try container.decodeIfPresent(String.self, forKey: .openAISTTPreferredLanguage) ?? defaults.openAISTTPreferredLanguage
        openAITTSBaseURL = try container.decodeIfPresent(String.self, forKey: .openAITTSBaseURL) ?? defaults.openAITTSBaseURL
        openAISTTBaseURL = try container.decodeIfPresent(String.self, forKey: .openAISTTBaseURL) ?? defaults.openAISTTBaseURL
        elevenLabsTTSVoiceID = try container.decodeIfPresent(String.self, forKey: .elevenLabsTTSVoiceID) ?? defaults.elevenLabsTTSVoiceID
        elevenLabsTTSModel = try container.decodeIfPresent(String.self, forKey: .elevenLabsTTSModel) ?? defaults.elevenLabsTTSModel
        elevenLabsTTSOutputFormat = try container.decodeIfPresent(String.self, forKey: .elevenLabsTTSOutputFormat) ?? defaults.elevenLabsTTSOutputFormat
        elevenLabsTTSBaseURL = try container.decodeIfPresent(String.self, forKey: .elevenLabsTTSBaseURL) ?? defaults.elevenLabsTTSBaseURL
        elevenLabsSTTModel = try container.decodeIfPresent(String.self, forKey: .elevenLabsSTTModel) ?? defaults.elevenLabsSTTModel
        elevenLabsSTTLanguage = try container.decodeIfPresent(String.self, forKey: .elevenLabsSTTLanguage) ?? defaults.elevenLabsSTTLanguage
        groqSTTModel = try container.decodeIfPresent(String.self, forKey: .groqSTTModel) ?? defaults.groqSTTModel
        groqSTTLanguage = try container.decodeIfPresent(String.self, forKey: .groqSTTLanguage) ?? defaults.groqSTTLanguage
        // A file that still holds the old untouched default ("Picky, Pickle") follows the current default,
        // so a Korean interface picks up 피키 and 피클 without the user editing the field.
        let storedVocabulary = try container.decodeIfPresent(String.self, forKey: .sttVocabulary)
        sttVocabulary = storedVocabulary == PickyTranscriptionVocabulary.legacyDefaultTermsText
            ? defaults.sttVocabulary
            : storedVocabulary ?? defaults.sttVocabulary
        sttIncludesContextTerms = try container.decodeIfPresent(Bool.self, forKey: .sttIncludesContextTerms) ?? defaults.sttIncludesContextTerms
        appearance = try container.decodeIfPresent(PickyAppearanceMode.self, forKey: .appearance) ?? defaults.appearance
        notifications = try container.decodeIfPresent(PickyNotificationPreferences.self, forKey: .notifications) ?? defaults.notifications
        cursor = try container.decodeIfPresent(PickyCursorPreferences.self, forKey: .cursor) ?? defaults.cursor
        overlayBubbles = try container.decodeIfPresent(PickyOverlayBubblePreferences.self, forKey: .overlayBubbles) ?? defaults.overlayBubbles
        showOverlayInScreenRecordings = try container.decodeIfPresent(Bool.self, forKey: .showOverlayInScreenRecordings) ?? false
        mainAgentModelPattern = try container.decodeIfPresent(String.self, forKey: .mainAgentModelPattern) ?? defaults.mainAgentModelPattern
        mainAgentThinkingLevel = try container.decodeIfPresent(PickyMainAgentThinkingLevel.self, forKey: .mainAgentThinkingLevel) ?? defaults.mainAgentThinkingLevel
        mainAgentFastMode = try container.decodeIfPresent(Bool.self, forKey: .mainAgentFastMode) ?? defaults.mainAgentFastMode
        pickleAgentModelPattern = try container.decodeIfPresent(String.self, forKey: .pickleAgentModelPattern) ?? defaults.pickleAgentModelPattern
        pickleAgentThinkingLevel = try container.decodeIfPresent(PickyPickleAgentThinkingLevel.self, forKey: .pickleAgentThinkingLevel) ?? defaults.pickleAgentThinkingLevel
        taskModelPresets = try container.decodeIfPresent(PickyTaskModelPresetSettings.self, forKey: .taskModelPresets) ?? defaults.taskModelPresets
        memoryCleanupModelPattern = try container.decodeIfPresent(String.self, forKey: .memoryCleanupModelPattern) ?? defaults.memoryCleanupModelPattern
        meetingNotesModelPattern = try container.decodeIfPresent(String.self, forKey: .meetingNotesModelPattern) ?? defaults.meetingNotesModelPattern
        pickleAutoNameEnabled = try container.decodeIfPresent(Bool.self, forKey: .pickleAutoNameEnabled) ?? defaults.pickleAutoNameEnabled
        pickleAutoNameModelPattern = try container.decodeIfPresent(String.self, forKey: .pickleAutoNameModelPattern) ?? defaults.pickleAutoNameModelPattern
        pickleAutoRouteEnabled = try container.decodeIfPresent(Bool.self, forKey: .pickleAutoRouteEnabled) ?? defaults.pickleAutoRouteEnabled
        pickleAutoRouteModelPattern = try container.decodeIfPresent(String.self, forKey: .pickleAutoRouteModelPattern) ?? defaults.pickleAutoRouteModelPattern
        virtualMeetingModelPattern = try container.decodeIfPresent(String.self, forKey: .virtualMeetingModelPattern) ?? defaults.virtualMeetingModelPattern
        screenContextScope = try container.decodeIfPresent(PickyScreenContextScope.self, forKey: .screenContextScope) ?? defaults.screenContextScope
        armedPickleDispatchMode = try container.decodeIfPresent(PickyArmedPickleDispatchMode.self, forKey: .armedPickleDispatchMode) ?? defaults.armedPickleDispatchMode
        screenshotQuality = try container.decodeIfPresent(PickyScreenshotQuality.self, forKey: .screenshotQuality) ?? defaults.screenshotQuality
        // Missing key on an existing settings file means the user updated in
        // place from a build that predates this toggle — preserve always-attach
        // behavior so screenshots do not silently disappear after the update.
        attachScreenshotsOnlyWhenInked = try container.decodeIfPresent(Bool.self, forKey: .attachScreenshotsOnlyWhenInked) ?? defaults.attachScreenshotsOnlyWhenInked
        useConversationCard = try container.decodeIfPresent(Bool.self, forKey: .useConversationCard) ?? defaults.useConversationCard
        hudDockGroupsExpandedForListDock = try container.decodeIfPresent(Bool.self, forKey: .hudDockGroupsExpandedForListDock) ?? false
        hudDockVisible = try container.decodeIfPresent(Bool.self, forKey: .hudDockVisible) ?? defaults.hudDockVisible
        hudDockVisibilityByDisplayID = try container.decodeIfPresent([String: Bool].self, forKey: .hudDockVisibilityByDisplayID) ?? [:]
        hudDockSizePreset = try container.decodeIfPresent(PickyHUDDockSizePreset.self, forKey: .hudDockSizePreset) ?? defaults.hudDockSizePreset
        hudDockSizePresetsByDisplayID = try container.decodeIfPresent([String: PickyHUDDockSizePreset].self, forKey: .hudDockSizePresetsByDisplayID) ?? [:]
        hudDockGroupCollapseByDisplayID = try container.decodeIfPresent([String: [String: Bool]].self, forKey: .hudDockGroupCollapseByDisplayID) ?? [:]
        hudDockExpansionPinnedByDisplayID = try container.decodeIfPresent([String: Bool].self, forKey: .hudDockExpansionPinnedByDisplayID) ?? [:]
        hudCardSizes = (try container.decodeIfPresent([String: PickyHUDCardSize].self, forKey: .hudCardSizes) ?? defaults.hudCardSizes)
            .mapValues { $0.clamped() }
        updateChannel = try container.decodeIfPresent(PickyUpdateChannel.self, forKey: .updateChannel) ?? defaults.updateChannel
        updatesAutomaticChecksEnabled = try container.decodeIfPresent(Bool.self, forKey: .updatesAutomaticChecksEnabled) ?? defaults.updatesAutomaticChecksEnabled
        // Missing field on existing settings files (including users who
        // updated in place from a build before auto-install existed) decodes
        // to `false` so the launch trigger gets one chance to silently add the
        // command. Anyone who hates the auto-install can Uninstall once from
        // Settings to flip this to true.
        shellCommandAutoInstallOptedOut = try container.decodeIfPresent(Bool.self, forKey: .shellCommandAutoInstallOptedOut) ?? defaults.shellCommandAutoInstallOptedOut
        mainThreadWatchdogEnabled = try container.decodeIfPresent(Bool.self, forKey: .mainThreadWatchdogEnabled) ?? defaults.mainThreadWatchdogEnabled
        archivedPickleAutoDeleteEnabled = try container.decodeIfPresent(Bool.self, forKey: .archivedPickleAutoDeleteEnabled) ?? defaults.archivedPickleAutoDeleteEnabled
        loginItemChoiceRecorded = try container.decodeIfPresent(Bool.self, forKey: .loginItemChoiceRecorded) ?? defaults.loginItemChoiceRecorded
        loginItemFirstRunReviewPending = try container.decodeIfPresent(Bool.self, forKey: .loginItemFirstRunReviewPending) ?? defaults.loginItemFirstRunReviewPending
        loginItemDefaultRegistrationPending = try container.decodeIfPresent(Bool.self, forKey: .loginItemDefaultRegistrationPending) ?? defaults.loginItemDefaultRegistrationPending
        // Existing installs that predate localization decode as `.system` —
        // they'll follow whatever language they were already comfortable with
        // (the OS preference) without any visible change.
        appLanguage = try container.decodeIfPresent(PickyLanguage.self, forKey: .appLanguage) ?? defaults.appLanguage
        pinnedPickleCwds = Self.normalizedPinnedPickleCwds(try container.decodeIfPresent([String].self, forKey: .pinnedPickleCwds) ?? defaults.pinnedPickleCwds)
        recentPickleCwds = Self.normalizedRecentPickleCwds(
            try container.decodeIfPresent([String].self, forKey: .recentPickleCwds) ?? defaults.recentPickleCwds,
            excluding: pinnedPickleCwds
        )
        detachedPanelFrames = try container.decodeIfPresent([String: PickyDetachedPanelFrame].self, forKey: .detachedPanelFrames) ?? defaults.detachedPanelFrames
        reportViewerOutlinePresented = try container.decodeIfPresent(Bool.self, forKey: .reportViewerOutlinePresented) ?? defaults.reportViewerOutlinePresented
        // An unknown value (written by a newer build) falls back instead of failing the whole file.
        reviewDiffLayout = (try? container.decodeIfPresent(PickyReviewDiffLayout.self, forKey: .reviewDiffLayout)) ?? defaults.reviewDiffLayout
        reviewSidebarWidth = (try? container.decodeIfPresent(Double.self, forKey: .reviewSidebarWidth)) ?? defaults.reviewSidebarWidth
        reviewTimelineHeight = (try? container.decodeIfPresent(Double.self, forKey: .reviewTimelineHeight)) ?? defaults.reviewTimelineHeight
        reviewWrapsLines = (try? container.decodeIfPresent(Bool.self, forKey: .reviewWrapsLines)) ?? defaults.reviewWrapsLines
        // Missing dockLayout means the user is on a pre-grouping build. Decode
        // as empty and let `PickySessionListViewModel` rehydrate from the
        // legacy manualOrder UserDefaults so existing reorders survive the
        // upgrade.
        dockLayout = try container.decodeIfPresent(PickyDockLayout.self, forKey: .dockLayout) ?? defaults.dockLayout
        // Missing on every settings file written before remote access shipped.
        // Decoding to the defaults keeps remote access off after an update.
        remoteAccess = try container.decodeIfPresent(PickyRemoteAccessSettings.self, forKey: .remoteAccess) ?? defaults.remoteAccess
        inbox = (try? container.decodeIfPresent(PickyInboxSettings.self, forKey: .inbox))
            ?? (try? decoder.container(keyedBy: LegacyCodingKeys.self).decodeIfPresent(PickyInboxSettings.self, forKey: .reminders))
            ?? defaults.inbox
        virtualMeeting = (try? container.decodeIfPresent(PickyVirtualMeetingSettings.self, forKey: .virtualMeeting)) ?? defaults.virtualMeeting
        backgroundHost = (try? container.decodeIfPresent(PickyBackgroundHostSettings.self, forKey: .backgroundHost)) ?? defaults.backgroundHost
        // Only the name may be malformed without losing the rest of the file:
        // a missing, wrong-typed, or policy-violating value displays as `Picky`
        // and is never rewritten until the user saves a name.
        let storedMainAgentName = try? container.decodeIfPresent(String.self, forKey: .mainAgentDisplayName)
        mainAgentDisplayName = PickyMainAgentNamePolicy.displayName(storedMainAgentName)
        // Deliberately `true`, not `defaults.mainAgentNameSetupCompleted`: the
        // field is absent from every file written before naming existed, and
        // those users must not be forced through onboarding. A missing file
        // never reaches this decoder; `.defaults()` supplies `false` there.
        mainAgentNameSetupCompleted = try container.decodeIfPresent(Bool.self, forKey: .mainAgentNameSetupCompleted) ?? true
        // Deliberately completed when absent, for the same reason: only a missing
        // file reaches `.defaults()`, which supplies the fresh state. A malformed
        // value also reads as completed instead of failing the whole file.
        onboardingProgress = (try? container.decodeIfPresent(PickyOnboardingProgress.self, forKey: .onboardingProgress))
            ?? .legacyCompleted
        if let storedScales = try container.decodeIfPresent(PickyFontScales.self, forKey: .fontScales) {
            fontScales = PickyFontScales(
                markdownReport: PickyFontScales.clamped(storedScales.markdownReport),
                terminal: PickyFontScales.clamped(storedScales.terminal),
                app: PickyFontScales.clampedApp(storedScales.app)
            )
        } else {
            fontScales = defaults.fontScales
        }
        // A theme that cannot be read at all is dropped; the rest of the settings still load.
        uiTheme = (try? container.decodeIfPresent(PickyThemeDocument.self, forKey: .uiTheme)) ?? nil
        let storedPTT = try? container.decode(PickyShortcutSpec.self, forKey: .pushToTalkShortcut)
        pushToTalkShortcut = (storedPTT?.isValid == true) ? storedPTT! : defaults.pushToTalkShortcut
        let storedQuickInput = try? container.decode(PickyShortcutSpec.self, forKey: .quickInputShortcut)
        quickInputShortcut = (storedQuickInput?.isValid == true) ? storedQuickInput! : defaults.quickInputShortcut
        let storedFocusPickle = try? container.decode(PickyShortcutSpec.self, forKey: .focusPickleShortcut)
        focusPickleShortcut = (storedFocusPickle?.isValid == true) ? storedFocusPickle! : defaults.focusPickleShortcut

        // Migrate from legacy flat fields (single global position) to the per-display
        // dictionary on first read. Old settings used hudDockTopAnchorPercent, hudDockSide,
        // and hudDockXOffset; we fold those into a single "default" entry so the dock
        // doesn't reset for users updating in place.
        if let storedPositions = try container.decodeIfPresent([String: PickyHUDDockPosition].self, forKey: .hudDockPositions) {
            hudDockPositions = storedPositions
        } else {
            let legacyContainer = try decoder.container(keyedBy: LegacyHUDDockKeys.self)
            let storedAnchor = try legacyContainer.decodeIfPresent(Double.self, forKey: .hudDockTopAnchorPercent)
                ?? PickySettings.defaultDockTopAnchorPercent
            let storedSide = try legacyContainer.decodeIfPresent(PickyHUDDockSide.self, forKey: .hudDockSide) ?? .right
            let storedXOffset = try legacyContainer.decodeIfPresent(CGFloat.self, forKey: .hudDockXOffset) ?? 0
            hudDockPositions = [
                PickyHUDDockPosition.defaultKey: PickyHUDDockPosition(
                    side: storedSide,
                    anchorPercent: PickySettings.clampedDockTopAnchorPercent(storedAnchor),
                    xOffset: storedXOffset
                )
            ]
        }
    }

    private enum LegacyHUDDockKeys: String, CodingKey {
        case hudDockTopAnchorPercent
        case hudDockSide
        case hudDockXOffset
    }
}

enum PickySettingsValidationError: LocalizedError, Equatable {
    case invalidDefaultCwd(String)
    case invalidMainAgentCwd(String)
    case invalidWorktreeParent(String)
    case invalidPiCodingAgentDir(String)
    case invalidPiBinaryPath(String)
    case invalidMainAgentDisplayName(PickyMainAgentNamePolicy.ValidationError)

    var errorDescription: String? {
        switch self {
        case .invalidDefaultCwd(let path): L10n.t("settings.validation.pickleFolder", path)
        case .invalidMainAgentCwd(let path): L10n.t("settings.validation.mainFolder", path)
        case .invalidWorktreeParent(let path): L10n.t("settings.validation.worktreeFolder", path)
        case .invalidPiCodingAgentDir(let path): L10n.t("settings.validation.piFolder", path)
        case .invalidPiBinaryPath(let path): L10n.t("settings.validation.piExecutable", path)
        case .invalidMainAgentDisplayName(let reason): reason.errorDescription
        }
    }
}
