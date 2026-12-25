// The small pure rules around the machines: texts, weights, the cursor policy, guides, and the scene comparison.
import Foundation
@testable import Picky

func double(_ value: Any?) -> Double { (value as! NSNumber).doubleValue }
func cgRect(_ value: Any) -> CGRect { let v = value as! [NSNumber]; return CGRect(x: v[0].doubleValue, y: v[1].doubleValue, width: v[2].doubleValue, height: v[3].doubleValue) }

@MainActor private func metrics(_ x: PickyAnnotationSceneDifferenceMetrics) -> C {
    .object(["globalChangedFraction": n(x.globalChangedFraction), "globalMeanDifference": n(x.globalMeanDifference), "roiChangedFraction": x.roiChangedFraction.map { n($0) }, "roiMeanDifference": x.roiMeanDifference.map { n($0) }])
}
private func metrics(_ value: Any) -> PickyAnnotationSceneDifferenceMetrics {
    let v = value as! [String: Any]
    return .init(globalChangedFraction: double(v["globalChangedFraction"]), globalMeanDifference: double(v["globalMeanDifference"]),
                 roiChangedFraction: v["roiChangedFraction"].map { double($0) }, roiMeanDifference: v["roiMeanDifference"].map { double($0) })
}
@MainActor private func observation(_ x: PickyAnnotationSceneVisualObservation) -> C {
    switch x {
    case .matching(let m): .object(["type": t("matching"), "metrics": metrics(m)])
    case .mismatching(let m): .object(["type": t("mismatching"), "metrics": metrics(m)])
    case .indeterminate(let m): .object(["type": t("indeterminate"), "metrics": metrics(m)])
    }
}
@MainActor private func target(_ x: PickyGuideTarget) -> C {
    .object(["annotationID": t(x.annotationID), "kind": t("\(x.kind)"), "rect": x.rect.map { Canon(names: RevealNames()).rect($0) }, "label": t(x.label)])
}
private func guideTarget(_ value: Any) -> PickyGuideTarget {
    let v = value as! [String: Any]
    let kind: PickyGuideTargetKind = switch v["kind"] as! String { case "click": .click; case "hover": .hover; default: .step }
    return PickyGuideTarget(annotationID: v["annotationID"] as! String, kind: kind, rect: v["rect"].map { cgRect($0) }, label: v["label"] as? String)
}

@MainActor func playPure(_ input: [String: Any]) throws -> ([Any], [String]) {
    switch input["machine"] as! String {
    case "text":
        let full = (input["texts"] as! [String]).map { text in
            C.object(["spoken": t(sanitizedTextForSpeech(text)), "weight": n(PickyNarrationPaceModel.weightedUnits(forNarration: text)), "prompt": t(CompanionVoicePromptBubbleState.recognized(text).displayText)]).written
        }
        return ([], full)
    case "weight":
        return ([], [C.list((input["codes"] as! [Int]).compactMap { Unicode.Scalar(UInt32($0)) }.map { n(PickyNarrationPaceModel.weight(of: $0)) }).written])
    case "policy":
        let states: [CompanionVoiceState] = [.idle, .listening, .processing, .responding]
        return ([], states.flatMap { machine in
            (0..<64).map { bits in
                "\(PickyCursorVoiceStatePolicy.resolve(.init(machineState: machine, isCapturingVoiceInput: bits & 1 != 0, isFinalizingTranscript: bits & 2 != 0, hasPendingAgentResponse: bits & 4 != 0, isCoordinatorSpeaking: bits & 8 != 0, isWaitingForCursorResponse: bits & 16 != 0, isShowingProgressiveResponse: bits & 32 != 0)))"
            }
        })
    case "guide":
        var machine = PickyGuideSessionMachine()
        return ([], (input["steps"] as! [[String: Any]]).map { step in
            let now = at(double(step["at"]))
            let point = (step["point"] as? [NSNumber]).map { CGPoint(x: $0[0].doubleValue, y: $0[1].doubleValue) } ?? .zero
            let event: PickyGuideSessionInput = switch step["type"] as! String {
            case "visibleTargetsChanged": .visibleTargetsChanged((step["targets"] as! [Any]).map(guideTarget), goal: step["goal"] as? String)
            case "leftMouseDown": .leftMouseDown(point)
            case "pointerMoved": .pointerMoved(point)
            case "tick": .tick
            case "mainCancelled": .mainCancelled
            case "modelAnsweredWithoutTarget": .modelAnsweredWithoutTarget
            case "userConfirmedDone": .userConfirmedDone
            default: .userStopped
            }
            let result: C = switch machine.apply(event, now: now) {
            case .none: .object(["type": t("none")])
            case .ended(let reason): .object(["type": t("ended"), "reason": t("\(reason)"), "leavesDrawing": b(reason.leavesDrawing)])
            case .stepCompleted(let done): .object(["type": t("stepCompleted"), "instruction": t(PickyGuideFollowUpComposer.instruction(for: done)), "completion": .object([
                "stepNumber": n(done.stepNumber), "kind": t("\(done.kind)"), "completedLabel": t(done.completedLabel), "goal": t(done.goal),
                "completedLabels": .list(done.completedLabels.map(C.text)), "source": t("\(done.source)"),
            ])])
            }
            let phase: C = switch machine.phase {
            case .inactive: .object(["type": t("inactive")])
            case .awaitingUser(let x): .object(["type": t("awaitingUser"), "target": target(x)])
            case .awaitingModel(let x, let gone): .object(["type": t("awaitingModel"), "completed": target(x), "completedTargetGone": b(gone)])
            }
            let pill = PickyGuidePillPresentation(machine: machine).map { C.object(["phase": t("\($0.phase)"), "stepNumber": n($0.stepNumber)]) }
            return C.object([
                "output": result, "phase": phase, "goal": t(machine.goal), "completedLabels": .list(machine.completedLabels.map(C.text)),
                "completedStepCount": n(machine.completedStepCount), "startedAt": d(machine.startedAt), "nextWakeup": d(machine.nextWakeup), "pill": pill,
            ]).written
        })
    case "settle":
        var tracker = PickyGuideScreenSettleTracker()
        return ([], (input["samples"] as! [[String: Any]]).map {
            let settled = tracker.observe(elapsed: double($0["elapsed"]), fromBaseline: metrics($0["fromBaseline"]!), fromPrevious: metrics($0["fromPrevious"]!))
            return C.object(["settled": b(settled), "sawChange": b(tracker.sawChange)]).written
        })
    case "stability":
        var tracker = PickyAnnotationSceneStabilityTracker()
        return ([], (input["samples"] as! [[String: Any]]).map {
            let m = metrics($0["metrics"]!)
            let seen: PickyAnnotationSceneVisualObservation = switch $0["type"] as! String { case "matching": .matching(m); case "mismatching": .mismatching(m); default: .indeterminate(m) }
            let phase = PickyAnnotationScenePhase(rawValue: $0["phase"] as! String)!
            let decision = tracker.observe(seen, phase: phase, allowsTolerantRestoration: $0["tolerant"] as! Bool)
            let delay = PickyAnnotationScenePollingPolicy.delay(phase: phase, elapsed: double($0["elapsed"]), retry: $0["retry"] as! Int, pendingVisualConfirmation: $0["pending"] as! Bool)
            return C.object(["decision": t("\(decision)"), "matches": n(tracker.consecutiveMatches), "mismatches": n(tracker.consecutiveMismatches), "delay": delay.map { n($0) }]).written
        })
    case "scene":
        func image(_ key: String) -> PickyAnnotationSceneFingerprint {
            let v = input[key] as! [String: Any]
            return PickyAnnotationSceneFingerprint(width: v["width"] as! Int, height: v["height"] as! Int, luminance: (v["luminance"] as! [Int]).map(UInt8.init))!
        }
        let regions = (input["regions"] as! [Any]).map(cgRect)
        let baseline = image("baseline")
        let current = PickyAnnotationSceneVisualPolicy.ignoringPickyChrome(current: image("current"), baseline: baseline, chromeRegions: (input["chrome"] as! [Any]).map(cgRect), annotationRegions: regions)
        return ([], [PickyAnnotationSceneInvalidationProfile.lenient, .strict, .semantic].map { profile in
            let result = PickyAnnotationSceneVisualPolicy.evaluate(baseline: baseline, current: current, normalizedRegions: regions, invalidationProfile: profile)
            return C.object(["observation": observation(result.observation), "stableFraction": result.stableFraction.map { n($0) }]).written
        })
    case "repeat":
        var guardian = PickyQuickReplyTTSDeduplicator()
        return ([], (input["replies"] as! [[String: Any]]).map {
            b(guardian.isDuplicate(contextID: $0["contextID"] as! String, replyKind: PickyQuickReplyKind.normalized($0["replyKind"] as? String), sessionID: $0["sessionID"] as? String, text: $0["text"] as! String, now: at(double($0["at"])))).written
        })
    case "palette":
        let raw = input["rgb"] as! [NSNumber]
        let size = (input["size"] as! [NSNumber]).map(\.doubleValue)
        let grid = PickyScreenshotColorSampleGrid(width: input["width"] as! Int, height: input["height"] as! Int, pixels: stride(from: 0, to: raw.count, by: 3).map {
            .init(red: raw[$0].doubleValue / 255, green: raw[$0 + 1].doubleValue / 255, blue: raw[$0 + 2].doubleValue / 255)
        })
        let drawings = try JSONDecoder().decode([PickyAnnotationOverlayAnnotation].self, from: JSONSerialization.data(withJSONObject: input["annotations"]!))
        let screen = CGSize(width: size[0], height: size[1])
        let base = PickyAnnotationPaletteResolver.basePalette(for: drawings, screenshotSize: screen, sampleGrid: grid)
        let preferred = (input["preferred"] as? String).flatMap(PickyAnnotationPaletteRole.init(rawValue:)) ?? base
        let styles = PickyAnnotationPaletteResolver.styles(for: drawings, screenshotSize: screen, sampleGrid: grid, preferredBasePalette: preferred)
        return ([], [C.object(["base": t(base?.rawValue), "styles": .object(styles.mapValues { .object(["palette": t($0.palette.rawValue), "keyline": t($0.keyline.rawValue)]) })]).written])
    case "replaceText":
        let origin = (input["origin"] as! [NSNumber]).map(\.doubleValue)
        let pixels = PickyReplaceTextPixels(width: input["width"] as! Int, height: input["height"] as! Int, scale: double(input["scale"]), origin: CGPoint(x: origin[0], y: origin[1]), rgba: (input["rgba"] as! [NSNumber]).map(\.uint8Value))!
        func color(_ x: PickyScreenshotSampleColor) -> C { .object(["red": n(x.red), "green": n(x.green), "blue": n(x.blue)]) }
        let style = PickyReplaceTextStyleAnalyzer.analyze(pixels, rect: cgRect(input["box"]!)).map { x in C.object([
            "background": color(x.background), "foreground": color(x.foreground), "fontSize": n(x.fontSize), "isSemibold": b(x.isSemibold), "lineCount": n(x.lineCount),
            "linePitch": x.linePitch.map { n($0) }, "isCentered": b(x.isCentered), "leadingRoom": n(x.leadingRoom), "trailingRoom": n(x.trailingRoom),
        ]) }
        return ([], [C.object(["style": style]).written])
    case "talk": return ([], playTalk(input["steps"] as! [[String: Any]]))
    case "services": return ([], playServices(input))
    default: fatalError("unknown machine")
    }
}
