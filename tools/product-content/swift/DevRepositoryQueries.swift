import Foundation
@testable import Picky

// The coding scenes read the sample repository the way the app does: through the Host's repository queries. The
// renderer starts no Host, so each query runs the Host's own query code (queryRepository and its serializer) in
// node/repository-answer.mts and comes back as the same text and fingerprint the Host would send.
nonisolated struct DevRepositoryQueries: PickyRepositoryQuerying {
    let repositoryRoot: URL

    enum Failure: Error, CustomStringConvertible {
        case exited(Int32, String)
        var description: String {
            switch self { case .exited(let code, let output): "repository-answer exited \(code): \(output)" }
        }
    }

    private struct Output: Decodable { let text: String; let fingerprint: String }
    private struct Input: Encodable { let cwd: String; let query: PickyRepositoryQuery }

    func answer(cwd: String, query: PickyRepositoryQuery, fingerprintOnly: Bool, timeout: Duration) async throws -> PickyRepositoryRawAnswer {
        let input = try JSONEncoder().encode(Input(cwd: cwd, query: query))
        let agentd = repositoryRoot.appendingPathComponent("agentd")
        let output: Data = try await Task.detached {
            let process = Process()
            process.executableURL = agentd.appendingPathComponent("node_modules/.bin/tsx")
            process.arguments = [repositoryRoot.appendingPathComponent("tools/product-content/node/repository-answer.mts").path]
            process.currentDirectoryURL = agentd
            let stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
            process.standardInput = stdin
            process.standardOutput = stdout
            process.standardError = stderr
            try process.run()
            stdin.fileHandleForWriting.write(input)
            try stdin.fileHandleForWriting.close()
            let data = stdout.fileHandleForReading.readDataToEndOfFile()
            let errors = stderr.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else {
                throw Failure.exited(process.terminationStatus, String(decoding: errors, as: UTF8.self))
            }
            return data
        }.value
        let answer = try JSONDecoder().decode(Output.self, from: output)
        return PickyRepositoryRawAnswer(parts: fingerprintOnly ? [""] : [answer.text], fingerprint: answer.fingerprint)
    }
}
