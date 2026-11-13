//
//  PickyHubMeetingNotesFollowUp.swift
//  Picky
//
//  What the meetings page remembers about a meeting's notes while the page is open, and forgets after: whether the 맥락 · 메모 row
//  is open, the one-line offer to write the notes again that follows an edit of the context, the memo, or the materials, and the wait for the notes
//  the Host writes again after the user named a speaker. None of it is persisted; the Host's notes stay the only truth, and each of
//  these is dropped as soon as the notes it was about are replaced.
//

import Foundation

struct PickyHubMeetingNotesFollowUp: Equatable {
    /// Which version of a meeting's notes something was said about. New notes (another run, or written again) differ from it.
    struct NotesMark: Equatable {
        let runId: String?
        let createdAt: Date?

        init(_ notes: PickyMeetingNotes?) {
            runId = notes?.runId
            createdAt = notes?.createdAt
        }
    }

    private struct Offer: Equatable {
        let kind: PickyHubMeetingDocumentKind
        let notes: NotesMark
    }

    /// The user's own choice per meeting; a meeting not in it follows the default for its status.
    private var documentsOpen: [String: Bool] = [:]
    private var offers: [String: Offer] = [:]
    private var rewrites: [String: Rewrite] = [:]

    private struct Rewrite: Equatable {
        let notes: NotesMark
        let since: Date
    }

    /// How long after a naming the page waits for the Host to start writing the notes again. The Host starts a minute after the last
    /// naming (or when the user leaves the transcript), so a rewrite that has not begun by then is not coming.
    static let rewriteStartsWithin: TimeInterval = 180

    // MARK: Context and memo row

    /// What the user chose for this meeting while the page was open; nil when they did not.
    func documentsChoice(for meetingID: String) -> Bool? {
        documentsOpen[meetingID]
    }

    func documentsExpanded(for meeting: PickyMeetingSummary) -> Bool {
        documentsChoice(for: meeting.id) ?? PickyHubMeetingsPresentation.documentsStartExpanded(meeting)
    }

    mutating func setDocumentsExpanded(_ expanded: Bool, for meetingID: String) {
        documentsOpen[meetingID] = expanded
    }

    // MARK: Offer to write the notes again

    /// The user saved a document of a meeting that has notes: offer to write them again with it. A meeting without notes has nothing
    /// to write again; its first summary reads the document anyway.
    mutating func didSaveDocument(_ kind: PickyHubMeetingDocumentKind, of meeting: PickyMeetingSummary, notes: PickyMeetingNotes?) {
        guard notes != nil, PickyHubMeetingsPresentation.canSummarizeAgain(meeting) else { return }
        offers[meeting.id] = Offer(kind: kind, notes: NotesMark(notes))
    }

    /// What the notes read of a meeting's materials, as the page last saw it: which meeting, and the text of each material that has one.
    struct MaterialsMark: Equatable {
        let meetingID: String
        let texts: [String: String]

        init?(_ detail: PickyMeetingDetail?) {
            guard let detail else { return nil }
            meetingID = detail.id
            texts = PickyHubMeetingMaterialsPresentation.readTexts(detail.materials)
        }
    }

    /// Whether the materials of one meeting changed in what the notes read: a text was added, removed, written over, or a link
    /// finished being read. Selecting another meeting, or a detail arriving for the first time, is not a change.
    static func materialsChanged(from old: MaterialsMark?, to new: MaterialsMark?) -> Bool {
        guard let old, let new, old.meetingID == new.meetingID else { return false }
        return old.texts != new.texts
    }

    /// The document the offer is about, while the offer stands: the notes are the ones it was made for and can be written again.
    func offeredDocument(for meeting: PickyMeetingSummary, notes: PickyMeetingNotes?) -> PickyHubMeetingDocumentKind? {
        guard let offer = offers[meeting.id], offer.notes == NotesMark(notes), PickyHubMeetingsPresentation.canSummarizeAgain(meeting) else { return nil }
        return offer.kind
    }

    /// The user wrote the notes again (from the offer or the menu).
    mutating func didSummarizeAgain(_ meetingID: String) {
        offers[meetingID] = nil
    }

    /// Another meeting was selected: an offer belongs to the meeting the user was just editing.
    mutating func didSelectMeeting() {
        offers.removeAll()
    }

    // MARK: Notes written again after naming a speaker

    /// Naming a voice changes it only when it differs from what the run has; the Host ignores the same name again and writes nothing.
    static func namingChangesVoice(current: PickyMeetingVoiceName?, name: String?, isMe: Bool) -> Bool {
        let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let currentName = (current?.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if isMe { return current?.isMe != true }
        if trimmed.isEmpty { return PickyHubMeetingsPresentation.isVoiceNamed(current) }
        return current?.isMe == true || currentName != trimmed
    }

    /// The user named a voice of `runID` at `now`. Returns whether the Host is now going to write the notes again, which the page
    /// shows as progress until the notes change.
    @discardableResult
    mutating func didNameVoice(of meeting: PickyMeetingSummary, runID: String, notes: PickyMeetingNotes?, now: Date) -> Bool {
        guard PickyHubMeetingsPresentation.namingRewritesNotes(meeting, runID: runID) else { return false }
        rewrites[meeting.id] = Rewrite(notes: NotesMark(notes), since: now)
        return true
    }

    /// Whether the notes are being, or are about to be, written again because of a naming: the notes are still the ones the naming
    /// was made against, and the meeting waits for the Host's rewrite or is in it. A failed rewrite ends it.
    func isRewritingNotes(for meeting: PickyMeetingSummary, notes: PickyMeetingNotes?) -> Bool {
        guard let rewrite = rewrites[meeting.id], rewrite.notes == NotesMark(notes) else { return false }
        return meeting.status == .ready || meeting.status == .summarizing
    }

    /// The naming did not reach the Host.
    mutating func cancelRewrite(of meetingID: String, since: Date) {
        if rewrites[meetingID]?.since == since { rewrites[meetingID] = nil }
    }

    /// The Host did not start writing the notes within the wait. One that is under way is left to finish.
    mutating func expireRewrite(of meeting: PickyMeetingSummary?, id meetingID: String, since: Date) {
        guard rewrites[meetingID]?.since == since, meeting?.status != .summarizing else { return }
        rewrites[meetingID] = nil
    }

    /// Drops what the meeting's current state has outdated: a failed rewrite, or notes that are not the ones a naming was made against.
    mutating func reconcile(_ meeting: PickyMeetingSummary, notes: PickyMeetingNotes?) {
        if let rewrite = rewrites[meeting.id], rewrite.notes != NotesMark(notes) || meeting.status == .failed {
            rewrites[meeting.id] = nil
        }
    }
}
