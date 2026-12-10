//
//  PickyHostHandoverPresentation.swift
//  Picky
//
//  What the HUD notice and the Hub card say while a Host of the previous build finishes its work after an update
//  (`PickyHostHandoverCoordinator`).
//

import Foundation

extension PickyDaemonHealthPresentation {
    static func handover(_ phase: PickyHostHandoverPhase) -> PickyDaemonHealthPresentation {
        switch phase {
        case .waiting(let remaining, false):
            return PickyDaemonHealthPresentation(
                kind: .switchingVersion,
                title: L10n.t("hostHandover.waiting.title"),
                detail: remaining.map { $0 > 0 ? L10n.t("hostHandover.waiting.detailCount", $0) : L10n.t("hostHandover.waiting.detailFinishing") }
                    ?? L10n.t("hostHandover.waiting.detailFinishing"),
                technicalDetail: nil,
                // Not the primary action: it stops what is running.
                primaryAction: nil,
                secondaryActions: [.switchNow]
            )
        case .waiting(_, true):
            return PickyDaemonHealthPresentation(
                kind: .switchingVersion,
                title: L10n.t("hostHandover.waiting.title"),
                detail: L10n.t("hostHandover.switchingNow.detail"),
                technicalDetail: nil,
                primaryAction: nil,
                secondaryActions: []
            )
        case .attaching:
            return PickyDaemonHealthPresentation(
                kind: .switchingVersion,
                title: L10n.t("hostHandover.attaching.title"),
                detail: L10n.t("hostHandover.attaching.detail"),
                technicalDetail: nil,
                primaryAction: nil,
                secondaryActions: []
            )
        }
    }
}
