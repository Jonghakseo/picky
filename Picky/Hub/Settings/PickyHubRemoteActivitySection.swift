//
//  PickyHubRemoteActivitySection.swift
//  Picky
//
//  Hub > Remote access > Recent activity: the gateway's audit log, newest first, as sentences (who, what, from where),
//  narrowed to one device if asked, with "Show more" going back through the rotated files. A line from an address the
//  device had not used before is marked; this is worked out on this Mac from the log alone, nothing is looked up, and no
//  notification is raised for it.
//

import Combine
import SwiftUI

@MainActor
final class PickyRemoteActivityModel: ObservableObject {
    static let pageSize = 40

    @Published private(set) var entries: [PickyRemoteActivityEntry] = []
    @Published private(set) var hasMore = false
    @Published private(set) var isLoading = false
    @Published var deviceFilter: String? {
        didSet { if oldValue != deviceFilter { reload() } }
    }

    private let reader: PickyRemoteActivityReader
    private var next: PickyRemoteActivityCursor?
    private var generation = 0

    init(reader: PickyRemoteActivityReader) {
        self.reader = reader
    }

    /// Reads the first page at once, on this thread: for renders and tests, which cannot wait for the background read.
    init(readingNow reader: PickyRemoteActivityReader) {
        self.reader = reader
        let page = reader.page(from: nil, limit: Self.pageSize)
        entries = page.entries
        next = page.next
        hasMore = page.next != nil
    }

    func reload() {
        entries = []
        next = nil
        hasMore = false
        load(from: nil)
    }

    func loadMore() {
        guard hasMore, !isLoading, let next else { return }
        load(from: next)
    }

    private func load(from cursor: PickyRemoteActivityCursor?) {
        generation += 1
        let current = generation
        let reader = reader
        let filter = deviceFilter
        let limit = Self.pageSize
        isLoading = true
        Task.detached(priority: .utility) {
            let page = reader.page(from: cursor, limit: limit, deviceId: filter)
            await MainActor.run { [weak self] in
                guard let self, self.generation == current else { return }
                self.entries += page.entries
                self.next = page.next
                self.hasMore = page.next != nil
                self.isLoading = false
            }
        }
    }
}

struct PickyHubRemoteActivitySection: View {
    @ObservedObject var controller: PickyRemoteAccessController
    @StateObject private var model: PickyRemoteActivityModel
    /// The Mac's own title for a Pickle, by session id.
    let roomTitle: (String) -> String?
    @Environment(\.locale) private var locale

    init(controller: PickyRemoteAccessController, roomTitle: @escaping (String) -> String? = { _ in nil }, model: PickyRemoteActivityModel? = nil) {
        self.controller = controller
        self.roomTitle = roomTitle
        _model = StateObject(wrappedValue: model ?? PickyRemoteActivityModel(reader: PickyRemoteActivityReader(directory: controller.remoteDataDirectory)))
    }

    private var rows: [PickyRemoteActivityRow] {
        PickyRemoteActivityPresentation.rows(
            model.entries,
            deviceNames: Dictionary(controller.devices.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first }),
            roomTitle: roomTitle
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                PickyHubSubsectionTitle(title: "settings.remote.activity")
                Spacer(minLength: PickyHubTheme.Spacing.related)
                filterMenu
                PickyHubButton(title: "settings.remote.activity.refresh", role: .secondary, systemImage: "arrow.clockwise", isEnabled: !model.isLoading) {
                    model.reload()
                }
            }
            Text(l10n: "settings.remote.activity.detail")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, PickyHubTheme.Spacing.related)
            PickyHubSettingsList {
                let current = rows
                if current.isEmpty {
                    if model.isLoading {
                        HStack { ProgressView().controlSize(.small); Spacer(minLength: 0) }
                            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
                    } else {
                        // A page reads a bounded amount: with a device chosen, its lines may be further back.
                        PickyHubRemoteRowMessage(tone: .neutral, message: L10n.t(model.hasMore ? "settings.remote.activity.emptyRecent" : "settings.remote.activity.empty"))
                    }
                } else {
                    ForEach(current) { row in
                        PickyHubRemoteActivityRowView(row: row, time: PickyHubRemoteDeviceFormatter.lockedAt(row.at, locale: locale))
                    }
                }
                if model.hasMore {
                    HStack {
                        PickyHubButton(title: "settings.remote.activity.more", role: .secondary, isBusy: model.isLoading, isEnabled: !model.isLoading) {
                            model.loadMore()
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                    .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
                }
            }
        }
        .onAppear { if model.entries.isEmpty, !model.isLoading { model.reload() } }
        // A lock or turning it back on is news in the log; the lock state is its own object, so it is watched directly.
        .onReceive(controller.lockState.$status.dropFirst().map { $0?.locked == true }.removeDuplicates()) { _ in model.reload() }
        // A device chosen in the filter that was revoked (as the lock card suggests) leaves the menu: show every device again.
        .onChange(of: controller.devices.map(\.id)) { _, ids in
            if let chosen = model.deviceFilter, !ids.contains(chosen) { model.deviceFilter = nil }
        }
    }

    private var filterMenu: some View {
        Picker(L10n.t("settings.remote.activity.filter.label"), selection: $model.deviceFilter) {
            Text(l10n: "settings.remote.activity.filter.all").tag(String?.none)
            ForEach(controller.devices) { device in
                Text(verbatim: device.name).tag(Optional(device.id))
            }
        }
        .labelsHidden()
        .pickyHubSettingsMenuWidth()
    }
}

private struct PickyHubRemoteActivityRowView: View {
    let row: PickyRemoteActivityRow
    let time: String

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                if let actor = row.actor {
                    Text(verbatim: actor)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                }
                Text(verbatim: row.sentence)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                Spacer(minLength: PickyHubTheme.Spacing.related)
                Text(verbatim: time)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .monospacedDigit()
                    .lineLimit(1)
            }
            if row.origin != nil || row.newAddress {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    if let origin = row.origin {
                        Text(verbatim: origin)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .pickyHubSelectableText()
                    }
                    if row.newAddress {
                        Text(l10n: "settings.remote.activity.newAddress.badge")
                            .pickyFont(size: 11, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.warning)
                            .padding(.horizontal, DS.Spacing.space1)
                            .overlay(Capsule().stroke(PickyHubTheme.Colors.warning.opacity(0.6), lineWidth: 1))
                    }
                }
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { PickyHubSettingsRowDivider() }
        .accessibilityElement(children: .combine)
    }
}
