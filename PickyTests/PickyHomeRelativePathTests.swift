//
//  PickyHomeRelativePathTests.swift
//  PickyTests
//

import Testing
@testable import Picky

struct PickyHomeRelativePathTests {
    private let home = "/Users/alice"

    @Test func theHomeFolderItselfIsATilde() {
        #expect(PickyHomeRelativePath.abbreviate("/Users/alice", homeDirectory: home) == "~")
    }

    @Test func aPathUnderTheHomeFolderKeepsItsTail() {
        #expect(PickyHomeRelativePath.abbreviate("/Users/alice/Documents/picky", homeDirectory: home) == "~/Documents/picky")
    }

    @Test func aSiblingThatOnlySharesTheNamePrefixIsLeftAlone() {
        #expect(PickyHomeRelativePath.abbreviate("/Users/alice2/work", homeDirectory: home) == "/Users/alice2/work")
    }

    @Test func aPathOutsideTheHomeFolderComesBackUnchanged() {
        #expect(PickyHomeRelativePath.abbreviate("/opt/tools", homeDirectory: home) == "/opt/tools")
    }

    @Test func aPathThatStandardizesIntoTheHomeFolderIsAbbreviated() {
        #expect(PickyHomeRelativePath.abbreviate("/Users/alice/Documents/../Desktop", homeDirectory: home) == "~/Desktop")
        #expect(PickyHomeRelativePath.abbreviate("/Users/bob/../alice", homeDirectory: home) == "~")
    }
}
