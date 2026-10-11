import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyGitChipActionBindingsTests {
    @Test func changingKindPreservesCommandAndClearingCommandPreservesKind() {
        var saved: PickyGitChipAction? = PickyGitChipAction(kind: .pi, command: "/diff-review")
        let slot = Binding<PickyGitChipAction?>(get: { saved }, set: { saved = $0 })
        let kind = PickyGitChipActionBindings.kind(slot)
        let command = PickyGitChipActionBindings.command(slot)

        kind.wrappedValue = .shell
        #expect(saved?.kind == .shell)
        #expect(saved?.command == "/diff-review")
        command.wrappedValue = ""
        #expect(saved?.kind == .shell)
        #expect(saved?.isConfigured == false)
        #expect(kind.wrappedValue == .shell)
        command.wrappedValue = "git diff"
        #expect(saved?.kind == .shell)
        #expect(saved?.command == "git diff")
        #expect(saved?.isConfigured == true)
    }

    @Test func emptySlotCanStartWithEitherKindOrCommand() {
        var saved: PickyGitChipAction?
        let slot = Binding<PickyGitChipAction?>(get: { saved }, set: { saved = $0 })
        let kind = PickyGitChipActionBindings.kind(slot)
        let command = PickyGitChipActionBindings.command(slot)

        #expect(kind.wrappedValue == .pi)
        #expect(command.wrappedValue == "")
        #expect(saved == nil)
        kind.wrappedValue = .shell
        #expect(saved?.kind == .shell)
        #expect(saved?.command == "")

        saved = nil
        command.wrappedValue = "/diff-review"
        #expect(saved?.kind == .pi)
        #expect(saved?.command == "/diff-review")
    }
}
