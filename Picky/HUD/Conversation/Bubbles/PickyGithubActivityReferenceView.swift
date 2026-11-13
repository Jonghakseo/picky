//
//  PickyGithubActivityReferenceView.swift
//  Picky
//
//  A pull request hand-off, drawn in place of the English instruction the Pickle received: one quiet line
//  (pull request icon, what was handed over, the counts). The instruction stays unchanged for the model.
//  A click opens the pull request on GitHub, https only. It is a reference, not a primary action, so it
//  never takes Action Blue, like `PickyInboxItemReferenceView`.
//

import SwiftUI

/// The words and the link of that line, apart from the view so a test reads them without drawing anything.
enum PickyGithubActivityReferencePresentation {
    /// "PR #6296 새 활동을 피클에게 맡겼어요 · 리뷰 2개 · CI 실패"
    static func sentence(for reference: PickyGithubActivityReference) -> String {
        let key = reference.trigger == .autoManage ? "hud.githubActivity.handedByAutoManage" : "hud.githubActivity.handedByUser"
        var parts = [L10n.t(key, String(reference.number))]
        if let reviews = reference.reviews, reviews > 0 { parts.append(L10n.t("hud.github.pr.event.count.reviews", Int64(reviews))) }
        if let comments = reference.comments, comments > 0 { parts.append(L10n.t("hud.github.pr.event.count.comments", Int64(comments))) }
        if reference.ciFailed != nil { parts.append(L10n.t("hud.githubActivity.ciFailed")) }
        if let approvers = reference.approvedBy, !approvers.isEmpty {
            parts.append(L10n.t("hud.githubActivity.approvedBy", approvers.map { "@\($0)" }.joined(separator: ", ")))
        }
        if reference.ciPassed == true { parts.append(L10n.t("hud.githubActivity.ciPassed")) }
        if reference.conflict == true { parts.append(L10n.t("hud.githubActivity.conflict")) }
        return parts.joined(separator: " · ")
    }

    /// The pull request's page, or nil when the address is not an https GitHub page.
    static func openableURL(for reference: PickyGithubActivityReference) -> URL? {
        guard let url = URL(string: reference.url), PickyGithubLinkPolicy.allows(url, as: .githubPage) else { return nil }
        return url
    }
}

struct PickyGithubActivityReferenceView: View {
    let reference: PickyGithubActivityReference
    var onOpen: (URL) -> Void = { url in
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        NSWorkspace.shared.open(url)
    }

    @State private var isHovered = false

    var body: some View {
        let sentence = PickyGithubActivityReferencePresentation.sentence(for: reference)
        let url = PickyGithubActivityReferencePresentation.openableURL(for: reference)
        Button {
            if let url { onOpen(url) }
        } label: {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: "arrow.triangle.pull")
                    .font(font)
                Text(verbatim: sentence)
                    .font(font)
                    .underline(isHovered && url != nil)
                    .lineLimit(2)
                    .multilineTextAlignment(.trailing)
            }
            .foregroundColor(isHovered && url != nil ? DS.Colors.textSecondary : DS.Colors.textTertiary)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(url == nil)
        .onHover { isHovered = $0 }
        .help(url == nil ? "" : L10n.t("hud.github.pr.footer.openOnGitHub"))
        .accessibilityLabel(sentence)
    }

    private var font: Font {
        .system(size: PickyHUDTypography.Size.status, weight: .regular)
    }
}
