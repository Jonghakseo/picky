// 입문 (starter) guides.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum StarterGuides {
    static var all: [GuideDefinition] { [
        // Approved still scenes rendered by tools/product-content (static sample
        // data on production components). They are not clips here.
        GuideDefinition(id: "voice", steps: [.native, .native, .native]),
        GuideDefinition(id: "quick-input", steps: [.native]),
        GuideDefinition(id: "pickle", steps: [.native, .native, .native, .native]),
    ] + extraGuides }

    /// Layers only these guides use. Shared desktop, Dock, card, cursor, and
    /// Quick Input layers come from `StageLayerSet`.
    static func renderLayers(hub: StageHubFixture) throws {
        try renderExtraLayers(hub: hub)
    }
}
