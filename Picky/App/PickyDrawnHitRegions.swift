//
//  PickyDrawnHitRegions.swift
//  Picky
//
//  The click targets of a view that draws its own controls.
//
//  A view that draws buttons itself has no subviews for AppKit to hit-test, so
//  it records where each control is and looks the pointer up. That lookup is
//  the one place such a view can lose a control: the review window's comment
//  card recorded the whole card (a double-click edits) after its Edit and
//  Delete buttons, the lookup took the region recorded last, and one click on
//  either button did nothing (2026-12).
//
//  Here the order of recording never decides. The smallest region under the
//  pointer takes the click, because a control drawn on a larger clickable
//  surface is always the smaller one. `unreachable(in:)` names a region no
//  click can reach, for tests that draw the view.
//
//  A view under `Picky/` that draws itself and takes mouse-down or mouse-up
//  looks its targets up through this type (`checkDrawnHitRegionBoundary` in
//  `scripts/check-architecture-rules.js`), and names its regions with an enum,
//  so a region that is drawn but not handled fails to compile.
//

import CoreGraphics

nonisolated struct PickyDrawnHitRegions<ID: Hashable> {
    struct Region {
        let id: ID
        let rect: CGRect
    }

    private(set) var regions: [Region] = []

    /// Called at the start of each draw: regions are recorded while drawing.
    mutating func removeAll() {
        regions.removeAll(keepingCapacity: true)
    }

    mutating func add(_ id: ID, _ rect: CGRect) {
        regions.append(Region(id: id, rect: rect.standardized))
    }

    /// The region that takes a click at `point`: the smallest one that holds
    /// it. Of two regions of the same size, the one recorded later, which was
    /// drawn on top.
    func id(at point: CGPoint) -> ID? {
        winner(at: point).map { regions[$0].id }
    }

    /// The first rect recorded for `id`.
    func rect(of id: ID) -> CGRect? {
        regions.first { $0.id == id }?.rect
    }

    /// Regions no click inside `bounds` can reach: empty, outside the view, or
    /// covered everywhere by smaller regions. Exact for rects: the edges of
    /// all regions cut each one into cells, and one point per cell is tried.
    func unreachable(in bounds: CGRect) -> [ID] {
        let xEdges = regions.flatMap { [$0.rect.minX, $0.rect.maxX] } + [bounds.minX, bounds.maxX]
        let yEdges = regions.flatMap { [$0.rect.minY, $0.rect.maxY] } + [bounds.minY, bounds.maxY]
        return regions.indices.compactMap { index in
            let rect = regions[index].rect.intersection(bounds)
            guard !rect.isNull, rect.width > 0, rect.height > 0 else { return regions[index].id }
            for x in Self.midpoints(of: xEdges, from: rect.minX, to: rect.maxX) {
                for y in Self.midpoints(of: yEdges, from: rect.minY, to: rect.maxY) where winner(at: CGPoint(x: x, y: y)) == index {
                    return nil
                }
            }
            return regions[index].id
        }
    }

    private func winner(at point: CGPoint) -> Int? {
        var winner: Int?
        var smallest = CGFloat.infinity
        for (index, region) in regions.enumerated() where region.rect.contains(point) {
            let area = region.rect.width * region.rect.height
            if area <= smallest {
                smallest = area
                winner = index
            }
        }
        return winner
    }

    /// One coordinate inside each stretch that `edges` cut `lower ..< upper` into.
    private static func midpoints(of edges: [CGFloat], from lower: CGFloat, to upper: CGFloat) -> [CGFloat] {
        let cuts = Set(edges.filter { $0 > lower && $0 < upper }).sorted()
        let stops = [lower] + cuts + [upper]
        return zip(stops, stops.dropFirst()).map { ($0 + $1) / 2 }
    }
}
