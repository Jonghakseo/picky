//
//  PickyMeetingCandidateList.swift
//  Picky
//
//  The live card's promises whose line is no longer on the card. A long list scrolls inside itself, so the transcript, the
//  recording buttons, and the memo field stay in view. It opens on the newest (last) one and follows new ones while its end is in
//  view; a reader who scrolled up keeps the rows they are reading.
//

import SwiftUI

struct PickyMeetingCandidateList: View {
    /// Oldest first. The Host never repeats a title in a meeting's list.
    let titles: [String]

    /// Five chips and half of a sixth: the cut chip shows that the list goes on.
    static let maxHeight: CGFloat = 130
    private static let spacing: CGFloat = 4
    private static let scrollSpace = "meetingCandidates"

    @State private var position = Position()

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: Self.spacing) {
                    ForEach(titles, id: \.self) { title in PickyMeetingCandidateChip(title: title) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.scrollSpace)) } action: { position.contentMoved(to: $0) }
            }
            .coordinateSpace(.named(Self.scrollSpace))
            .pickyInitialBottomScrollAnchor()
            .frame(maxHeight: Self.maxHeight)
            // As tall as its chips up to the limit, whatever height the card is offered.
            .fixedSize(horizontal: false, vertical: true)
            .onAppear { scrollToNewest(proxy) }
            .onChange(of: titles) { old, new in
                if position.followsNewest {
                    scrollToNewest(proxy)
                } else {
                    keepReadRow(proxy, old: old, new: new)
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func scrollToNewest(_ proxy: ScrollViewProxy) {
        guard let newest = titles.last else { return }
        proxy.scrollTo(newest, anchor: .bottom)
    }

    /// A full list drops its first candidate for a new one, which moves every row up. The first whole row in view that is still
    /// listed goes back to where it was; when no row moved, the list is left alone.
    private func keepReadRow(_ proxy: ScrollViewProxy, old: [String], new: [String]) {
        let step = PickyMeetingCandidateChip.height + Self.spacing
        let firstWhole = max(0, Int((position.offset / step).rounded(.up)))
        for index in old.indices.dropFirst(firstWhole) {
            guard let newIndex = new.firstIndex(of: old[index]) else { continue }
            guard newIndex != index else { return }
            // `scrollTo` lines up the same relative point of the row and the viewport.
            let rowTop = CGFloat(index) * step - position.offset
            proxy.scrollTo(old[index], anchor: UnitPoint(x: 0, y: rowTop / (Self.maxHeight - PickyMeetingCandidateChip.height)))
            return
        }
    }

    /// Where the list is scrolled to. A plain object: scrolling changes nothing the view draws.
    private final class Position {
        private(set) var offset: CGFloat = 0
        private(set) var followsNewest = true
        private var contentHeight: CGFloat?

        func contentMoved(to frame: CGRect) {
            offset = -frame.minY
            // Only scrolling decides whether to follow. A list that just grew is past its end for a moment, not left by the reader.
            defer { contentHeight = frame.height }
            guard contentHeight == frame.height else { return }
            let distanceFromEnd = frame.maxY - min(frame.height, PickyMeetingCandidateList.maxHeight)
            followsNewest = distanceFromEnd < PickyMeetingCandidateChip.height / 2
        }
    }
}

/// A neutral chip: it is not a button, so it does not wear Action Blue.
struct PickyMeetingCandidateChip: View {
    let title: String
    static let height: CGFloat = 20

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "checklist").font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph beside 10.5pt chip text.
            Text(verbatim: L10n.t("meeting.card.candidate", title as NSString)).lineLimit(1)
        }
        .pickyFont(size: 10.5, weight: .semibold)
        .foregroundStyle(DS.Colors.textSecondary)
        .padding(.horizontal, 7) // design-token-exception: 20pt capsule chip inset
        .frame(height: Self.height)
        .background(Capsule().fill(DS.Colors.surface3))
    }
}
