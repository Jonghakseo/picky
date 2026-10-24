//
//  PickyReviewHostLoaderTests.swift
//  PickyTests
//
//  The review window reads through the Host. The 10 second change check is the part that is not a plain read: it
//  compares fingerprints instead of documents, and only for answers this loader returned itself and the window still
//  shows. What the window can rely on: no change reported while nothing changed, a change reported when the Host's
//  fingerprint moved, and the old compare-by-value check when there is nothing to trust.
//

import Foundation
import Testing
@testable import Picky

struct PickyReviewHostLoaderTests {
    // MARK: - A Host that answers from a table

    private final class FakeHost: PickyRepositoryQuerying, @unchecked Sendable {
        struct Call: Equatable {
            let kind: String
            let fingerprintOnly: Bool
        }

        private let lock = NSLock()
        private var documents: [String: String] = [:]
        private var fingerprints: [String: String] = [:]
        private var calls: [Call] = []
        private var asked: [(cwd: String, query: PickyRepositoryQuery)] = []
        private var failure: Error?

        func set(_ kind: String, document: String, fingerprint: String) {
            lock.lock(); defer { lock.unlock() }
            documents[kind] = document
            fingerprints[kind] = fingerprint
        }

        func setFingerprint(_ kind: String, _ fingerprint: String) {
            lock.lock(); defer { lock.unlock() }
            fingerprints[kind] = fingerprint
        }

        func fail(with error: Error?) {
            lock.lock(); defer { lock.unlock() }
            failure = error
        }

        var recordedCalls: [Call] {
            lock.lock(); defer { lock.unlock() }
            return calls
        }

        /// Every question with the folder it named, in the order asked.
        var recordedQuestions: [(cwd: String, query: PickyRepositoryQuery)] {
            lock.lock(); defer { lock.unlock() }
            return asked
        }

        func forgetCalls() {
            lock.lock(); defer { lock.unlock() }
            calls = []
        }

        func answer(cwd: String, query: PickyRepositoryQuery, fingerprintOnly: Bool, timeout: Duration) async throws -> PickyRepositoryRawAnswer {
            lock.lock(); defer { lock.unlock() }
            calls.append(Call(kind: query.kindName, fingerprintOnly: fingerprintOnly))
            asked.append((cwd, query))
            if let failure { throw failure }
            guard let document = documents[query.kindName], let fingerprint = fingerprints[query.kindName] else {
                return PickyRepositoryRawAnswer(parts: [#"{"kind":"\#(query.kindName)","error":{"code":"gitFailed"}}"#], fingerprint: "none")
            }
            return PickyRepositoryRawAnswer(parts: [fingerprintOnly ? "" : document], fingerprint: fingerprint)
        }
    }

    private struct HostDown: Error {}

    private static let folder = "/Users/example/work"

    private static func diffDocument(line: String = "y") -> String {
        #"{"kind":"diff","oldSideCommit":"abc","files":[{"path":"a.txt","status":"modified","isBinary":false,"isTruncated":false,"isUnreadable":false,"#
            + #""hunks":[{"header":"@@ -1 +1 @@","oldStart":1,"newStart":1,"lines":["-x","+\#(line)"]}],"additions":1,"deletions":1}]}"#
    }

    private static let probeDocument = #"{"kind":"probe","root":"/Users/example/work","isGitRepository":true,"branchName":"main","baseRef":"origin/main","baseCommit":"abc"}"#
    private static let filesDocument = #"{"kind":"files","paths":["a.txt","b.txt"],"isTruncated":false}"#
    private static let fileDocument = #"{"kind":"file","state":"text","lines":["y"],"isTruncated":false}"#

    private func host() -> FakeHost {
        let host = FakeHost()
        host.set("probe", document: Self.probeDocument, fingerprint: "p1")
        host.set("diff", document: Self.diffDocument(), fingerprint: "d1")
        host.set("files", document: Self.filesDocument, fingerprint: "f1")
        host.set("file", document: Self.fileDocument, fingerprint: "c1")
        host.set("commitHashes", document: #"{"kind":"commitHashes","hashes":["h1"]}"#, fingerprint: "k1")
        return host
    }

    /// What the window shows after it loaded through `loader`.
    private func windowShowing(_ loader: PickyReviewHostLoader) async throws -> (repository: PickyReviewRepository, shown: PickyReviewShownContent) {
        let repository = try #require(try await loader.probe(cwd: Self.folder))
        let diff = try await loader.loadDiff(repository: repository, scope: .uncommitted)
        let listing = await loader.listFiles(repository: repository, revision: .workingTree)
        let content = await loader.readFile(repository: repository, path: "a.txt", revision: .workingTree)
        let shown = PickyReviewShownContent(
            repository: repository,
            scope: .uncommitted,
            diff: diff,
            commits: nil,
            listing: listing,
            openFile: PickyReviewShownFile(path: "a.txt", content: content)
        )
        return (repository, shown)
    }

    // MARK: - Reads

    @Test func theHostsDocumentsBecomeTheModelsTheWindowShows() async throws {
        let loader = PickyReviewHostLoader(queries: host())
        let (repository, shown) = try await windowShowing(loader)
        #expect(repository == PickyReviewRepository(root: Self.folder, isGitRepository: true, branchName: "main", baseRef: "origin/main", baseCommit: "abc"))
        let diff = try #require(shown.diff)
        #expect(diff.files.map(\.path) == ["a.txt"])
        #expect(diff.files.first?.hunks.first?.lines.map(\.text) == ["x", "y"])
        #expect(shown.listing?.paths == ["a.txt", "b.txt"])
        #expect(shown.openFile?.content == .text(lines: ["y"], isTruncated: false))
    }

    /// The window's open sequence asks seven questions after its probe, and a question that looks the repository up again costs
    /// the Host five git processes each (the window opened up to 59 % slower on small repositories).
    @Test func everyQuestionAfterTheProbeNamesTheRepositoryByWhatTheProbeAnswered() async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let repository = try #require(try await loader.probe(cwd: Self.folder + "/src"))
        _ = try? await loader.loadDiff(repository: repository, scope: .branch)
        _ = try? await loader.listCommits(repository: repository, branch: "feature/review")
        _ = try? await loader.listCommitHashes(repository: repository, branch: nil)
        _ = await loader.listBranches(repository: repository)
        _ = await loader.workingTreeSummary(repository: repository)
        _ = await loader.listFiles(repository: repository, revision: .workingTree)
        _ = await loader.readFile(repository: repository, path: "a.txt", revision: .workingTree)
        let (_, shown) = try await windowShowing(loader)
        _ = await loader.hasChanges(since: shown, cwd: Self.folder + "/src")

        let questions = host.recordedQuestions
        let facts = PickyRepositoryFacts(isGitRepository: true, baseRef: "origin/main", baseCommit: "abc")
        #expect(questions.first?.cwd == Self.folder + "/src")
        let afterTheProbes = questions.filter { $0.query != .probe }
        #expect(afterTheProbes.count >= 7)
        #expect(afterTheProbes.allSatisfy { $0.cwd == Self.folder })
        for (_, query) in afterTheProbes {
            let named: PickyRepositoryFacts? = switch query {
            case .diff(_, let repository, _), .commits(_, let repository), .commitHashes(_, let repository), .branches(let repository),
                 .workingTreeSummary(let repository), .files(_, let repository), .file(_, _, let repository): repository
            case .summary, .probe, .pullRequest: nil
            }
            #expect(named == facts, "\(query.kindName)")
        }
    }

    @Test func aFolderThatDoesNotExistHasNoRepository() async throws {
        let host = FakeHost()
        host.set("probe", document: #"{"kind":"probe","error":{"code":"folderMissing"}}"#, fingerprint: "p")
        #expect(try await PickyReviewHostLoader(queries: host).probe(cwd: Self.folder) == nil)
        // A relative folder never reaches the Host, which would read it against its own.
        host.forgetCalls()
        #expect(try await PickyReviewHostLoader(queries: host).probe(cwd: "relative/folder") == nil)
        #expect(host.recordedCalls.isEmpty)
    }

    /// Every way the Host can fail to answer reads the same in the window, and none of them shows an internal type's text.
    @Test func aHostThatCannotAnswerIsAFailedReadNotAnEmptyFolder() async throws {
        let failures: [Error] = [
            PickyRepositoryQueryError.disconnected,
            PickyRepositoryQueryError.timedOut(seconds: 60),
            PickyRepositoryQueryError.hostRejected(code: "repositoryUnavailable", message: "The repository worker stopped."),
            PickyRepositoryQueryError.sendFailed("closed"),
            PickyRepositoryQueryError.malformedAnswer("the answer has a missing part"),
            HostDown(),
        ]
        for failure in failures {
            let host = host()
            host.fail(with: failure)
            let loader = PickyReviewHostLoader(queries: host)
            await #expect(throws: PickyReviewLoadError.hostUnavailable) { try await loader.probe(cwd: Self.folder) }
            let repository = PickyReviewRepository(root: Self.folder, isGitRepository: true, branchName: "main", baseRef: nil, baseCommit: nil)
            await #expect(throws: PickyReviewLoadError.hostUnavailable) { try await loader.loadDiff(repository: repository, scope: .uncommitted) }
            await #expect(throws: PickyReviewLoadError.hostUnavailable) { try await loader.listCommits(repository: repository) }
        }
        #expect(await PickyReviewStore.message(for: PickyReviewLoadError.hostUnavailable) == L10n.t("hud.review.error.hostUnavailable"))
        #expect(await PickyReviewStore.message(for: HostDown()) == L10n.t("hud.review.error.hostUnavailable"))
    }

    /// A cancelled load was replaced by a newer one or the window went away: the loader must not turn it into a message.
    @Test func aCancelledQueryStaysACancellation() async throws {
        let host = host()
        host.fail(with: CancellationError())
        let loader = PickyReviewHostLoader(queries: host)
        await #expect(throws: CancellationError.self) { try await loader.probe(cwd: Self.folder) }
    }

    @Test func aDiffTooLargeForTheHostIsTheWindowsTooLargeError() async throws {
        let host = host()
        host.set("diff", document: #"{"kind":"diff","error":{"code":"resultTooLarge"}}"#, fingerprint: "x")
        let loader = PickyReviewHostLoader(queries: host)
        let repository = try #require(try await loader.probe(cwd: Self.folder))
        await #expect(throws: PickyReviewLoadError.resultTooLarge) { try await loader.loadDiff(repository: repository, scope: .branch) }
        #expect(await PickyReviewStore.message(for: PickyReviewLoadError.resultTooLarge) == L10n.t("hud.review.error.tooLarge"))
    }

    // MARK: - The change check

    @Test func nothingChangedMeansNoChangeAndNoDocumentIsLoadedAgain() async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let (_, shown) = try await windowShowing(loader)
        host.forgetCalls()

        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == false)

        let calls = host.recordedCalls
        #expect(calls.contains(.init(kind: "diff", fingerprintOnly: true)))
        #expect(calls.contains(.init(kind: "files", fingerprintOnly: true)))
        #expect(calls.contains(.init(kind: "file", fingerprintOnly: true)))
        // Only the small probe is read in full; the three large answers are compared by fingerprint.
        #expect(calls.filter { !$0.fingerprintOnly }.map(\.kind) == ["probe"])
    }

    @Test(arguments: ["diff", "files", "file"])
    func aMovedFingerprintMeansTheWindowIsStale(kind: String) async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let (_, shown) = try await windowShowing(loader)

        host.setFingerprint(kind, "moved")

        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == true)
    }

    @Test func withNothingRememberedTheCheckLoadsTheDocumentsAndComparesThem() async throws {
        let host = host()
        let (_, shown) = try await windowShowing(PickyReviewHostLoader(queries: host))
        // A loader of its own, as after the window's loader was replaced: it remembers no answer.
        let fresh = PickyReviewHostLoader(queries: host)
        host.forgetCalls()

        #expect(await fresh.hasChanges(since: shown, cwd: Self.folder) == false)
        #expect(host.recordedCalls.contains(.init(kind: "diff", fingerprintOnly: false)))
        #expect(!host.recordedCalls.contains(.init(kind: "diff", fingerprintOnly: true)))

        host.set("diff", document: Self.diffDocument(line: "changed"), fingerprint: "d2")
        let other = PickyReviewHostLoader(queries: host)
        #expect(await other.hasChanges(since: shown, cwd: Self.folder) == true)
    }

    @Test func aFingerprintIsNotTrustedForAValueTheWindowDoesNotShow() async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let (repository, shown) = try await windowShowing(loader)
        // The loader answered again (the Host's file changed) but the window still shows the older diff.
        host.set("diff", document: Self.diffDocument(line: "newer"), fingerprint: "d2")
        _ = try await loader.loadDiff(repository: repository, scope: .uncommitted)
        host.forgetCalls()

        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == true)
        #expect(host.recordedCalls.contains(.init(kind: "diff", fingerprintOnly: false)))
    }

    @Test func afterTheWindowReleasedItsContentTheCheckAsksForTheWholeAnswerAgain() async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let (_, shown) = try await windowShowing(loader)

        loader.releaseRememberedAnswers()
        host.forgetCalls()

        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == false)
        let calls = host.recordedCalls
        #expect(calls.contains(.init(kind: "diff", fingerprintOnly: false)))
        #expect(!calls.contains(.init(kind: "diff", fingerprintOnly: true)))
    }

    /// Only the answer behind what the window shows can be trusted by its fingerprint; an answer for another scope is not it.
    @Test func onlyTheLatestAnswerOfAKindIsTrustedByItsFingerprint() async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let (repository, shown) = try await windowShowing(loader)
        // The reviewer looked at another scope after, then the window went back to showing the first diff.
        _ = try await loader.loadDiff(repository: repository, scope: .branch)
        host.forgetCalls()

        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == false)
        #expect(host.recordedCalls.contains(.init(kind: "diff", fingerprintOnly: false)))
    }

    @Test func aFolderThatMovedOrWasDeletedIsAChange() async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let (_, shown) = try await windowShowing(loader)

        host.set("probe", document: #"{"kind":"probe","root":"/Users/example/work","isGitRepository":true,"branchName":"other","baseRef":"origin/main","baseCommit":"abc"}"#, fingerprint: "p2")
        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == true)

        host.set("probe", document: #"{"kind":"probe","error":{"code":"folderMissing"}}"#, fingerprint: "p3")
        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == true)
    }

    @Test func aHostThatDoesNotAnswerIsNotAChange() async throws {
        let host = host()
        let loader = PickyReviewHostLoader(queries: host)
        let (_, shown) = try await windowShowing(loader)
        host.fail(with: HostDown())
        #expect(await loader.hasChanges(since: shown, cwd: Self.folder) == false)
    }

    // MARK: - Timing log

    @Test func aLoadSequenceWritesOneLineWithTimingsAndNoPaths() async throws {
        let lines = LockedLines()
        let loader = PickyReviewHostLoader(queries: host(), log: { lines.append($0) })
        _ = try await windowShowing(loader)
        #expect(lines.all.isEmpty, "nothing is written before the sequence ends")

        loader.loadSequenceFinished()
        let line = try #require(lines.all.first)
        #expect(lines.all.count == 1)
        #expect(line.hasPrefix("review load folder=work "))
        for kind in ["probe", "diff", "files", "file"] { #expect(line.contains("\(kind)=")) }
        #expect(!line.contains("/Users"))
        // The sequence is over: a second flush has nothing to say.
        loader.loadSequenceFinished()
        #expect(lines.all.count == 1)
    }

    @Test func aChangeCheckWritesItsOwnLineWithItsResult() async throws {
        let lines = LockedLines()
        let host = host()
        let loader = PickyReviewHostLoader(queries: host, log: { lines.append($0) })
        let (_, shown) = try await windowShowing(loader)
        loader.loadSequenceFinished()
        _ = await loader.hasChanges(since: shown, cwd: Self.folder)
        let line = try #require(lines.all.last)
        #expect(line.hasPrefix("review check folder=work "))
        #expect(line.contains("diff.fingerprint="))
        #expect(line.hasSuffix("result=same"))
    }
}

private final class LockedLines: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []

    func append(_ line: String) {
        lock.lock(); defer { lock.unlock() }
        lines.append(line)
    }

    var all: [String] {
        lock.lock(); defer { lock.unlock() }
        return lines
    }
}
