// The Hub guide feed, one file per level under `Levels/`. Add or edit a
// guide there, then run `tools/hub-guides/render-hub-guides.sh`; it rewrites
// `Picky/Resources/hub-guides.json` and the media under `HubGuides/`.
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
}
