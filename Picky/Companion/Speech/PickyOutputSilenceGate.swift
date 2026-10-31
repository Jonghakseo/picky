//
//  PickyOutputSilenceGate.swift
//  Picky
//
//  Skips paid speech synthesis while the Mac's output is muted or at zero
//  volume. Nobody can hear the reply, so the ElevenLabs, OpenAI, or Azure
//  request would only cost money. Narration still advances sentence by
//  sentence on silent timing, so cursor bubbles and annotations behave as
//  they do with spoken replies turned off.
//

import AudioToolbox
import CoreAudio
import Foundation

@MainActor
protocol PickyAudioOutputSilenceDetecting {
    /// True only when the default output device reports mute or zero volume.
    /// A device that reports neither (many Bluetooth, USB, and HDMI outputs)
    /// counts as audible, so a wrong guess never silences a reply.
    func isOutputSilenced() -> Bool
}

/// Reads the default output device's mute flag and main volume through
/// CoreAudio. Each check is a few property reads, cheap enough per sentence.
struct PickyCoreAudioOutputSilenceDetector: PickyAudioOutputSilenceDetecting {
    func isOutputSilenced() -> Bool {
        guard let device = Self.defaultOutputDevice() else { return false }
        if let muted = Self.readUInt32(device, selector: kAudioDevicePropertyMute), muted != 0 {
            return true
        }
        if let volume = Self.readFloat32(device, selector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume), volume <= 0 {
            return true
        }
        return false
    }

    private static func defaultOutputDevice() -> AudioObjectID? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var device = AudioObjectID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device)
        guard status == noErr, device != kAudioObjectUnknown else { return nil }
        return device
    }

    private static func outputAddress(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(
            mSelector: selector,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
    }

    private static func readUInt32(_ device: AudioObjectID, selector: AudioObjectPropertySelector) -> UInt32? {
        var address = outputAddress(selector)
        guard AudioObjectHasProperty(device, &address) else { return nil }
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value
    }

    private static func readFloat32(_ device: AudioObjectID, selector: AudioObjectPropertySelector) -> Float32? {
        var address = outputAddress(selector)
        guard AudioObjectHasProperty(device, &address) else { return nil }
        var value: Float32 = 0
        var size = UInt32(MemoryLayout<Float32>.size)
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value
    }
}

/// Wraps a paid provider. Each sentence checks the output when it starts, so
/// raising the volume mid-reply makes the next sentence audible again; a
/// sentence that started silent stays silent.
@MainActor
final class PickyOutputSilenceGatedSpeechPlaybackProvider: PickySpeechPlaybackProvider {
    let paid: any PickySpeechPlaybackProvider
    private let silent: any PickySpeechPlaybackProvider
    private let detector: any PickyAudioOutputSilenceDetecting
    private var lastLoggedSilenced = false

    init(
        paid: any PickySpeechPlaybackProvider,
        silent: (any PickySpeechPlaybackProvider)? = nil,
        detector: (any PickyAudioOutputSilenceDetecting)? = nil
    ) {
        self.paid = paid
        self.silent = silent ?? PickyMutedSpeechPlaybackProvider()
        self.detector = detector ?? PickyCoreAudioOutputSilenceDetector()
    }

    var displayName: String { paid.displayName }
    var isSpeaking: Bool { paid.isSpeaking || silent.isSpeaking }
    var supportsIncrementalPlayback: Bool { paid.supportsIncrementalPlayback }

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        guard isOutputSilenced() else {
            silent.stopSpeaking()
            return paid.speak(utterance, onFinish: onFinish)
        }
        // Also drops the paid provider's prefetched downloads, which were
        // requested while the output was audible and are no longer needed.
        paid.stopSpeaking()
        return silent.speak(utterance, onFinish: onFinish)
    }

    func prefetch(_ utterance: String) {
        guard !isOutputSilenced() else { return }
        paid.prefetch(utterance)
    }

    func stopSpeaking() {
        paid.stopSpeaking()
        silent.stopSpeaking()
    }

    // Not gated: the paid providers keep the protocol's no-op. Gate it here
    // if one of them ever starts doing paid work in this hook.
    func prepareForUpcomingSpeech() {
        paid.prepareForUpcomingSpeech()
    }

    /// Reads the detector and logs only when the state flips, so a long reply
    /// does not log once per sentence.
    private func isOutputSilenced() -> Bool {
        let silenced = detector.isOutputSilenced()
        if silenced != lastLoggedSilenced {
            lastLoggedSilenced = silenced
            PickyLog.notice(
                .speech,
                prefix: "🔇 Picky speech —",
                message: silenced
                    ? "\(paid.displayName) output silenced, skipping paid synthesis"
                    : "\(paid.displayName) output audible again, paid synthesis resumed"
            )
        }
        return silenced
    }
}
