//
//  PickyHubSettingsCard.swift
//  Picky
//
//  Shared rows and cards for every Hub settings page. One row grammar:
//  title and explanation on the left, the control on the right, with the
//  control dropping below the labels on a narrow column or large text.
//

import SwiftUI

enum PickyHubSettingsLayout {
    /// Badges read as a balanced directory (4 + 4) instead of leaving an orphan on wide layouts.
    static let maximumBadgesPerRow = 4
    /// Bounds native popup menus without changing the width of other row controls.
    static let nativeMenuWidth: CGFloat = 180
    static let stackedRowMinimumWidth: CGFloat = 560
    /// A row that holds a model menu next to its reasoning menu.
    static let pairedControlWidth: CGFloat = 360
    static let modelMenuWidth: CGFloat = 220
    static let reasoningMenuWidth: CGFloat = 136
    /// NSPopUpButton draws its bezel this far outside its frame. Insetting
    /// the menu by the same amount lines its edge up with switches, buttons,
    /// and fields in the same column.
    static let nativeMenuBezelOutset: CGFloat = 4

    static func stacksRows(contentWidth: CGFloat, fontScale: CGFloat) -> Bool {
        contentWidth < stackedRowMinimumWidth * fontScale
    }
}

extension View {
    /// Fixed-width native menu whose drawn bezel, not its frame, has `width`.
    func pickyHubSettingsMenuWidth(_ width: CGFloat = PickyHubSettingsLayout.nativeMenuWidth) -> some View {
        let outset = PickyHubSettingsLayout.nativeMenuBezelOutset
        return frame(width: width - outset * 2)
            .padding(.horizontal, outset)
    }
}

/// A list card. With a title it opens with a heading block, so each card
/// reads as one block of related settings.
struct PickyHubSettingsCard<Content: View>: View {
    let title: Text?
    let summary: Text?
    @ViewBuilder let content: () -> Content

    init(_ title: LocalizedStringKey? = nil, summary: LocalizedStringKey? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.title = title.map { Text($0) }
        self.summary = summary.map { Text($0) }
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let title {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    title
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    if let summary {
                        summary
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                .padding(.top, PickyHubTheme.Spacing.field)
                .padding(.bottom, PickyHubTheme.Spacing.related)
                .overlay(alignment: .bottom) { PickyHubSettingsRowDivider() }
            }
            content()
        }
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }
}

/// Untitled list card, kept for pages that already group rows by heading.
struct PickyHubSettingsList<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        PickyHubSettingsCard(content: content)
    }
}

struct PickyHubSettingsRowDivider: View {
    var body: some View {
        Divider().overlay(PickyHubTheme.Colors.borderSoft)
    }
}

struct PickyHubSettingsRow<Control: View>: View {
    let title: Text
    let detail: Text?
    var controlMaxWidth: CGFloat
    var showsDivider: Bool
    @ViewBuilder let control: () -> Control
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    init(
        title: LocalizedStringKey,
        detail: LocalizedStringKey? = nil,
        controlMaxWidth: CGFloat = PickyHubTheme.Control.maximumFieldWidth,
        showsDivider: Bool = true,
        @ViewBuilder control: @escaping () -> Control
    ) {
        self.init(
            titleText: Text(title),
            detailText: detail.map { Text($0) },
            controlMaxWidth: controlMaxWidth,
            showsDivider: showsDivider,
            control: control
        )
    }

    init(
        titleText: Text,
        detailText: Text? = nil,
        controlMaxWidth: CGFloat = PickyHubTheme.Control.maximumFieldWidth,
        showsDivider: Bool = true,
        @ViewBuilder control: @escaping () -> Control
    ) {
        title = titleText
        detail = detailText
        self.controlMaxWidth = controlMaxWidth
        self.showsDivider = showsDivider
        self.control = control
    }

    var body: some View {
        Group {
            if PickyHubSettingsLayout.stacksRows(contentWidth: contentWidth, fontScale: fontScale) {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    labels
                    control()
                        .frame(maxWidth: controlMaxWidth, alignment: .leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
                    labels
                    Spacer(minLength: PickyHubTheme.Spacing.related)
                    control()
                        .frame(minWidth: controlMaxWidth / 2, maxWidth: controlMaxWidth, alignment: .trailing)
                }
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .overlay(alignment: .bottom) {
            if showsDivider { PickyHubSettingsRowDivider() }
        }
    }

    private var labels: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            title
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            if let detail {
                detail
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
        }
    }
}

/// Content that belongs to the row above it but does not fit a control slot:
/// provider credentials, a list, an inline suggestion. Full card width.
struct PickyHubSettingsRowContent<Content: View>: View {
    var showsDivider = true
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .overlay(alignment: .bottom) {
            if showsDivider { PickyHubSettingsRowDivider() }
        }
    }
}

/// Heading for one part of a card, such as the Task levels inside the model card.
struct PickyHubSettingsSubheading<Trailing: View>: View {
    let title: LocalizedStringKey
    var summary: LocalizedStringKey?
    @ViewBuilder let trailing: () -> Trailing

    init(_ title: LocalizedStringKey, summary: LocalizedStringKey? = nil, @ViewBuilder trailing: @escaping () -> Trailing) {
        self.title = title
        self.summary = summary
        self.trailing = trailing
    }

    var body: some View {
        HStack(alignment: .lastTextBaseline, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                Text(title)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .accessibilityAddTraits(.isHeader)
                if let summary {
                    Text(summary)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            trailing()
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.top, PickyHubTheme.Spacing.field)
        .padding(.bottom, DS.Spacing.space1)
    }
}

extension PickyHubSettingsSubheading where Trailing == EmptyView {
    init(_ title: LocalizedStringKey, summary: LocalizedStringKey? = nil) {
        self.init(title, summary: summary) { EmptyView() }
    }
}

/// Collapsed explanation at the bottom of a card or under a row.
struct PickyHubSettingsDetails: View {
    var title: Text = Text("settings.mainAgent.details")
    let details: [LocalizedStringKey]
    var showsDivider = false
    @State private var isExpanded = false

    var body: some View {
        PickyHubSettingsDisclosureRow(title: title, isExpanded: $isExpanded, showsDivider: showsDivider) {
            VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                ForEach(Array(details.enumerated()), id: \.offset) { _, detail in
                    Text(detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .lineSpacing(DS.Spacing.space1)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .pickyHubSelectableText()
                }
            }
        }
    }
}

/// A disclosure that lives inside a card, aligned with its rows.
struct PickyHubSettingsDisclosureRow<Content: View>: View {
    let title: Text
    @Binding var isExpanded: Bool
    var showsDivider = false
    var onExpandedContentAppear: () -> Void = {}
    @ViewBuilder let content: () -> Content

    var body: some View {
        DisclosureGroup(isExpanded: $isExpanded) {
            content()
                .padding(.bottom, DS.Spacing.space2)
                .onAppear(perform: onExpandedContentAppear)
        } label: {
            title
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
        }
        .disclosureGroupStyle(PickySettingsDisclosureStyle())
        .tint(PickyHubTheme.Colors.action)
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, DS.Spacing.space1)
        .overlay(alignment: .bottom) {
            if showsDivider { PickyHubSettingsRowDivider() }
        }
    }
}

/// Short state text placed before a row's action, such as "Not connected".
struct PickyHubSettingsStatusText: View {
    let text: Text
    var tone: Color = PickyHubTheme.Colors.textSecondary

    var body: some View {
        text
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(tone)
            .lineLimit(1)
            .fixedSize()
    }
}

/// Explanation that sits inside a card below its rows.
struct PickyHubSettingsCardNote: View {
    let text: LocalizedStringKey
    var tone: Color = PickyHubTheme.Colors.textSecondary

    var body: some View {
        Text(text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(tone)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubSelectableText()
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
    }
}
