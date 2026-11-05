//
//  PickyMarkdownEditingTests.swift
//  PickyTests
//
//  The Markdown a meeting's context and memo are written in: what the reader shows from the source, ticking a checkbox in place,
//  and what the editor's toolbar and keys do to the text and the caret.
//

import Foundation
import Testing
@testable import Picky

struct PickyMarkdownEditingTests {
    private func run(_ edit: PickyMarkdownEdit?, on text: String) -> (text: String, caret: NSRange)? {
        edit.map { ($0.applied(to: text), $0.selection) }
    }

    private func caretAtEnd(_ text: String) -> NSRange { NSRange(location: (text as NSString).length, length: 0) }

    // MARK: - Reading

    @Test func theReaderSeesHeadingsNestedItemsCheckboxesAndRecordingTimes() {
        let document = PickyMarkdownDocument("""
        ## 사람
        - 00:04 엔지니어 싱크
          - 근속연수에 따른 연차 승계됨
        - [ ] 이관 서류 받기
        - [x] 법카 한도 확인
        2. 두 번째
        결제 연동 **B안**
        > 인용
        """)
        #expect(document.blocks == [
            .heading(level: 2, text: "사람"),
            .item(indent: 0, marker: .bullet, time: "00:04", text: "엔지니어 싱크", line: 1),
            .item(indent: 1, marker: .bullet, time: nil, text: "근속연수에 따른 연차 승계됨", line: 2),
            .item(indent: 0, marker: .task(done: false), time: nil, text: "이관 서류 받기", line: 3),
            .item(indent: 0, marker: .task(done: true), time: nil, text: "법카 한도 확인", line: 4),
            .item(indent: 0, marker: .ordered(2), time: nil, text: "두 번째", line: 5),
            .paragraph("결제 연동 **B안**"),
            .quote("인용"),
        ])
    }

    @Test func fencedCodeStaysAsWrittenAndATimeNeedsTheSpaceAfterIt() {
        let document = PickyMarkdownDocument("```\n- not a list\n```\n- 12:30\n- 1:02:03 긴 회의")
        #expect(document.blocks == [
            .code("- not a list"),
            .item(indent: 0, marker: .bullet, time: nil, text: "12:30", line: 3),
            .item(indent: 0, marker: .bullet, time: "1:02:03", text: "긴 회의", line: 4),
        ])
    }

    @Test func tickingACheckboxChangesOnlyThatLine() {
        let memo = "- 00:04 싱크\n  * [ ] 서류 받기\n- [X] 한도 확인"
        #expect(PickyMarkdownDocument.togglingTask(in: memo, line: 1) == "- 00:04 싱크\n  * [x] 서류 받기\n- [X] 한도 확인")
        #expect(PickyMarkdownDocument.togglingTask(in: memo, line: 2) == "- 00:04 싱크\n  * [ ] 서류 받기\n- [ ] 한도 확인")
        #expect(PickyMarkdownDocument.togglingTask(in: memo, line: 0) == nil)
        #expect(PickyMarkdownDocument.togglingTask(in: memo, line: 9) == nil)
    }

    // MARK: - Bold

    @Test func boldWrapsTheSelectionAndUnwrapsItAgain() throws {
        let text = "법카 한도"
        let wrapped = try #require(run(PickyMarkdownEditing.toggleBold(in: text, selection: NSRange(location: 3, length: 2)), on: text))
        #expect(wrapped.text == "법카 **한도**" && wrapped.caret == NSRange(location: 5, length: 2))
        let unwrapped = try #require(run(PickyMarkdownEditing.toggleBold(in: wrapped.text, selection: wrapped.caret), on: wrapped.text))
        #expect(unwrapped.text == text && unwrapped.caret == NSRange(location: 3, length: 2))
    }

    @Test func boldWithNothingSelectedLeavesTheCaretBetweenTheMarkers() throws {
        let typed = try #require(run(PickyMarkdownEditing.toggleBold(in: "가", selection: NSRange(location: 1, length: 0)), on: "가"))
        #expect(typed.text == "가****" && typed.caret == NSRange(location: 3, length: 0))
    }

    // MARK: - Line styles

    @Test func theListButtonsTurnLinesIntoItemsAndBackAndKeepTheCaretInTheWords() throws {
        let text = "가격표 확인"
        let bullet = try #require(run(PickyMarkdownEditing.toggle(.bullet, in: text, selection: NSRange(location: 3, length: 0)), on: text))
        #expect(bullet.text == "- 가격표 확인" && bullet.caret == NSRange(location: 5, length: 0))
        let task = try #require(run(PickyMarkdownEditing.toggle(.task, in: bullet.text, selection: bullet.caret), on: bullet.text))
        #expect(task.text == "- [ ] 가격표 확인" && task.caret == NSRange(location: 9, length: 0))
        let plain = try #require(run(PickyMarkdownEditing.toggle(.task, in: task.text, selection: task.caret), on: task.text))
        #expect(plain.text == "가격표 확인" && plain.caret == NSRange(location: 3, length: 0))
        let heading = try #require(run(PickyMarkdownEditing.toggle(.heading, in: bullet.text, selection: bullet.caret), on: bullet.text))
        #expect(heading.text == "## 가격표 확인")
    }

    @Test func aSelectionOfSeveralLinesChangesEachAndSkipsBlankOnes() throws {
        let text = "앞 줄\n하나\n\n둘\n뒤 줄"
        let selection = NSRange(location: 4, length: 5)  // "하나\n\n둘"
        let listed = try #require(run(PickyMarkdownEditing.toggle(.bullet, in: text, selection: selection), on: text))
        #expect(listed.text == "앞 줄\n- 하나\n\n- 둘\n뒤 줄")
        let back = try #require(run(PickyMarkdownEditing.toggle(.bullet, in: listed.text, selection: listed.caret), on: listed.text))
        #expect(back.text == text)
    }

    // MARK: - Return and Tab

    @Test func returnContinuesTheListWithAnOpenCheckboxOrTheNextNumber() throws {
        let bullet = "- 00:04 싱크"
        #expect(run(PickyMarkdownEditing.newline(in: bullet, selection: caretAtEnd(bullet)), on: bullet)?.text == "- 00:04 싱크\n- ")
        let task = "  - [x] 끝난 일"
        #expect(run(PickyMarkdownEditing.newline(in: task, selection: caretAtEnd(task)), on: task)?.text == "  - [x] 끝난 일\n  - [ ] ")
        let ordered = "3) 셋"
        #expect(run(PickyMarkdownEditing.newline(in: ordered, selection: caretAtEnd(ordered)), on: ordered)?.text == "3) 셋\n4) ")
        #expect(PickyMarkdownEditing.newline(in: "그냥 문장", selection: caretAtEnd("그냥 문장")) == nil)
    }

    @Test func returnOnAnEmptyItemEndsTheListOrMovesItOut() throws {
        let top = "- 하나\n- "
        let ended = try #require(run(PickyMarkdownEditing.newline(in: top, selection: caretAtEnd(top)), on: top))
        #expect(ended.text == "- 하나\n" && ended.caret == caretAtEnd("- 하나\n"))
        let nested = "- 하나\n  - [ ] "
        #expect(run(PickyMarkdownEditing.newline(in: nested, selection: caretAtEnd(nested)), on: nested)?.text == "- 하나\n- [ ] ")
    }

    @Test func tabMovesListItemsInAndShiftTabOutButLeavesPlainText() throws {
        let text = "- 하나\n- 둘"
        let indented = try #require(run(PickyMarkdownEditing.indent(in: text, selection: NSRange(location: 6, length: 0), outdent: false), on: text))
        #expect(indented.text == "- 하나\n  - 둘" && indented.caret == NSRange(location: 8, length: 0))
        let outdented = try #require(run(PickyMarkdownEditing.indent(in: indented.text, selection: NSRange(location: 0, length: (indented.text as NSString).length), outdent: true), on: indented.text))
        #expect(outdented.text == text)
        #expect(PickyMarkdownEditing.indent(in: "문장", selection: NSRange(location: 1, length: 0), outdent: false) == nil)
    }

    // MARK: - Recording time

    @Test func theClockStartsATimedItemOnAnEmptyLineOrWritesTheTimeAtTheCaret() throws {
        let empty = "- 하나\n"
        #expect(run(PickyMarkdownEditing.insertTime("17:03", in: empty, selection: caretAtEnd(empty)), on: empty)?.text == "- 하나\n- 17:03 ")
        let item = "- "
        #expect(run(PickyMarkdownEditing.insertTime("17:03", in: item, selection: caretAtEnd(item)), on: item)?.text == "- 17:03 ")
    }
}
