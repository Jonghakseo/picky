import AppKit
import SwiftUI

nonisolated struct PickySkillComparison: Sendable {
    struct Line: Sendable {
        let mark: String
        let text: String
    }
    struct FileChange: Sendable {
        let path: String
        let lines: [Line]?
    }
    let changes: [FileChange]
    let canOpen: Bool

    init?(_ revision: PickySkillInstaller.Revision) {
        guard let current = PickySkillInstaller.files(in: revision.installed, fileManager: .default),
              let new = PickySkillInstaller.files(in: revision.bundled, fileManager: .default) else { return nil }
        let before = Dictionary(uniqueKeysWithValues: current.map { ($0.relPath, $0.data) })
        let after = Dictionary(uniqueKeysWithValues: new.map { ($0.relPath, $0.data) })
        canOpen = before["SKILL.md"] != nil
        changes = Set(before.keys).union(after.keys).sorted().compactMap { path in
            guard before[path] != after[path] else { return nil }
            return FileChange(path: path, lines: Self.diff(before[path], after[path]))
        }
    }

    // Limit work on arbitrary local assets. Never present an omitted file as unchanged.
    private static func diff(_ old: Data?, _ new: Data?) -> [Line]? {
        func lines(_ data: Data?) -> [String]? {
            guard let data else { return [] }
            guard data.count <= 256 * 1024, !data.contains(0), let text = String(data: data, encoding: .utf8) else { return nil }
            return text.components(separatedBy: "\n")
        }
        guard let a = lines(old), let b = lines(new), a.count + b.count <= 4000 else { return nil }
        var removed = Set<Int>(), inserted = Set<Int>()
        for change in b.difference(from: a) {
            switch change {
            case .remove(let index, _, _): removed.insert(index)
            case .insert(let index, _, _): inserted.insert(index)
            }
        }
        guard !removed.isEmpty || !inserted.isEmpty else { return nil }
        var result: [Line] = [], i = 0, j = 0
        while i < a.count || j < b.count {
            if removed.contains(i) { result.append(Line(mark: "−", text: a[i])); i += 1 }
            else if inserted.contains(j) { result.append(Line(mark: "+", text: b[j])); j += 1 }
            else { result.append(Line(mark: " ", text: a[i])); i += 1; j += 1 }
        }
        var context = Set<Int>()
        for index in result.indices where result[index].mark != " " { context.formUnion((index - 2)...(index + 2)) }
        return result.indices.compactMap { index in
            if context.contains(index) { return result[index] }
            return index == 0 || context.contains(index - 1) ? Line(mark: "…", text: "") : nil
        }
    }
}

struct PickySkillComparisonView: View {
    typealias Theme = PickyHubTheme
    let revision: PickySkillInstaller.Revision
    @State private var comparison: PickySkillComparison?
    @State private var loaded = false
    @State private var openFailed = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.field) {
            Divider()
            if let comparison {
                ViewThatFits(in: .horizontal) {
                    HStack { fileButton; Spacer(); legend }
                    VStack(alignment: .leading, spacing: Theme.Spacing.related) { fileButton; legend }
                }
                if openFailed { PickyHubInlineStatus(tone: .error, message: L10n.t("hub.skills.openFailed")) }
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(comparison.changes, id: \.path) { change in
                            if comparison.changes.count > 1 || change.path != "SKILL.md" {
                                Text(verbatim: change.path).pickyFont(size: Theme.Typography.body, weight: .semibold)
                                    .padding(.vertical, Theme.Spacing.related)
                            }
                            if let lines = change.lines {
                                ForEach(lines.indices, id: \.self) { index in line(lines[index]) }
                            } else { unavailable }
                        }
                    }
                }
                .frame(maxHeight: 260)
                .scrollBounceBehavior(.basedOnSize)
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.nav))
            } else if loaded { unavailable }
            else { ProgressView().controlSize(.small) }
        }
        .task(id: revision.fingerprint) {
            loaded = false
            comparison = nil
            let result = await Task.detached(priority: .userInitiated) { [revision] in PickySkillComparison(revision) }.value
            guard !Task.isCancelled else { return }
            comparison = result
            loaded = true
        }
    }

    private var unavailable: some View {
        Text("hub.skills.unavailable").pickyFont(size: Theme.Typography.bodySmall, weight: .regular)
            .foregroundColor(Theme.Colors.textSecondary)
    }

    private var fileButton: some View {
        PickyHubButton(title: "hub.skills.open", role: .secondary, systemImage: "arrow.up.forward.square",
                       isEnabled: comparison?.canOpen == true) {
            let file = revision.installed.appendingPathComponent("SKILL.md")
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects,
                  (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { openFailed = true; return }
            openFailed = !NSWorkspace.shared.open(file)
        }.fixedSize().help(Text("hub.skills.openHelp"))
    }

    private var legend: some View {
        HStack(spacing: Theme.Spacing.related) {
            Text("hub.skills.current").foregroundColor(Theme.Colors.danger)
            Text("hub.skills.new").foregroundColor(Theme.Colors.success)
        }.pickyFont(size: Theme.Typography.bodySmall, weight: .medium).fixedSize()
    }

    private func line(_ row: PickySkillComparison.Line) -> some View {
        let added = row.mark == "+", removed = row.mark == "−"
        return HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.related) {
            Text(verbatim: row.mark).frame(width: 16)
                .foregroundColor(added ? Theme.Colors.success : removed ? Theme.Colors.danger : Theme.Colors.textSecondary)
            Text(verbatim: row.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
        .pickyFont(size: Theme.Typography.bodySmall, weight: .regular, design: .monospaced)
        .padding(.vertical, DS.Spacing.space1).padding(.horizontal, Theme.Spacing.field)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(added ? Theme.Colors.successBackground : removed ? Theme.Colors.dangerTint : Theme.Colors.canvas)
    }
}
