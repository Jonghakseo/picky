//
//  PickyGithubActivityReference.swift
//  Picky
//
//  What a pull request hand-off carried, as the Host records it on the user message that delivers it
//  (`githubActivity`, agentd/src/protocol-github-activity.ts). The message's `text` is the instruction the
//  model reads, in English; the conversation draws this reference instead. Counts only: no reviewer text.
//

import Foundation

nonisolated struct PickyGithubActivityReference: Codable, Equatable, Sendable {
    /// Who handed it over: the person pressing "피클에게 맡기기", or the Host through auto-management.
    enum Trigger: String, Codable, Equatable, Sendable {
        case user, autoManage
    }

    struct CIFailure: Codable, Equatable, Sendable {
        var job: String? = nil
    }

    let repo: String
    let number: Int
    let url: String
    let trigger: Trigger
    var reviews: Int? = nil
    var comments: Int? = nil
    var ciFailed: CIFailure? = nil
    /// Who approved since the last hand-off (auto-management only).
    var approvedBy: [String]? = nil
    /// Every CI job of the head passed (auto-management only).
    var ciPassed: Bool? = nil
    /// The head conflicts with the base branch (auto-management only).
    var conflict: Bool? = nil
}

nonisolated extension PickyGithubActivityReference {
    private enum CodingKeys: String, CodingKey {
        case repo, number, url, trigger, reviews, comments, ciFailed, approvedBy, ciPassed, conflict
    }

    /// A trigger a newer Host adds reads as a hand-off by the user; the line still names the PR and the counts.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        repo = try container.decode(String.self, forKey: .repo)
        number = try container.decode(Int.self, forKey: .number)
        url = try container.decode(String.self, forKey: .url)
        trigger = (try? container.decode(Trigger.self, forKey: .trigger)) ?? .user
        reviews = try container.decodeIfPresent(Int.self, forKey: .reviews)
        comments = try container.decodeIfPresent(Int.self, forKey: .comments)
        ciFailed = try container.decodeIfPresent(CIFailure.self, forKey: .ciFailed)
        approvedBy = try container.decodeIfPresent([String].self, forKey: .approvedBy)
        ciPassed = try container.decodeIfPresent(Bool.self, forKey: .ciPassed)
        conflict = try container.decodeIfPresent(Bool.self, forKey: .conflict)
    }
}
