//
//  PickyUnifiedDiffParserTests.swift
//  PickyTests
//
//  The review window shows exactly what `git diff` reports: paths, statuses,
//  and the old/new line numbers comments anchor to.
//

import Foundation
import Testing
@testable import Picky

struct PickyUnifiedDiffParserTests {
    @Test func modifiedFileKeepsOldAndNewLineNumbersAcrossHunks() throws {
        let patch = """
        diff --git a/Sources/App.swift b/Sources/App.swift
        index 1111111..2222222 100644
        --- a/Sources/App.swift
        +++ b/Sources/App.swift
        @@ -10,3 +10,4 @@ struct App {
             let a = 1
        -    let b = 2
        +    let b = 3
        +    let c = 4
             let d = 5
        @@ -40,2 +41,2 @@ func run() {
        -    print("old")
        +    print("new")
             return
        """

        let files = PickyUnifiedDiffParser.parse(patch)

        let file = try #require(files.first)
        #expect(files.count == 1)
        #expect(file.path == "Sources/App.swift")
        #expect(file.status == .modified)
        #expect(file.additions == 3)
        #expect(file.deletions == 2)
        #expect(file.hunks.count == 2)
        let first = file.hunks[0].lines
        #expect(first.map(\.kind) == [.context, .deletion, .addition, .addition, .context])
        #expect(first[1].oldNumber == 11 && first[1].newNumber == 0)
        #expect(first[3].newNumber == 12 && first[3].oldNumber == 0)
        #expect(first[4].oldNumber == 12 && first[4].newNumber == 13)
        let second = file.hunks[1].lines
        #expect(second[0].oldNumber == 40)
        #expect(second[1].newNumber == 41)
        #expect(second[2].oldNumber == 41 && second[2].newNumber == 42)
    }

    @Test func removedLineThatLooksLikeAFileHeaderStaysHunkContent() throws {
        // Removing the SQL comment `-- note` renders as `--- note`.
        let patch = """
        diff --git a/query.sql b/query.sql
        --- a/query.sql
        +++ b/query.sql
        @@ -1,3 +1,3 @@
         select 1;
        --- note
        ++++ plus
         select 2;
        """

        let file = try #require(PickyUnifiedDiffParser.parse(patch).first)

        #expect(file.path == "query.sql")
        #expect(file.hunks.first?.lines.map(\.text) == ["select 1;", "-- note", "+++ plus", "select 2;"])
        #expect(file.additions == 1)
        #expect(file.deletions == 1)
    }

    @Test func addedDeletedRenamedAndBinaryFilesKeepTheirStatusAndPath() {
        let patch = """
        diff --git a/new.txt b/new.txt
        new file mode 100644
        index 0000000..1111111
        --- /dev/null
        +++ b/new.txt
        @@ -0,0 +1,2 @@
        +one
        +two
        diff --git a/gone.txt b/gone.txt
        deleted file mode 100644
        index 1111111..0000000
        --- a/gone.txt
        +++ /dev/null
        @@ -1 +0,0 @@
        -bye
        diff --git a/old/name.swift b/new/name.swift
        similarity index 90%
        rename from old/name.swift
        rename to new/name.swift
        index 1111111..2222222 100644
        --- a/old/name.swift
        +++ b/new/name.swift
        @@ -1 +1 @@
        -let x = 1
        +let x = 2
        diff --git a/logo.png b/logo.png
        index 1111111..2222222 100644
        Binary files a/logo.png and b/logo.png differ
        """

        let files = PickyUnifiedDiffParser.parse(patch)

        #expect(files.map(\.path) == ["new.txt", "gone.txt", "new/name.swift", "logo.png"])
        #expect(files.map(\.status) == [.added, .deleted, .renamed, .modified])
        #expect(files[0].hunks.first?.lines.map(\.newNumber) == [1, 2])
        #expect(files[1].hunks.first?.lines.first?.oldNumber == 1)
        #expect(files[2].previousPath == "old/name.swift")
        #expect(files[3].isBinary)
        #expect(files[3].hunks.isEmpty)
    }

    @Test func pathsWithSpacesQuotesAndUnicodeAreDecoded() {
        let patch = """
        diff --git a/docs/read me.md b/docs/read me.md
        --- a/docs/read me.md\t
        +++ b/docs/read me.md\t
        @@ -1 +1 @@
        -a
        +b
        diff --git "a/tab\\there.txt" "b/tab\\there.txt"
        --- "a/tab\\there.txt"
        +++ "b/tab\\there.txt"
        @@ -1 +1 @@
        -a
        +b
        diff --git "a/\\355\\225\\234.txt" "b/\\355\\225\\234.txt"
        Binary files "a/\\355\\225\\234.txt" and "b/\\355\\225\\234.txt" differ
        """

        let files = PickyUnifiedDiffParser.parse(patch)

        #expect(files.map(\.path) == ["docs/read me.md", "tab\there.txt", "한.txt"])
    }

    @Test func noNewlineMarkerIsNotALine() throws {
        let patch = """
        diff --git a/a.txt b/a.txt
        --- a/a.txt
        +++ b/a.txt
        @@ -1 +1 @@
        -old
        \\ No newline at end of file
        +new
        \\ No newline at end of file
        """

        let file = try #require(PickyUnifiedDiffParser.parse(patch).first)

        #expect(file.hunks.first?.lines.map(\.text) == ["old", "new"])
    }

    @Test func untrackedFileBecomesAnAdditionCountedLikeTheHUDChip() throws {
        let diff = PickyUnifiedDiffParser.addedFileDiff(path: "notes.md", text: "one\r\ntwo\nthree", isTruncated: false)

        // The chip counts a final line without a newline as a line.
        #expect(diff.additions == 3)
        #expect(diff.status == .added)
        let lines = try #require(diff.hunks.first?.lines)
        #expect(lines.map(\.text) == ["one", "two", "three"])
        #expect(lines.map(\.newNumber) == [1, 2, 3])
        #expect(PickyUnifiedDiffParser.addedFileDiff(path: "empty", text: "", isTruncated: false).hunks.isEmpty)
    }
}
