// The Hub guide feed's motion side, one file per level under `Levels/`. Each
// guide there is an `id` plus one clip per step. Titles, summaries, levels,
// dates, and captions live in `docs/guides/{ko,en}/<id>.md`; run
// `python3 tools/hub-guides/catalog.py` to compile them into
// `Picky/Resources/hub-guides.json`, then
// `tools/hub-guides/render-hub-guides.sh` for the media under `HubGuides/`.
// Captions must match current behavior in `docs/user-manual.md`.
import Foundation
@testable import Picky

@MainActor
enum GuideCatalog {
    static var guides: [GuideDefinition] {
        StarterGuides.all + BeginnerGuides.all + IntermediateGuides.all + AdvancedGuides.all
    }

    static func renderLayers(hub: StageHubFixture) throws {
        try StarterGuides.renderLayers(hub: hub)
        try BeginnerGuides.renderLayers(hub: hub)
        try IntermediateGuides.renderLayers(hub: hub)
        try AdvancedGuides.renderLayers(hub: hub)
    }

    // MARK: Generated catalog check

    struct ValidationError: Error, CustomStringConvertible {
        let problems: [String]
        var description: String {
            "hub-guides.json does not match the guide clips:\n" + problems.map { "  - \($0)" }.joined(separator: "\n")
                + "\nEdit docs/guides/ and run `python3 tools/hub-guides/catalog.py`, or fix the clips in Levels/."
        }
    }

    /// Reads the catalog `catalog.py` generated. Swift never writes it.
    static func loadEntries(resources: URL) throws -> [PickyHubGuideEntry] {
        let data = try Data(contentsOf: resources.appendingPathComponent("hub-guides.json"))
        return try JSONDecoder().decode([PickyHubGuideEntry].self, from: data)
    }

    /// Checks the generated catalog against these clips: same guide ids, same
    /// step counts, and media names (language and extension) that match what
    /// the renderer would write. Touches no files.
    static func validate(entries: [PickyHubGuideEntry]) throws {
        var problems: [String] = []
        var clipsByID: [String: GuideDefinition] = [:]
        for guide in guides {
            if clipsByID.updateValue(guide, forKey: guide.id) != nil { problems.append("duplicate clip definition for guide \(guide.id)") }
        }
        var entriesByID: [String: PickyHubGuideEntry] = [:]
        for entry in entries {
            if entriesByID.updateValue(entry, forKey: entry.id) != nil { problems.append("duplicate catalog entry \(entry.id)") }
        }
        for id in entriesByID.keys.sorted() where clipsByID[id] == nil { problems.append("\(id): in the catalog but has no clips") }
        for id in clipsByID.keys.sorted() where entriesByID[id] == nil { problems.append("\(id): has clips but no Markdown source in the catalog") }
        for id in clipsByID.keys.sorted() {
            guard let guide = clipsByID[id], let entry = entriesByID[id] else { continue }
            guard guide.steps.count == entry.steps.count else {
                problems.append("\(id): \(guide.steps.count) clips but \(entry.steps.count) catalog steps")
                continue
            }
            for index in guide.steps.indices {
                let media = entry.steps[index].media
                for (english, actual) in [(false, media.ko), (true, media.en)] {
                    let expected = guide.mediaName(step: index, english: english)
                    if actual != expected { problems.append("\(id) step \(index + 1) \(english ? "en" : "ko"): catalog names \(actual), clip renders \(expected)") }
                }
            }
        }
        if !problems.isEmpty { throw ValidationError(problems: problems) }
    }
}
