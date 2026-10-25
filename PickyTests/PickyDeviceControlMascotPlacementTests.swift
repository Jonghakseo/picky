import CoreGraphics
import Testing
@testable import Picky

/// Where the mascot goes for a step, in AX coordinates, without raising any window.
struct PickyDeviceControlMascotPlacementTests {
    private let display = CGRect(x: 0, y: 0, width: 1440, height: 900)
    private let window = CGRect(x: 100, y: 100, width: 600, height: 400)
    private let element = CGRect(x: 380, y: 285, width: 80, height: 30)

    private func anchor(
        element: CGRect? = nil, window: CGRect? = nil, occluders: [CGRect] = [], displays: [CGRect]? = nil
    ) -> PickyDeviceControlMascotPlacement.Anchor? {
        PickyDeviceControlMascotPlacement.anchor(
            element: element, window: window, occluders: occluders, displays: displays ?? [display]
        )
    }

    private func distance(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }

    @Test func aVisibleElementIsRingedAndTheMascotRestsBesideIt() {
        #expect(anchor(element: element, window: window) == .element(element))
    }

    @Test func anElementAnotherWindowCoversGetsTheNearestVisiblePointOfItsOwnWindowAndNoRing() throws {
        // A window on top hides the right and lower part of this one, element included.
        let cover = CGRect(x: 300, y: 200, width: 400, height: 300)
        let result = try #require(anchor(element: element, window: window, occluders: [cover]))
        guard case .windowPoint(let point) = result else {
            Issue.record("expected a window point, got \(result)")
            return
        }
        #expect(window.contains(point))
        #expect(!cover.contains(point))
        // Nearer than the window's top-center, which is the lazy answer.
        let center = CGPoint(x: element.midX, y: element.midY)
        #expect(distance(point, center) < distance(CGPoint(x: window.midX, y: window.minY), center))
    }

    @Test func aWindowCoveredAllOverHasNowhereToGo() {
        let cover = CGRect(x: 0, y: 0, width: 800, height: 600)
        #expect(anchor(element: element, window: window, occluders: [cover]) == nil)
        #expect(anchor(element: nil, window: window, occluders: [cover]) == nil)
    }

    @Test func aWindowOffEveryDisplayOrWithoutAFrameHasNowhereToGo() {
        let away = CGRect(x: 5000, y: 100, width: 600, height: 400)
        #expect(anchor(element: CGRect(x: 5300, y: 285, width: 80, height: 30), window: away) == nil)
        #expect(anchor(element: nil, window: away) == nil)
        #expect(anchor(element: nil, window: nil) == nil)
    }

    @Test func aKeyOrMenuStepGoesToTheTopCenterOfTheWindow() {
        #expect(anchor(element: nil, window: window) == .windowPoint(CGPoint(x: window.midX, y: window.minY)))
    }

    @Test func whenTheTopCenterIsCoveredAKeyStepStillFindsTheNearestUncoveredPoint() throws {
        let cover = CGRect(x: 300, y: 90, width: 200, height: 120)
        let result = try #require(anchor(element: nil, window: window, occluders: [cover]))
        guard case .windowPoint(let point) = result else {
            Issue.record("expected a window point, got \(result)")
            return
        }
        #expect(window.contains(point) && !cover.contains(point))
        #expect(distance(point, CGPoint(x: window.midX, y: window.minY)) < 120)
    }

    @Test func anElementScrolledOutOfItsWindowIsTreatedAsHidden() throws {
        let scrolledAway = CGRect(x: 380, y: 900, width: 80, height: 30)
        let displays = [CGRect(x: 0, y: 0, width: 1440, height: 1200)]
        let result = try #require(anchor(element: scrolledAway, window: window, displays: displays))
        guard case .windowPoint(let point) = result else {
            Issue.record("expected a window point, got \(result)")
            return
        }
        #expect(window.contains(point))
        // The bottom edge is the part of the window closest to where the element would be.
        #expect(point.y > window.midY)
    }
}
