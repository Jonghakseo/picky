// A plain, order-free text of everything a transition holds: the whole state, the projection, the effects with their geometry, and
// the journal. web/client-core/src/interaction/scenario/canonical.ts writes the same text from the TypeScript machines, so equal
// digests mean equal machines. Numbers are whole millionths; map keys and set members are sorted; absent values are left out.
import CryptoKit
import Foundation
@testable import Picky

indirect enum C {
    case text(String), number(Double), flag(Bool), list([C]), object([String: C?])

    var written: String {
        switch self {
        case .text(let value): "\(value.utf16.count):\(value)"
        case .number(let value): "\(Int((value * 1_000_000 + 0.5).rounded(.down)))"
        case .flag(let value): value ? "T" : "F"
        case .list(let items): "[" + items.map(\.written).joined(separator: ",") + "]"
        case .object(let fields):
            "{" + fields.compactMap { key, value in value.map { (key, $0) } }.sorted { Array($0.0.utf16).lexicographicallyPrecedes(Array($1.0.utf16)) }
                .map { "\($0.0)=\($0.1.written)" }.joined(separator: ",") + "}"
        }
    }
    static func set(_ items: some Sequence<String>) -> C { .list(items.sorted { Array($0.utf16).lexicographicallyPrecedes(Array($1.utf16)) }.map(C.text)) }
}

func digest(_ texts: [String]) -> String {
    SHA256.hash(data: Data(texts.joined(separator: "\n").utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
}

/// Turns the random ids of buffered drawings into the names the fixtures use.
final class RevealNames {
    var nameByID: [UUID: String] = [:]
    var idByName: [String: UUID] = [:]
    var made = 0
}

func t(_ value: String) -> C { .text(value) }
@_disfavoredOverload func t(_ value: String?) -> C? { value.map(C.text) }
func n(_ value: Double) -> C { .number(value) }
func n(_ value: Int) -> C { .number(Double(value)) }
func b(_ value: Bool) -> C { .flag(value) }
func d(_ value: Date) -> C { .number(value.timeIntervalSinceReferenceDate) }
@_disfavoredOverload func d(_ value: Date?) -> C? { value.map { d($0) } }

@MainActor struct Canon {
    let names: RevealNames

    func u(_ id: UUID) -> C { .text(names.nameByID[id] ?? id.uuidString.lowercased()) }
    @_disfavoredOverload func u(_ id: UUID?) -> C? { id.map { u($0) } }
    func s(_ id: UUID) -> String { names.nameByID[id] ?? id.uuidString.lowercased() }

    func point(_ p: CGPoint) -> C { .object(["x": n(p.x), "y": n(p.y)]) }
    func rect(_ r: CGRect) -> C { .object(["x": n(r.origin.x), "y": n(r.origin.y), "width": n(r.size.width), "height": n(r.size.height)]) }

    func target(_ x: PickyPointerTarget) -> C {
        .object([
            "id": t(x.id), "source": t(x.source.rawValue), "screenLocation": point(x.screenLocation), "displayFrame": rect(x.displayFrame),
            "bubbleText": t(x.bubbleText), "duration": n(x.duration), "returnsToCursor": b(x.returnsToCursor), "parksAtTarget": b(x.parksAtTarget),
        ])
    }

    func color(_ x: PickyScreenshotSampleColor) -> C { .object(["red": n(x.red), "green": n(x.green), "blue": n(x.blue)]) }

    func appearance(_ x: PickyReplaceTextAppearance) -> C {
        switch x {
        case .pending: .object(["type": t("pending")])
        case .unavailable: .object(["type": t("unavailable")])
        case .sampled(let y): .object(["type": t("sampled"), "style": .object([
            "background": color(y.background), "foreground": color(y.foreground), "fontSize": n(y.fontSize), "isSemibold": b(y.isSemibold),
            "lineCount": n(y.lineCount), "linePitch": y.linePitch.map { n($0) }, "isCentered": b(y.isCentered),
            "leadingRoom": n(y.leadingRoom), "trailingRoom": n(y.trailingRoom),
        ])])
        }
    }

    func command(_ x: PickyAgentAnnotationPathCommand) -> C {
        switch x {
        case .move(let p): .object(["type": t("move"), "to": point(p)])
        case .line(let p): .object(["type": t("line"), "to": point(p)])
        case .cubic(let to, let c1, let c2): .object(["type": t("cubic"), "to": point(to), "control1": point(c1), "control2": point(c2)])
        }
    }

    func annotation(_ x: PickyAgentAnnotation) -> C {
        .object([
            "id": t(x.id), "shape": t(x.shape.rawValue), "displayFrame": rect(x.displayFrame), "point": x.point.map(point), "endPoint": x.endPoint.map(point),
            "rect": x.rect.map(rect), "pathCommands": x.pathCommands.map { .list($0.map(command)) }, "spotlight": b(x.spotlight), "label": t(x.label),
            "step": t(x.step), "text": t(x.text), "replaceText": t(x.replaceText), "replaceAppearance": x.replaceAppearance.map(appearance),
            "visualStyle": .object(["palette": t(x.visualStyle.palette.rawValue), "keyline": t(x.visualStyle.keyline.rawValue)]),
        ])
    }

    func segment(_ x: PickyVisualNarrationSegmentIdentity) -> C {
        .object(["contextId": t(x.contextId), "contextGeneration": n(x.contextGeneration), "turnToken": t(x.turnToken), "segmentId": t(x.segmentId), "ordinal": n(x.ordinal)])
    }
    func turn(_ x: PickyVisualNarrationTurnIdentity) -> C { .object(["contextId": t(x.contextId), "generation": n(x.generation), "turnToken": t(x.turnToken)]) }
    func scene(_ x: PickyAnnotationSceneIdentity) -> C { .object(["contextID": t(x.contextID), "generation": n(x.generation), "token": u(x.token)]) }
    func marker(_ x: PickyVisualNarrationSpeechMarker) -> C { .object(["identity": segment(x.identity), "sentenceIndex": n(x.sentenceIndex)]) }

    func visual(_ x: PickyResolvedVisualNarrationVisual) -> C {
        switch x {
        case .point(let y): .object(["type": t("point"), "target": target(y)])
        case .annotations(let y): .object(["type": t("annotations"), "annotations": .list(y.map(annotation))])
        }
    }

    func input(_ x: PickyInputPhase) -> C {
        switch x {
        case .idle: .object(["type": t("idle")])
        case .voiceListening(let id, let session): .object(["type": t("voiceListening"), "inputID": u(id), "targetSessionID": t(session)])
        case .voiceFinalizing(let id, let session, let preview): .object(["type": t("voiceFinalizing"), "inputID": u(id), "targetSessionID": t(session), "transcriptPreview": t(preview)])
        case .voiceSubmitting(let id, let session, let text): .object(["type": t("voiceSubmitting"), "inputID": u(id), "targetSessionID": t(session), "transcript": t(text)])
        case .textSubmitting(let id, let text): .object(["type": t("textSubmitting"), "inputID": u(id), "text": t(text)])
        }
    }

    func output(_ x: PickyOutputPhase) -> C {
        switch x {
        case .idle: .object(["type": t("idle")])
        case .waitingForAgent(let id, let context, let preview): .object(["type": t("waitingForAgent"), "inputID": u(id), "contextID": t(context), "promptPreview": t(preview)])
        case .showingTextReply(let context, let text, let timer, let until):
            .object(["type": t("showingTextReply"), "contextID": t(context), "text": t(text), "minimumDisplayTimerID": u(timer), "minimumDisplayUntil": d(until)])
        case .speaking(let context, let speech, let text, let timer, let until, let pending):
            .object(["type": t("speaking"), "contextID": t(context), "speechID": u(speech), "text": t(text), "minimumDisplayTimerID": u(timer), "minimumDisplayUntil": d(until), "finishPending": b(pending)])
        case .suppressedReply(let context, let text, let reason, let timer, let until):
            .object(["type": t("suppressedReply"), "contextID": t(context), "text": t(text), "reason": t(reason.rawValue), "minimumDisplayTimerID": u(timer), "minimumDisplayUntil": d(until)])
        }
    }

    func pointer(_ x: PickyPointerPhase) -> C {
        switch x {
        case .idle: .object(["type": t("idle")])
        case .requested(let y): .object(["type": t("requested"), "target": target(y)])
        case .navigating(let y): .object(["type": t("navigating"), "target": target(y)])
        case .pointing(let y): .object(["type": t("pointing"), "target": target(y)])
        case .returning(let y): .object(["type": t("returning"), "target": target(y)])
        }
    }

    func overlay(_ x: PickyOverlayPhase) -> C {
        switch x {
        case .hidden: .object(["type": t("hidden")])
        case .visible(let reasons): .object(["type": t("visible"), "reasons": .set(reasons.map(\.rawValue))])
        case .hiding(let timer, let reason): .object(["type": t("hiding"), "timerID": u(timer), "reason": t(reason.rawValue)])
        }
    }

    func owner(_ x: PickyContextOwner) -> C {
        switch x {
        case .text(let id): .object(["type": t("text"), "inputID": u(id)])
        case .quickInputText(let id): .object(["type": t("quickInputText"), "inputID": u(id)])
        case .voice(let id): .object(["type": t("voice"), "inputID": u(id)])
        case .metadataText: .object(["type": t("metadataText")])
        case .metadataVoice: .object(["type": t("metadataVoice")])
        case .metadataQuickInput: .object(["type": t("metadataQuickInput")])
        case .cli: .object(["type": t("cli")])
        case .remote: .object(["type": t("remote")])
        case .guide: .object(["type": t("guide")])
        case .system: .object(["type": t("system")])
        case .unknown: .object(["type": t("unknown")])
        }
    }

    func queued(_ x: PickyQueuedSpeechReply) -> C {
        .object([
            "contextID": t(x.contextID), "text": t(x.text), "timerID": u(x.timerID), "speechID": u(x.speechID), "inputID": u(x.inputID),
            "displaySource": t(x.displaySource.rawValue), "visualNarrationMarker": x.visualNarrationMarker.map(marker),
            "takeoverText": t(x.takeoverText), "leadingBreak": t(x.leadingBreak.rawValue),
        ])
    }

    func sentences(_ x: PickyVisualNarrationSegmentState) -> C {
        .object([
            "identity": segment(x.identity), "visual": x.visual.map(visual), "committedText": t(x.committedText), "expectedSentenceCount": x.expectedSentenceCount.map { n($0) },
            "sentences": .list(x.sentences.map {
                .object([
                    "index": n($0.index), "text": t($0.text), "precedingNarrationWeight": n($0.precedingNarrationWeight), "playbackMode": t($0.playbackMode.rawValue),
                    "originSource": t($0.originSource?.rawValue), "replyKind": t($0.replyKind?.rawValue), "sessionID": t($0.sessionID),
                ])
            }),
        ])
    }

    func map<Value>(_ values: [UUID: Value], _ write: (Value) -> C) -> C { .object(Dictionary(uniqueKeysWithValues: values.map { (s($0.key), write($0.value)) })) }
    func map<Value>(_ values: [String: Value], _ write: (Value) -> C) -> C { .object(values.mapValues { write($0) }) }

    func state(_ x: PickyInteractionState) -> C {
        var fields: [String: C?] = [
            "input": input(x.input), "output": output(x.output), "pointer": pointer(x.pointer),
            "pendingAnnotationPointerTargets": .list(x.pendingAnnotationPointerTargets.map(target)), "activeAnnotationPointerID": t(x.activeAnnotationPointerID),
            "activeAnnotationPointerReturnsToCursor": b(x.activeAnnotationPointerReturnsToCursor), "annotationPointerTurnActive": b(x.annotationPointerTurnActive),
            "annotationPointerIsParked": b(x.annotationPointerIsParked), "activeAnnotationPointerParksAtTarget": b(x.activeAnnotationPointerParksAtTarget),
        ]
        fields.merge([
            "agentAnnotations": .list(x.agentAnnotations.map(annotation)), "annotationSceneIdentity": x.annotationSceneIdentity.map(scene),
            "annotationScenePhase": t(x.annotationScenePhase.rawValue), "annotationSceneRecoveryAllowed": b(x.annotationSceneRecoveryAllowed),
            "agentAnnotationsDismissible": b(x.agentAnnotationsDismissible), "overlay": overlay(x.overlay),
        ] as [String: C?]) { $1 }
        fields.merge([
            "pendingTextInputs": map(x.pendingTextInputs) { .object(["text": t($0.text), "contextID": t($0.contextID), "source": t($0.source.rawValue)]) },
            "pendingVoiceInputs": map(x.pendingVoiceInputs) { .object(["transcript": t($0.transcript), "targetSessionID": t($0.targetSessionID), "contextID": t($0.contextID)]) },
            "contextOwnership": map(x.contextOwnership, owner), "queuedSpeechReplies": .list(x.queuedSpeechReplies.map(queued)),
        ] as [String: C?]) { $1 }
        fields.merge([
            "streamedResponseContextID": t(x.streamedResponseContextID), "streamedResponseText": t(x.streamedResponseText),
            "finalNarrationSpeechContextIDs": .set(x.finalNarrationSpeechContextIDs), "visualNarrationSegments": map(x.visualNarrationSegments, sentences),
            "visualNarrationOrder": .list(x.visualNarrationOrder.map(C.text)), "activeVisualNarrationTurnIdentity": x.activeVisualNarrationTurnIdentity.map(turn),
            "invalidatedVisualNarrationTurnIdentities": .list(x.invalidatedVisualNarrationTurnIdentities.map(turn)),
            "activeVisualNarrationIdentity": x.activeVisualNarrationIdentity.map(segment), "activeVisualNarrationSentenceCount": n(x.activeVisualNarrationSentenceCount),
        ] as [String: C?]) { $1 }
        fields.merge([
            "visualNarrationSpeechMarkers": map(x.visualNarrationSpeechMarkers, marker), "visualNarrationClearSpeechIDs": .set(x.visualNarrationClearSpeechIDs.map(s)),
            "pendingVisualOnlyNarrationIdentities": .list(x.pendingVisualOnlyNarrationIdentities.map(segment)), "streamedNarrationContextIDs": .set(x.streamedNarrationContextIDs),
            "pendingAgentAnnotations": .list(x.pendingAgentAnnotations.map {
                .object(["id": u($0.id), "annotation": annotation($0.annotation), "precedingNarrationWeight": n($0.precedingNarrationWeight), "silentTurnSequence": n($0.silentTurnSequence)])
            }),
        ] as [String: C?]) { $1 }
        fields.merge([
            "dueAgentAnnotationIDs": .set(x.dueAgentAnnotationIDs.map(s)), "annotationNarrationWeight": n(x.annotationNarrationWeight),
            "annotationSpeechAnchor": d(x.annotationSpeechAnchor), "annotationTurnSettled": b(x.annotationTurnSettled), "annotationArrivalSequence": n(x.annotationArrivalSequence),
            "lastDisplayMessage": x.lastDisplayMessage.map {
                .object(["id": t($0.id), "contextID": t($0.contextID), "text": t($0.text), "source": t($0.source.rawValue), "updatedAt": d($0.updatedAt)])
            },
            "pendingAgentRequestsBySession": map(x.pendingAgentRequestsBySession) { .object(["inputID": u($0.inputID), "contextID": t($0.contextID)]) },
            "dismissedReplyContextIDs": .list(x.dismissedReplyContextIDs.map(C.text)),
        ] as [String: C?]) { $1 }
        return .object(fields)
    }

    func projection(_ x: PickyInteractionProjection) -> C {
        .object([
            "latestDisplayText": t(x.latestDisplayText), "latestDisplayIdentity": t(x.latestDisplayIdentity).map { value in
                if case .text(let text) = value { return .text(text.lowercased()) } else { return value }
            },
            "readingPosition": x.readingPosition.map { .object(["current": t($0.current), "upcoming": .list($0.upcoming.map(C.text))]) },
            "overlayVisible": b(x.overlayVisible), "pointerTarget": x.pointerTarget.map(target), "agentAnnotations": .list(x.agentAnnotations.map(annotation)),
            "showsAgentAnnotationDismissControl": b(x.showsAgentAnnotationDismissControl), "hasActivePointVisualNarration": b(x.hasActivePointVisualNarration),
            "hasPendingTextSubmission": b(x.hasPendingTextSubmission), "isWaitingForCursorResponse": b(x.isWaitingForCursorResponse), "isSpeaking": b(x.isSpeaking),
        ])
    }

    func effect(_ x: PickyInteractionEffect) -> C {
        func make(_ type: String, _ fields: [String: C?]) -> C { .object(fields.merging(["type": t(type)]) { $1 }) }
        switch x {
        case .startDictation(let id): return make("startDictation", ["inputID": u(id)])
        case .stopDictation(let id): return make("stopDictation", ["inputID": u(id)])
        case .captureVoiceContext(let id, let text, let session): return make("captureVoiceContext", ["inputID": u(id), "transcript": t(text), "targetSessionID": t(session)])
        case .recordContextOwnership(let id, let context, let who): return make("recordContextOwnership", ["inputID": u(id), "contextID": t(context), "owner": owner(who)])
        case .submitMain(let id, let text, let context): return make("submitMain", ["inputID": u(id), "transcript": t(text), "context": .object(["id": t(context.id)])])
        case .followUpPickle(let id, let session, let text, let context): return make("followUpPickle", ["inputID": u(id), "sessionID": t(session), "transcript": t(text), "context": .object(["id": t(context.id)])])
        case .captureTextContext(let id, let text): return make("captureTextContext", ["inputID": u(id), "text": t(text)])
        case .submitText(let id, let context, let text): return make("submitText", ["inputID": u(id), "context": .object(["id": t(context.id)]), "text": t(text)])
        case .speak(let id, let text, let context): return make("speak", ["speechID": u(id), "text": t(text), "contextID": t(context)])
        case .prefetchSpeech(let text): return make("prefetchSpeech", ["text": t(text)])
        case .stopSpeech(let reason, let id): return make("stopSpeech", ["reason": t(reason.rawValue), "speechID": u(id)])
        case .scheduleMinimumDisplay(let timer, let speech, let input, let delay): return make("scheduleMinimumDisplay", ["timerID": u(timer), "speechID": u(speech), "inputID": u(input), "delay": n(delay)])
        case .showOverlay(let reason): return make("showOverlay", ["reason": t(reason.rawValue)])
        case .scheduleTransientHide(let timer, let delay): return make("scheduleTransientHide", ["timerID": u(timer), "delay": n(delay)])
        case .cancelTransientHide(let timer): return make("cancelTransientHide", ["timerID": u(timer)])
        case .startPointerAnimation(let y): return make("startPointerAnimation", ["target": target(y)])
        case .setPointerReturnsToCursor(let id, let returns): return make("setPointerReturnsToCursor", ["pointerID": t(id), "returnsToCursor": b(returns)])
        case .setPointerParksAtTarget(let id, let parks): return make("setPointerParksAtTarget", ["pointerID": t(id), "parksAtTarget": b(parks)])
        case .advancePointerAnimation(let id): return make("advancePointerAnimation", ["pointerID": t(id)])
        case .cancelPointerAnimation(let id): return make("cancelPointerAnimation", ["pointerID": t(id)])
        case .scheduleAnnotationReveal(let id, let delay): return make("scheduleAnnotationReveal", ["id": u(id), "delay": n(delay)])
        case .scheduleAnnotationRecoveryExpiry(let identity, let delay): return make("scheduleAnnotationRecoveryExpiry", ["identity": scene(identity), "delay": n(delay)])
        }
    }

    func transition(_ x: PickyInteractionTransition) -> String {
        C.object([
            "state": state(x.state), "projection": projection(PickyInteractionProjection(state: x.state)), "effects": .list(x.effects.map(effect)),
            "journal": .list(x.journalRecords.map { .object(["kind": t($0.kind.rawValue), "message": t($0.message)]) }),
        ]).written
    }

    func cursor(_ x: PickyVoiceInteractionTransition) -> String {
        let context = x.state.context
        let projection = x.state.projection
        let prompt: C = switch projection.promptBubbleState {
        case .hidden: .object(["type": t("hidden")])
        case .recognizing: .object(["type": t("recognizing")])
        case .recognized(let text): .object(["type": t("recognized"), "text": t(text)])
        }
        return C.object([
            "phase": t("\(x.state.phase)"), "voiceState": t("\(projection.voiceState)"), "promptBubble": prompt,
            "context": .object([
                "inputID": u(context.inputID), "targetSessionID": t(context.targetSessionID), "transcript": t(context.transcript), "promptBubbleText": t(context.promptBubbleText),
                "promptBubbleVisibility": t("\(context.promptBubbleVisibility)"), "responseBubbleText": t(context.responseBubbleText), "pendingSince": d(context.pendingSince),
                "activeSpeechID": u(context.activeSpeechID), "activeSpeechTimerID": u(context.activeSpeechTimerID), "minimumDisplayUntil": d(context.minimumDisplayUntil),
                "isSpeechFinishPending": b(context.isSpeechFinishPending),
                "speechQueue": .list(context.speechQueue.map { .object(["text": t($0.text), "speechID": u($0.speechID), "timerID": u($0.timerID), "inputID": u($0.inputID)]) }),
            ]),
            "effects": .list(x.effects.map { effect in
                func make(_ type: String, _ fields: [String: C?]) -> C { .object(fields.merging(["type": t(type)]) { $1 }) }
                switch effect {
                case .startDictation(let id): return make("startDictation", ["inputID": u(id)])
                case .stopDictation(let id): return make("stopDictation", ["inputID": u(id)])
                case .captureContext(let id, let text, let session): return make("captureContext", ["inputID": u(id), "transcript": t(text), "targetSessionID": t(session)])
                case .submitMain(let id, let text): return make("submitMain", ["inputID": u(id), "transcript": t(text)])
                case .followUpPickle(let id, let session, let text): return make("followUpPickle", ["inputID": u(id), "sessionID": t(session), "transcript": t(text)])
                case .steerPickle(let id, let session, let text): return make("steerPickle", ["inputID": u(id), "sessionID": t(session), "transcript": t(text)])
                case .speak(let id, let text): return make("speak", ["speechID": u(id), "text": t(text)])
                case .stopSpeech(let id): return make("stopSpeech", ["speechID": u(id)])
                case .abortMainAgent: return make("abortMainAgent", [:])
                case .abortPickle(let session): return make("abortPickle", ["sessionID": t(session)])
                case .scheduleMinimumDisplay(let timer, let speech, let input, let delay): return make("scheduleMinimumDisplay", ["timerID": u(timer), "speechID": u(speech), "inputID": u(input), "delay": n(delay)])
                case .schedulePromptBubbleAutoHide: return make("schedulePromptBubbleAutoHide", [:])
                case .scheduleTransientHide: return make("scheduleTransientHide", [:])
                }
            }),
        ]).written
    }
}
