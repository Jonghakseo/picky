// Answers every case of cases.mjs with the app's own Swift code. usage: record <cases.json> <scratch folder>
import Foundation

/// Only for the errors' and the shared file's words, which no case reaches.
enum LocaleManager { static var nonisolatedEffectiveLocale: Locale { Locale(identifier: "ko-KR") } }
enum PickyAppSupport { static func defaultRoot() -> URL { URL(fileURLWithPath: "/nowhere") } }
enum PickyLog {
    enum Category { case speech }
    static func notice(_ category: Category, prefix: String, message: String) {}
}

typealias Json = [String: Any]
let arguments = CommandLine.arguments
let cases = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: arguments[1]))) as! Json
let scratch = URL(fileURLWithPath: arguments[2], isDirectory: true)
func objects(_ key: String) -> [Json] { cases[key] as! [Json] }
func orNull(_ value: Any?) -> Any { value ?? NSNull() }

func line(_ item: Json) -> PickyMeetingTranscribedSegment {
    PickyMeetingTranscribedSegment(
        startMs: item["startMs"] as! Int, endMs: item["endMs"] as! Int,
        speaker: (item["speaker"] as? String).flatMap(PickyMeetingTrackSpeaker.init(rawValue:)),
        text: item["text"] as! String, suspect: item["suspect"] as! Bool,
        words: (item["words"] as! [Json]).map { PickyMeetingTimedWord(startMs: $0["startMs"] as! Int, endMs: $0["endMs"] as! Int, text: $0["text"] as! String) }
    )
}
/// Start, end, speaker, voice, suspect, text.
func written(_ line: PickyMeetingTranscribedSegment) -> [Any] {
    [line.startMs, line.endMs, orNull(line.speaker?.rawValue), orNull(line.voice), line.suspect, line.text]
}

var out = Json()
out["plans"] = objects("plans").map { item -> [String] in
    let levels = (item["stretches"] as! [[NSNumber]]).flatMap { [Float](repeating: $0[1].floatValue, count: $0[0].intValue) }
    let longest = (item["longest"] as? NSNumber)?.doubleValue ?? PickyGroqChunkPlanner.effectiveMaximumChunkSeconds
    return PickyGroqTranscriptionProgress.signature(of: PickyGroqChunkPlanner.plan(frameDBs: levels, maximumChunkSeconds: longest))
}
out["voices"] = objects("voices").map { item -> [[Any]] in
    let turns = (item["turns"] as! [Json]).map { PickyMeetingVoiceTurn(startMs: $0["startMs"] as! Int, endMs: $0["endMs"] as! Int, voice: $0["voice"] as! Int) }
    return PickyMeetingVoiceAttribution.apply(turns, to: (item["lines"] as! [Json]).map(line)).map(written)
}
let start = Date(timeIntervalSince1970: 1_800_000_000)
out["budgets"] = objects("budgets").enumerated().map { index, item -> Json in
    let budget = PickyGroqAudioBudget(fileURL: scratch.appendingPathComponent("usage-\(index).json"), now: start)
    for entry in item["used"] as! [[Any]] {
        budget.record(seconds: (entry[1] as! NSNumber).doubleValue, kind: .init(rawValue: entry[2] as! String)!, at: start.addingTimeInterval((entry[0] as! NSNumber).doubleValue))
    }
    let now = start.addingTimeInterval((item["now"] as! NSNumber).doubleValue)
    let seconds = (item["seconds"] as! NSNumber).doubleValue
    var room = 0.0
    if case .available(let allowed) = budget.meetingAllowance(now: now) { room = allowed }
    return ["room": room, "resumesAt": orNull(budget.meetingResumeTime(forSeconds: seconds, now: now)?.timeIntervalSince(start))]
}
out["vocabularies"] = (cases["vocabularies"] as! [[String]]).map { orNull(PickyMeetingGroqPrompt.make(vocabulary: $0)) }
out["verbose"] = objects("verbose").map { item -> [[Any]] in
    let data = try! JSONSerialization.data(withJSONObject: item["body"]!)
    return try! PickyGroqVerboseJSON.parse(data, offset: (item["offset"] as! NSNumber).doubleValue, fallbackDuration: (item["seconds"] as! NSNumber).doubleValue).map(written)
}
out["progress"] = objects("progress").map { item -> Int in
    let segments = (item["ends"] as! [Int]).map { PickyGroqTranscriptionProgress.Segment(startMs: 0, endMs: $0, text: "a", suspect: false) }
    return PickyGroqTranscriptionProgress(model: "m", plan: item["plan"] as! [String], finishedChunks: item["finishedChunks"] as! Int, sentSeconds: 0, segments: segments).finishedThroughMs
}
out["levels"] = objects("levels").map { orNull(PickyMeetingSpeakerAttribution.speaker(systemDB: ($0["system"] as? NSNumber)?.floatValue, micDB: ($0["mic"] as? NSNumber)?.floatValue)?.rawValue) }

let data = try! JSONSerialization.data(withJSONObject: ["cases": cases, "answers": out], options: [.sortedKeys, .withoutEscapingSlashes])
FileHandle.standardOutput.write(data + Data("\n".utf8))
