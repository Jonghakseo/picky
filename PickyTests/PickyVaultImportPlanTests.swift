//
//  PickyVaultImportPlanTests.swift
//  PickyTests
//
//  What an import does with the logins a source gave (docs/vault-implementation.md 11.3): the four groups, the rule that a site and
//  a username is one login, and how new items are named. The Keychain's answer to "is this the password you hold?" is a closure the
//  test supplies.
//

import Foundation
import Testing
@testable import Picky

struct PickyVaultImportPlanTests {
    private func login(_ url: String, _ username: String = "me", _ password: String = "pw", name: String? = nil, recency: Int64 = 0) -> PickyVaultImportCandidate {
        PickyVaultImportCandidate(url: url, username: username, password: password, name: name, recency: recency)
    }

    private func item(_ id: String, name: String, hosts: [String], username: String, kind: PickyVaultKind = .login) -> PickyVaultItem {
        PickyVaultItem(id: id, name: name, kind: kind, target: PickyVaultTarget(hosts: hosts, username: username), createdAt: Date(timeIntervalSince1970: 0))
    }

    private func plan(_ candidates: [PickyVaultImportCandidate], existing: [PickyVaultItem] = [], keeping passwords: [String: String] = [:]) -> PickyVaultImportPlan {
        PickyVaultImportPlan.make(candidates: candidates, existing: existing) { item, password in passwords[item.id] == password }
    }

    @Test func eachLoginLandsInOneOfTheFourGroups() {
        let existing = [
            item("same", name: "GitHub", hosts: ["github.com"], username: "me"),
            item("changed", name: "GitLab", hosts: ["gitlab.com"], username: "me"),
        ]
        let result = plan(
            [
                login("https://github.com/login", "me", "same-pw"),
                login("https://gitlab.com/users/sign_in", "me", "newer-pw"),
                login("https://new.example/", "me", "pw"),
                login("http://insecure.example/", "me", "pw"),
                login("https://empty.example/", "me", ""),
            ],
            existing: existing,
            keeping: ["same": "same-pw", "changed": "older-pw"]
        )

        #expect(result.read == 5)
        #expect(result.unchanged.map(\.host) == ["github.com"])
        #expect(result.updates.map(\.itemID) == ["changed"])
        #expect(result.updates.first?.password == "newer-pw")
        #expect(result.new.map(\.host) == ["new.example"])
        #expect(result.skipped.map(\.reason) == [.notHTTPS, .emptyPassword])
        #expect(!result.isEmpty)
    }

    @Test func aLoginIsTheSameOnlyForTheSameHostAndTheSameUsernameLetterForLetter() {
        let existing = [item("a", name: "Google", hosts: ["google.com"], username: "Me@Example.com")]
        let result = plan(
            [
                // A subdomain is a different host entry, a different case of the username is a different username.
                login("https://accounts.google.com/", "Me@Example.com"),
                login("https://google.com/", "me@example.com"),
                login("https://google.com/", "Me@Example.com", "pw"),
            ],
            existing: existing,
            keeping: ["a": "pw"]
        )

        #expect(result.new.count == 2)
        #expect(result.unchanged.count == 1)
    }

    @Test func aTokenItemIsNotALoginEvenWithTheSameHost() {
        let token = PickyVaultItem(id: "t", name: "API", kind: .token, target: PickyVaultTarget(hosts: ["github.com"], header: "Authorization", prefix: ""), createdAt: Date(timeIntervalSince1970: 0))
        let result = plan([login("https://github.com/")], existing: [token])

        #expect(result.new.count == 1 && result.updates.isEmpty && result.unchanged.isEmpty)
    }

    @Test func addressesVaultCannotKeepAreSkippedWithTheirReason() {
        let long = String(repeating: "x", count: PickyVaultImportPlan.maxPasswordLength + 1)
        let result = plan([
            login("android://hash@com.example.app/", "me"),
            login("http://plain.example/"),
            login("https://192.168.0.1/admin"),
            login("https://intranet/"),
            login("https://host.example:8443/"),
            login("https://user@host.example/"),
            login("https://big.example/", "me", long),
            login("https://names.example/", String(repeating: "u", count: 201)),
            login("https://control.example/", "bad\u{07}name"),
            login(""),
        ])

        #expect(result.new.isEmpty)
        #expect(result.skipped.map(\.reason) == [.notHTTPS, .notHTTPS, .invalidHost, .invalidHost, .invalidHost, .invalidHost, .passwordTooLong, .usernameTooLong, .usernameInvalid, .invalidHost])
        // A skipped login names its site and username, never the password.
        #expect(result.skipped[0].site == "android://hash@com.example.app/" && result.skipped[0].username == "me")
    }

    @Test func theHostIsLowercasedAndAnAddressWithoutASchemeIsReadAsAnHttpsSite() {
        let result = plan([
            login("https://Accounts.Example.COM./signin?next=/x#top"),
            login("login.bare.example", "me"),
            login("HTTPS://UPPER.example/"),
        ])

        #expect(result.new.map(\.host) == ["accounts.example.com", "login.bare.example", "upper.example"])
    }

    @Test func loginsOfOneSiteAndUsernameInOneBatchBecomeTheMostRecentOne() {
        let result = plan([
            login("https://dup.example/a", "me", "older", recency: 10),
            login("https://dup.example/b", "me", "newest", recency: 30),
            login("https://dup.example/c", "me", "middle", recency: 20),
            login("https://tie.example/", "me", "first", recency: 5),
            login("https://tie.example/", "me", "second", recency: 5),
        ])

        #expect(result.new.map(\.host) == ["dup.example", "tie.example"])
        #expect(result.new.map(\.password) == ["newest", "second"])
        #expect(result.merged == 3)
    }

    @Test func severalLinesOfOneKeptItemAreOneEntryInThePlan() {
        let both = item("both", name: "Both sites", hosts: ["a.example.com", "b.example.com"], username: "me")
        let sites = [
            login("https://a.example.com/", "me", "a-pw", recency: 10),
            login("https://b.example.com/", "me", "b-pw", recency: 20),
        ]

        // Neither line is the password Vault holds: one update, with the line used most recently.
        let differs = plan(sites, existing: [both], keeping: ["both": "held-pw"])
        #expect(differs.updates.map(\.itemID) == ["both"])
        #expect(differs.updates.map(\.password) == ["b-pw"])
        #expect(differs.unchanged.isEmpty)
        #expect(differs.merged == 1)

        // One line is the password Vault holds: the item is left alone, not overwritten by the other line.
        let holds = plan(sites, existing: [both], keeping: ["both": "a-pw"])
        #expect(holds.updates.isEmpty)
        #expect(holds.unchanged.map(\.host) == ["a.example.com"])
        #expect(holds.merged == 1)

        // At a tie the later line in the source wins.
        let tie = plan([login("https://a.example.com/", "me", "first", recency: 5), login("https://b.example.com/", "me", "second", recency: 5)], existing: [both], keeping: ["both": "held-pw"])
        #expect(tie.updates.map(\.password) == ["second"])

        for result in [differs, holds, tie] {
            #expect(result.new.count + result.updates.count + result.unchanged.count + result.skipped.count + result.merged == result.read)
        }
    }

    @Test func aNewItemIsNamedByTheFileOrTheHostAndNeverTakesANameThatIsTaken() {
        let existing = [item("e", name: "Github.com", hosts: ["other.example"], username: "x")]
        let result = plan([
            login("https://github.com/", "me"),
            login("https://github.com/", "work"),
            login("https://github.com/", "", "pw-3"),
            login("https://named.example/", "me", name: "  My Site  "),
            login("https://x.example/", "me", name: "My site"),
        ], existing: existing)

        // The host collides with an existing name (compared without case), so the username joins it.
        #expect(result.new[0].name == "github.com (me)")
        #expect(result.new[1].name == "github.com (work)")
        // No username to tell it apart: a number.
        #expect(result.new[2].name == "github.com 2")
        #expect(result.new[3].name == "My Site")
        // The same name from the file in the same batch (compared without case).
        #expect(result.new[4].name == "x.example (me)")
        let keys = result.new.map { PickyVaultImportNaming.key($0.name) }
        #expect(Set(keys).count == keys.count)
    }

    @Test func aNameWhoseHostAndUsernameAreTakenTooCountsUp() {
        let existing = [
            item("1", name: "site.example", hosts: ["a.example"], username: "x"),
            item("2", name: "site.example (me)", hosts: ["b.example"], username: "x"),
        ]
        let result = plan([login("https://site.example/", "me")], existing: existing)

        #expect(result.new.map(\.name) == ["site.example (me) 2"])
    }

    @Test func aLongNameIsCutToEightyCharactersAndStaysUnique() {
        let long = String(repeating: "n", count: 120)
        let result = plan([
            login("https://a.example/", "me", name: long),
            login("https://b.example/", "me", name: long),
            login("https://c.example/", "", name: long),
        ])

        #expect(result.new.allSatisfy { $0.name.count <= PickyVaultFormPolicy.maxNameLength })
        #expect(Set(result.new.map { PickyVaultImportNaming.key($0.name) }).count == 3)
    }

    @Test func aPlanNeverPrintsAPassword() {
        let result = plan([login("https://new.example/", "me", "plan-secret-fixture")])

        #expect(!"\(result.new[0])".contains("plan-secret-fixture"))
        #expect(!String(reflecting: result.new[0]).contains("plan-secret-fixture"))
        #expect(result.new[0].password == "plan-secret-fixture")

        let changed = plan(
            [login("https://gitlab.com/users/sign_in", "me", "update-secret-fixture")],
            existing: [item("changed", name: "GitLab", hosts: ["gitlab.com"], username: "me")],
            keeping: ["changed": "older-pw"]
        )
        #expect(changed.updates.count == 1)
        #expect(!"\(changed.updates[0])".contains("update-secret-fixture"))
        #expect(!String(reflecting: changed.updates[0]).contains("update-secret-fixture"))
    }
}
