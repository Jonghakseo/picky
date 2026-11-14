//
//  PickyHUDDockNewPicklePopoverPolicyTests.swift
//  PickyTests
//

import Testing
@testable import Picky

struct PickyHUDDockNewPicklePopoverPolicyTests {
    @Test func groupTargetPresentsOnlyFromMatchingGroupAnchor() {
        #expect(PickyHUDDockNewPicklePopoverPolicy.isPresented(
            pickerIsPresented: true,
            activeAnchorGroupID: "group-b",
            anchorGroupID: "group-b"
        ))
        #expect(!PickyHUDDockNewPicklePopoverPolicy.isPresented(
            pickerIsPresented: true,
            activeAnchorGroupID: "group-b",
            anchorGroupID: "group-a"
        ))
        #expect(!PickyHUDDockNewPicklePopoverPolicy.isPresented(
            pickerIsPresented: true,
            activeAnchorGroupID: "group-b",
            anchorGroupID: nil
        ))
    }

    @Test func dockTargetPresentsFromBottomAnchorAndExpandsAddSlot() {
        #expect(PickyHUDDockNewPicklePopoverPolicy.isPresented(
            pickerIsPresented: true,
            activeAnchorGroupID: nil,
            anchorGroupID: nil
        ))
        #expect(PickyHUDDockNewPicklePopoverPolicy.shouldExpandDockAddSlot(
            pickerIsPresented: true,
            activeAnchorGroupID: nil
        ))
        #expect(!PickyHUDDockNewPicklePopoverPolicy.shouldExpandDockAddSlot(
            pickerIsPresented: true,
            activeAnchorGroupID: "group-b"
        ))
    }

    @Test func pickerSelectionReadsRoutingStateBeforeDismissalClearsIt() {
        var activeTargetGroupID: String? = "group-b"
        var receivedTargetGroupID: String?

        PickyRecentPickleFolderPickerSelection.perform(
            action: { receivedTargetGroupID = activeTargetGroupID },
            dismiss: { activeTargetGroupID = nil }
        )

        #expect(receivedTargetGroupID == "group-b")
        #expect(activeTargetGroupID == nil)
    }

    /// The folder row's second line says where the folder lives, from the home folder, and never repeats the folder's own name.
    @Test func aFolderRowNamesTheParentFolderFromHome() {
        func parent(_ cwd: String) -> String { PickyRecentPickleFolderPolicy.parentPath(of: cwd, homeDirectory: "/Users/me") }
        #expect(parent("/Users/me/work/picky") == "~/work")
        #expect(parent("/Users/me/picky") == "~")
        #expect(parent("/Users/me/work/deep/billing/") == "~/work/deep")
        #expect(parent("/opt/tools/billing") == "/opt/tools")
        #expect(parent("/Users/mellow/picky") == "/Users/mellow", "a folder next to home is not inside it")
        #expect(parent("/work") == "/")
    }

    @Test func emptyGroupSlotRemainsADropDestination() {
        let layout = PickyDockLayout(entries: [
            .session(id: "loose"),
            .group(PickyDockGroup(id: "empty", memberSessionIDs: []))
        ])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["loose"])
        let slots = projection.slots.compactMap { slot -> PickyDockDropResolver.SlotCandidate? in
            guard let container = slot.container else { return nil }
            return .init(container: container, center: 0)
        }

        let destination = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "loose",
            cursorAxis: 100,
            slotCandidates: slots,
            emptyGroupCandidates: [.init(groupID: "empty", center: 100)],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: layout.allKnownSessionIDs
        )

        #expect(destination == .group(id: "empty", memberIndex: 0))
    }

    /// The worktree button is offered for the top of a git checkout only: a Pickle in a new worktree starts at the worktree's top.
    @Test func worktreeButtonIsOfferedOnlyForFoldersThatAreTheTopOfAGitCheckout() {
        let onDisk: Set<String> = ["/repos/product/.git", "/worktrees/product/fix/.git"]

        let offered = PickyRecentPickleFolderPolicy.repositoryCwds(
            ["/repos/product", "/repos/product/apps/web", "/worktrees/product/fix", "/Users/me/Desktop"],
            fileExists: onDisk.contains
        )

        #expect(offered == ["/repos/product", "/worktrees/product/fix"])
    }
}
