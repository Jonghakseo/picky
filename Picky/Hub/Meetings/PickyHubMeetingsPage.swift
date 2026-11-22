//
//  PickyHubMeetingsPage.swift
//  Picky
//
//  The meetings page (회의): every meeting Picky recorded or imported, and the ones planned. The Host keeps the meetings
//  (`PickyMeetingStore` draws its snapshot); this page lists them by day, shows the selected one, and sends the user's
//  choices back as the same commands `picky meeting-*` sends. Layout and tokens follow the approved mockup
//  (build/render-gallery/meeting-final-src/MeetingFinalMockup.swift, scenes 09 to 12). docs/meeting-mode-plan.md 4.5 and 4.6
//  describe the behavior.
//
//  The header's "가상 회의" starts a conversation with a persona (docs/virtual-meeting-implementation.md 6.4): the start sheet,
//  상대 관리, and the persona editor take turns in the Hub's one modal, and the start sheet's draft waits while the others are shown.
//

import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct PickyHubMeetingsPage: View {
    let dependencies: PickyHubDependencies

    var body: some View {
        PickyHubMeetingsContent(dependencies: dependencies, store: dependencies.meetings, inbox: dependencies.inbox)
    }
}

private struct PickyHubMeetingsContent: View {
    let dependencies: PickyHubDependencies
    @ObservedObject var store: PickyMeetingStore
    /// The mailbox, for the state of each planned meeting's briefing post.
    @ObservedObject var inbox: PickyInboxStore

    private enum Notice: Equatable {
        case error(String)
        case info(String)
    }

    /// The dock's folders, for the hand-off sheet; nil in renders and tests.
    @Environment(\.pickyHubMeetingHandOffFolders) private var handOffFolders
    @State private var isActive = false
    @State private var searchText = ""
    @State private var searchPhase = PickyHubMeetingSearchPhase.idle
    @State private var tab = PickyHubMeetingDetailTab.notes
    @State private var transcriptFocus: PickyHubMeetingTranscriptFocus?
    /// The meeting whose title is being edited in the detail header.
    @State private var renamingMeetingID: String?
    @State private var notice: Notice?
    @State private var busy: Set<String> = []
    @State private var isDropTargeted = false
    /// Files chosen together, imported one confirmation at a time.
    @State private var importQueue: [URL] = []
    /// Whether a Google calendar is connected, read when the info tab opens; nil until then or when the Host could not say.
    @State private var isCalendarConnected: Bool?
    /// What the notes tab remembers while the page is open: which meetings had 맥락 · 메모 opened or closed, and the offer to write
    /// the notes again after an edit.
    @State private var notesFollowUp = PickyHubMeetingNotesFollowUp()

    /// Below this viewport width (the window's 760pt minimum) the list narrows and the detail stacks.
    private static let compactViewportWidth: CGFloat = 710

    private var navigator: PickyHubNavigator { dependencies.navigator }
    private var trimmedSearch: String { searchText.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        GeometryReader { viewport in
            let isCompact = viewport.size.width < Self.compactViewportWidth
            VStack(alignment: .leading, spacing: 0) {
                header(isCompact: isCompact)
                    .padding(.bottom, PickyHubTheme.Spacing.group)
                if let notice {
                    noticeView(notice)
                        .padding(.bottom, PickyHubTheme.Spacing.related)
                }
                if store.meetings.isEmpty {
                    emptyState
                } else {
                    browser(isCompact: isCompact)
                }
            }
            .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
            .padding(.top, PickyHubTheme.Layout.contentTopPadding)
            .padding(.bottom, PickyHubTheme.Layout.contentHorizontalPadding)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .overlay { if isDropTargeted { dropOverlay } }
        }
        .background(PickyHubTheme.Colors.canvas)
        .dropDestination(for: URL.self) { urls, _ in
            importFiles(urls)
            return true
        } isTargeted: { isDropTargeted = $0 }
        .onPickyHubNavigatorChange(of: { $0.isWindowVisible && $0.selectedPage == .meetings }, initial: true) { _, active in
            isActive = active
            reconcileSelection()
        }
        .onPickyHubNavigatorChange(of: { $0.pendingMeetingLink }, initial: true) { _, _ in reconcileSelection() }
        .onChange(of: store.meetings) { _, _ in reconcileSelection() }
        .onChange(of: store.selectedMeetingID) { _, _ in notesFollowUp.didSelectMeeting() }
        .onChange(of: store.selectedSummary) { _, _ in reconcileNotesFollowUp() }
        .onChange(of: store.selectedDetail?.notes) { _, _ in reconcileNotesFollowUp() }
        // The materials of the shown meeting changed in what the notes read (a text added or removed, a link read): offer to write them again.
        .onChange(of: PickyHubMeetingNotesFollowUp.MaterialsMark(store.selectedDetail)) { old, new in
            if PickyHubMeetingNotesFollowUp.materialsChanged(from: old, to: new), let id = new?.meetingID { offerToSummarizeAgain(.materials, meetingID: id) }
        }
        // Notes count as read once the user has the meeting open on a visible page, the way opening a mail item does.
        .onChange(of: unreadNotesInView, initial: true) { _, id in if let id { store.markNotesRead(id) } }
        .task(id: trimmedSearch) { await runSearch() }
        .task(id: isActive && tab == .info) { if isActive && tab == .info { await readCalendarConnection() } }
    }

    /// Asks the Host for a minute of the calendar: the answer says whether one is connected. The Host answers a range it read in the
    /// last minute from memory.
    private func readCalendarConnection() async {
        let now = Date()
        guard let listing = try? await store.calendarEvents(from: now, to: now.addingTimeInterval(60)) else { return }
        isCalendarConnected = listing.state == .listed
    }

    // MARK: - Header

    private func header(isCompact: Bool) -> some View {
        PickyHubMeetingsPageHeader(
            isCompact: isCompact,
            // While the list is empty the empty state carries the import button; two of the same would only compete.
            showsImport: !store.meetings.isEmpty,
            isImporting: busy.contains(Self.importKey),
            onHelpers: { navigator.showSettings(group: PickyHubSettingsLeaf.meetingHelpers.group, leaf: .meetingHelpers) },
            onSettings: { navigator.showSettings(group: PickyHubSettingsLeaf.meetingTranscriber.group, leaf: .meetingTranscriber) },
            onImport: presentImportPanel,
            onVirtualMeeting: { presentVirtualMeetingStart() }
        )
    }

    private func noticeView(_ notice: Notice) -> some View {
        switch notice {
        case .error(let message):
            PickyHubInlineStatus(tone: .error, message: message, actionTitle: "common.close") { self.notice = nil }
        case .info(let message):
            PickyHubInlineStatus(tone: .neutral, message: message, actionTitle: "common.close") { self.notice = nil }
        }
    }

    private var dropOverlay: some View {
        RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous)
            .strokeBorder(PickyHubTheme.Colors.action, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous).fill(PickyHubTheme.Colors.actionTint.opacity(0.85)))
            .overlay {
                Label(L10n.t("hub.meetings.drop"), systemImage: "square.and.arrow.down")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.action)
            }
            .padding(PickyHubTheme.Layout.contentHorizontalPadding / 2)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    // MARK: - Empty

    private var emptyState: some View {
        PickyHubEmptyState(
            systemImage: "waveform",
            literalTitle: L10n.t("hub.meetings.empty.title"),
            literalMessage: L10n.t("hub.meetings.empty.message"),
            literalActionTitle: L10n.t("hub.meetings.import"),
            actionSystemImage: "square.and.arrow.down",
            actionIsBusy: busy.contains(Self.importKey),
            action: presentImportPanel
        )
    }

    // MARK: - List and detail

    private func browser(isCompact: Bool) -> some View {
        HStack(spacing: 0) {
            PickyHubMeetingsList(
                meetings: store.meetings,
                selectedID: store.selectedMeetingID,
                searchText: $searchText,
                searchPhase: searchPhase,
                onSelect: { select($0) },
                onOpenHit: openHit,
                briefingStates: briefingStates,
                autoBriefing: store.settings.flatMap { $0.briefings ? $0.briefingAuto : nil },
                onSetAutoBriefing: { store.changeSettings(PickyMeetingSettingsChange(briefingAuto: $0)) },
                onRename: { id in
                    select(id)
                    renamingMeetingID = id
                }
            )
            .frame(width: isCompact ? 220 : 280)
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1)
            if let summary = store.selectedSummary {
                PickyHubMeetingDetailView(
                    summary: summary,
                    detail: store.selectedDetail,
                    tab: $tab,
                    transcriptFocus: $transcriptFocus,
                    isCompact: isCompact,
                    busy: busy,
                    briefing: briefingStates[summary.id] ?? .none,
                    isRenaming: Binding(
                        get: { renamingMeetingID == summary.id },
                        set: { renamingMeetingID = $0 ? summary.id : nil }
                    ),
                    isCalendarConnected: isCalendarConnected,
                    documentsOpen: Binding(
                        get: { notesFollowUp.documentsChoice(for: summary.id) },
                        set: { if let open = $0 { notesFollowUp.setDocumentsExpanded(open, for: summary.id) } }
                    ),
                    documentOffer: notesFollowUp.offeredDocument(for: summary, notes: store.selectedDetail?.notes),
                    isRewritingNotes: notesFollowUp.isRewritingNotes(for: summary, notes: store.selectedDetail?.notes),
                    actions: actions(for: summary)
                )
                // Another meeting starts with its own transcript find and tab state.
                .id(summary.id)
            } else {
                Spacer(minLength: 0)
            }
        }
        .frame(maxHeight: .infinity)
        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
        .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
    }

    /// The selected meeting while the page is on screen, when its finished notes are unread.
    private var unreadNotesInView: String? {
        guard isActive, let summary = store.selectedSummary, summary.hasUnreadNotes else { return nil }
        return summary.id
    }

    /// Where each planned meeting's briefing stands, from the state of its post in the mailbox.
    private var briefingStates: [String: PickyHubMeetingsPresentation.BriefingState] {
        var states: [String: PickyHubMeetingsPresentation.BriefingState] = [:]
        for meeting in store.meetings where meeting.status == .planned {
            states[meeting.id] = PickyHubMeetingsPresentation.briefingState(
                of: meeting, postState: meeting.briefingItemId.flatMap { inbox.item(id: $0)?.state }, settings: store.settings)
        }
        return states
    }

    /// Selects a meeting. It opens on its notes, not on the tab the last one was left on.
    private func select(_ id: String?, tab newTab: PickyHubMeetingDetailTab = .notes) {
        if id != store.selectedMeetingID { transcriptFocus = nil }
        if id != renamingMeetingID { renamingMeetingID = nil }
        tab = newTab
        store.select(id)
    }

    /// Keeps a selection that exists. Only a visible page selects on its own. A `picky://meeting` link selects its meeting first,
    /// on the transcript at the link's position when it has one.
    private func reconcileSelection() {
        guard isActive else { return }
        if let link = navigator.pendingMeetingLink {
            if store.meeting(id: link.meetingID) != nil {
                navigator.consumePendingMeetingLink()
                if let atMs = link.atMs {
                    select(link.meetingID, tab: .transcript)
                    transcriptFocus = PickyHubMeetingTranscriptFocus(runID: nil, startMs: atMs, query: "")
                } else {
                    select(link.meetingID)
                }
                return
            }
            // Wait for the first snapshot; once there is one, a meeting that is not in it is gone.
            guard store.hasSnapshot else { return }
            navigator.consumePendingMeetingLink()
            notice = .error(L10n.t("hub.meetings.error.notFound"))
        }
        if let selected = store.selectedMeetingID, store.meeting(id: selected) != nil { return }
        let first = PickyHubMeetingsPresentation.sections(store.meetings).first?.meetings.first
        select(first?.id)
    }

    // MARK: - Search

    private func runSearch() async {
        let query = trimmedSearch
        guard !query.isEmpty else {
            searchPhase = .idle
            return
        }
        searchPhase = .loading
        // A pause after the last key, so typing does not ask the Host once per letter.
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        do {
            let hits = try await store.search(query)
            guard !Task.isCancelled else { return }
            searchPhase = .results(hits)
        } catch {
            guard !Task.isCancelled else { return }
            searchPhase = .failed
        }
    }

    /// Opens the meeting a search result is in, on its transcript, at that line.
    private func openHit(_ hit: PickyMeetingSearchHit) {
        guard store.meeting(id: hit.meetingId) != nil else { return }
        select(hit.meetingId, tab: .transcript)
        transcriptFocus = PickyHubMeetingTranscriptFocus(runID: hit.runId, startMs: hit.segment.startMs, query: trimmedSearch)
    }

    // MARK: - Importing

    private static let importKey = "import"

    private func presentImportPanel() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        let panel = NSOpenPanel()
        panel.title = L10n.t("hub.meetings.import.panel.title")
        panel.message = L10n.t("hub.meetings.import.panel.message")
        panel.prompt = L10n.t("hub.meetings.import.panel.prompt")
        panel.allowedContentTypes = [.audio, .movie] + PickyHubMeetingsPresentation.textTranscriptContentTypes
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        guard PickyHUDPanelLevels.runModal(panel) == .OK else { return }
        importFiles(panel.urls)
    }

    /// Asks about each file in turn (which planned meeting it belongs to, which transcriber), then imports it.
    private func importFiles(_ urls: [URL]) {
        let files = urls.filter { PickyHubMeetingsPresentation.isImportable($0) }
        guard !files.isEmpty else {
            notice = .error(L10n.t("hub.meetings.error.importInvalid"))
            return
        }
        notice = nil
        importQueue = files
        presentNextImport()
    }

    private func presentNextImport() {
        guard !importQueue.isEmpty else { return }
        let url = importQueue.removeFirst()
        let modalHost = dependencies.modalHost
        Task { @MainActor in
            let file = await PickyHubMeetingImportFile.inspect(url)
            let suggestions = file.recordedAt.map {
                PickyHubMeetingsPresentation.overlappingPlanned(store.meetings, recordedAt: $0, durationMs: file.durationMs ?? 0)
            } ?? []
            modalHost.present(width: 440, accessibilityLabel: L10n.t("hub.meetings.import.panel.title")) {
                PickyHubMeetingImportSheet(
                    file: file,
                    suggestions: file.isText ? [] : suggestions,
                    initialTranscriber: PickyHubMeetingsPresentation.defaultImportTranscriber(setting: store.settings?.transcriber),
                    onCancel: {
                        modalHost.dismiss()
                        presentNextImport()
                    },
                    onImport: { arguments in
                        modalHost.dismiss()
                        performImport(file, arguments)
                        presentNextImport()
                    }
                )
            }
        }
    }

    private func performImport(_ file: PickyHubMeetingImportFile, _ arguments: PickyHubMeetingsPresentation.ImportArguments) {
        busy.insert(Self.importKey)
        Task { @MainActor in
            defer { busy.remove(Self.importKey) }
            do {
                let result = try await store.importFile(path: file.url.path, at: arguments.at, event: arguments.event, transcriber: arguments.transcriber)
                searchText = ""
                select(result.meeting.id)
                if result.duplicate { notice = .info(L10n.t("hub.meetings.import.duplicate")) }
            } catch {
                notice = .error(PickyHubMeetingsPresentation.errorMessage(error))
            }
        }
    }

    // MARK: - What the buttons do

    private func actions(for summary: PickyMeetingSummary) -> PickyHubMeetingDetailView.Actions {
        let id = summary.id
        let pickles = dependencies.pickleOpener
        return .init(
            retry: { retry in retryFailed(id, retry) },
            setActionDone: { number, done in
                run { _ = try await store.setActionDone(id, number: number, done: done) }
            },
            removeAction: { number in run { _ = try await store.removeAction(id, number: number) } },
            beginHandOff: { only in presentHandOff(summary, only: only) },
            openPickle: { pickles.open($0) },
            canOpenPickle: { pickles.canOpen($0) },
            loadTranscript: { runID in try await store.transcript(id, runID: runID) },
            retranscribe: { transcriber in
                run(busyKey: PickyHubMeetingsBusy.retranscribe) { _ = try await store.retranscribe(id, transcriber: transcriber) }
            },
            useTranscript: { runID in
                run(busyKey: PickyHubMeetingsBusy.useTranscript) { _ = try await store.useTranscript(id, runID: runID) }
            },
            deleteMeeting: { confirmDeleteMeeting(summary) },
            deleteAudio: { confirmDeleteAudio(summary) },
            ask: { text in await askAboutMeeting(summary, text) },
            linkEvent: { presentEventPicker(summary) },
            unlinkEvent: { run(busyKey: PickyHubMeetingsBusy.event) { _ = try await store.unlink(id) } },
            editTime: { start in presentTimeEditor(summary, start: start) },
            editAttendees: { presentAttendeeEditor(summary) },
            editLocation: { presentLocationEditor(summary) },
            setSpeakerCount: { count in
                Task { @MainActor in
                    guard count != (summary.speakerCount ?? 0) else { return }
                    guard await attempt(busyKey: PickyHubMeetingsBusy.speakers, { _ = try await store.edit(id, speakerCount: count) }) else { return }
                    // The meeting as it is after the save: it may have started or finished its notes since the menu opened.
                    let current = store.meeting(id: id) ?? summary
                    let detail = store.selectedDetail?.id == id ? store.selectedDetail : nil
                    switch PickyHubMeetingsPresentation.speakerCountFollowUp(current, detail: detail) {
                    case .none: break
                    case .askToTranscribeAgain(let interrupts): askToTranscribeAgain(current, speakerCount: count, interrupts: interrupts)
                    }
                }
            },
            connectGoogle: { navigator.select(.integrations) },
            startRecording: { run(busyKey: PickyHubMeetingsBusy.start) { _ = try await store.startRecording(meetingID: id) } },
            openBriefing: { if let itemID = summary.briefingItemId { navigator.showInbox(itemID: itemID) } },
            // "지금 준비" means now: the briefing arrives as soon as it is written, not at the lead time.
            prepareBriefing: { run(busyKey: PickyHubMeetingsBusy.briefing) { try await store.prepareBriefing(id) } },
            openMeetingCard: dependencies.onOpenMeetingCard.map { open in { open(id) } },
            liveElapsed: dependencies.liveElapsed.map { elapsed in { elapsed(id) } },
            setAutoRecord: { on in run { _ = try await store.setAutoRecord(id, on: on) } },
            saveContext: { text in
                let before = store.selectedDetail?.id == id ? store.selectedDetail?.context : nil
                let saved = await attempt(busyKey: PickyHubMeetingsBusy.context) { _ = try await store.setContext(id, text: text) }
                if saved, Self.isChanged(text, from: before) { offerToSummarizeAgain(.context, meetingID: id) }
                return saved
            },
            saveMemo: { text, base in
                let before = store.selectedDetail?.id == id ? store.selectedDetail?.memo : nil
                let saved = await attempt(busyKey: PickyHubMeetingsBusy.memo) { _ = try await store.setMemo(id, text: text, base: base) }
                if saved, Self.isChanged(text, from: before) { offerToSummarizeAgain(.memo, meetingID: id) }
                return saved
            },
            materials: PickyHubMeetingMaterialsSection.Actions(
                add: { content in await attempt(busyKey: PickyHubMeetingsBusy.materials) { _ = try await store.addMaterial(id, content: content) } },
                remove: { materialID in run { _ = try await store.removeMaterial(id, materialID: materialID) } },
                readAgain: { materialID in run { _ = try await store.rereadMaterial(id, materialID: materialID) } },
                saveText: { materialID, text in
                    await attempt(busyKey: PickyHubMeetingsBusy.materials) { _ = try await store.setMaterialText(id, materialID: materialID, text: text) }
                }
            ),
            summarizeAgain: {
                notesFollowUp.didSummarizeAgain(id)
                run(busyKey: PickyHubMeetingsBusy.retry) { _ = try await store.summarize(id) }
            },
            copyLink: { atMs in
                guard let url = PickyDeepLink.meetingURL(id: id, atMs: atMs) else { return }
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(url.absoluteString, forType: .string)
            },
            nameVoice: { runID, voice, name, isMe in nameVoice(meetingID: id, runID: runID, voice: voice, name: name, isMe: isMe) },
            // Not `run`: leaving the tab must not clear a notice. A failure leaves the notes with the old names until the user asks
            // for them again (다시 정리).
            summarizeScheduled: {
                Task { @MainActor in
                    let status = try? await store.summarizeScheduled(id).summary.status
                    notesFollowUp.didLeaveTranscript(of: id, status: status)
                }
            },
            rename: { title in await attempt(busyKey: PickyHubMeetingsBusy.rename) { _ = try await store.edit(id, title: title) } },
            continueVirtual: { run(busyKey: PickyHubMeetingsBusy.continueVirtual) { _ = try await store.continueVirtual(id) } }
        )
    }

    // MARK: - Virtual meetings

    /// Opens the start sheet, on the draft it had when 상대 관리 took its place, or on the choices the user started with last.
    private func presentVirtualMeetingStart(_ existing: PickyHubVirtualMeetingStartDraft? = nil) {
        let modalHost = dependencies.modalHost
        let store = store
        let draft = existing ?? PickyHubVirtualMeetingStartDraft(
            remembered: dependencies.settingsViewModel.settings.virtualMeeting, personas: store.personas,
            handsFreeAvailable: PickyHubVirtualMeetingPresentation.handsFreeAvailable)
        modalHost.present(width: 520, accessibilityLabel: L10n.t("hub.meetings.virtual.title")) {
            PickyHubMeetingPersonasReader(store: store) { personas in
                PickyHubVirtualMeetingStartSheet(
                    draft: draft,
                    personas: personas,
                    onManagePersonas: { presentPersonaManager(returningTo: draft) },
                    onCancel: { modalHost.dismiss() },
                    onStart: { arguments in startVirtualMeeting(arguments, draft: draft) }
                )
            }
        }
    }

    private func startVirtualMeeting(_ arguments: PickyHubVirtualMeetingPresentation.StartArguments, draft: PickyHubVirtualMeetingStartDraft) {
        let modalHost = dependencies.modalHost
        let settingsViewModel = dependencies.settingsViewModel
        draft.isStarting = true
        draft.failure = nil
        Task { @MainActor in
            defer { draft.isStarting = false }
            do {
                let meeting = try await store.startVirtual(
                    title: arguments.title, personaID: arguments.personaID, persona: arguments.persona, savePersona: arguments.savePersona,
                    context: arguments.context, mode: arguments.mode)
                let remembered = PickyHubVirtualMeetingPresentation.rememberedChoice(arguments)
                if settingsViewModel.settings.virtualMeeting != remembered {
                    settingsViewModel.settings.virtualMeeting = remembered
                    settingsViewModel.save()
                }
                modalHost.dismiss()
                searchText = ""
                select(meeting.id)
            } catch {
                draft.failure = PickyHubMeetingsPresentation.errorMessage(error)
            }
        }
    }

    /// 상대 관리, in the start sheet's place; closing it brings the sheet back with what was written in it.
    private func presentPersonaManager(returningTo draft: PickyHubVirtualMeetingStartDraft) {
        let modalHost = dependencies.modalHost
        let store = store
        modalHost.present(width: 520, accessibilityLabel: L10n.t("hub.meetings.virtual.personas.title")) {
            PickyHubMeetingPersonasReader(store: store) { personas in
                PickyHubMeetingPersonaManagerSheet(
                    personas: personas,
                    onEdit: { presentPersonaEditor($0, returningTo: draft) },
                    onDelete: { presentPersonaDelete($0, returningTo: draft) },
                    onAdd: { presentPersonaEditor(nil, returningTo: draft) },
                    onClose: { presentVirtualMeetingStart(draft) }
                )
            }
        }
    }

    private func presentPersonaEditor(_ persona: PickyMeetingPersona?, returningTo draft: PickyHubVirtualMeetingStartDraft) {
        let modalHost = dependencies.modalHost
        let store = store
        modalHost.present(width: 520, accessibilityLabel: L10n.t(persona == nil ? "hub.meetings.virtual.persona.new.title" : "hub.meetings.virtual.persona.edit.title")) {
            PickyHubMeetingPersonaEditorSheet(
                persona: persona,
                onCancel: { presentPersonaManager(returningTo: draft) },
                onSave: { input in
                    do {
                        _ = try await store.savePersona(input, personaID: persona?.id)
                        presentPersonaManager(returningTo: draft)
                        return true
                    } catch {
                        return false
                    }
                },
                onDelete: persona.map { persona in { presentPersonaDelete(persona, returningTo: draft) } }
            )
        }
    }

    private func presentPersonaDelete(_ persona: PickyMeetingPersona, returningTo draft: PickyHubVirtualMeetingStartDraft) {
        let modalHost = dependencies.modalHost
        let store = store
        modalHost.present(width: 420, accessibilityLabel: L10n.t("hub.meetings.virtual.persona.delete.confirm.title", persona.name)) {
            PickyHubMeetingPersonaDeleteDialog(
                persona: persona,
                onCancel: { presentPersonaManager(returningTo: draft) },
                onConfirm: {
                    Task { @MainActor in
                        do {
                            _ = try await store.deletePersona(persona.id)
                        } catch {
                            notice = .error(PickyHubMeetingsPresentation.errorMessage(error))
                        }
                        presentPersonaManager(returningTo: draft)
                    }
                }
            )
        }
    }

    /// Says who a voice is. A name that changes the voice makes the Host write the notes again when the user leaves the transcript;
    /// until the notes arrive the page says so, and drops it when the command fails or the Host had nothing to write.
    private func nameVoice(meetingID id: String, runID: String, voice: Int, name: String?, isMe: Bool) {
        let detail = store.selectedDetail?.id == id ? store.selectedDetail : nil
        let current = detail?.runs.first { $0.id == runID }?.voiceName(voice)
        var waitingSince: Date?
        if PickyHubMeetingNotesFollowUp.namingChangesVoice(current: current, name: name, isMe: isMe), let meeting = store.meeting(id: id) {
            let now = Date()
            if notesFollowUp.didNameVoice(of: meeting, runID: runID, notes: detail?.notes, now: now) { waitingSince = now }
        }
        Task { @MainActor in
            let named = await attempt(busyKey: PickyHubMeetingsBusy.voiceName) {
                _ = try await store.setVoiceName(id, runID: runID, voice: voice, name: name, me: isMe)
            }
            if !named, let waitingSince { notesFollowUp.cancelRewrite(of: id, since: waitingSince) }
        }
    }

    private func reconcileNotesFollowUp() {
        guard let summary = store.selectedSummary else { return }
        notesFollowUp.reconcile(summary, notes: store.selectedDetail?.notes)
    }

    /// Saving the words a document already had changes nothing the notes could use.
    private static func isChanged(_ text: String, from before: String?) -> Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines) != (before ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A document of the meeting was saved: when the meeting has notes, offers to write them again with it.
    private func offerToSummarizeAgain(_ kind: PickyHubMeetingDocumentKind, meetingID: String) {
        guard let meeting = store.meeting(id: meetingID) else { return }
        let notes = store.selectedDetail?.id == meetingID ? store.selectedDetail?.notes : nil
        notesFollowUp.didSaveDocument(kind, of: meeting, notes: notes)
    }

    /// Sends a question about the meeting to the main agent and opens the conversation, like the mailbox does for its replies.
    private func askAboutMeeting(_ summary: PickyMeetingSummary, _ text: String) async -> Bool {
        do {
            _ = try await dependencies.companionManager.submitToMainAgent(
                PickyMeetingAsk.submission(question: text, meetingTitle: summary.title, meetingID: summary.id)
            )
            navigator.showConversation()
            return true
        } catch {
            return false
        }
    }

    /// Opens the list of the meeting day's Google events, to link one (or another one in place of the linked one).
    private func presentEventPicker(_ summary: PickyMeetingSummary) {
        let modalHost = dependencies.modalHost
        let store = store
        modalHost.present(width: 440, accessibilityLabel: L10n.t("hub.meetings.event.picker.title")) {
            PickyHubMeetingEventPicker(
                meeting: summary,
                meetings: store.meetings,
                loadEvents: { from, to in try await store.calendarEvents(from: from, to: to) },
                connectGoogle: {
                    modalHost.dismiss()
                    navigator.select(.integrations)
                },
                onCancel: { modalHost.dismiss() },
                onLink: { event in
                    modalHost.dismiss()
                    run(busyKey: PickyHubMeetingsBusy.event) {
                        _ = try await store.link(summary.id, to: event.meetingEvent(untitled: L10n.t("hub.calendar.event.untitled")))
                    }
                }
            )
        }
    }

    /// Opens the time editor; `start` fills it (the linked event's start), else it opens at the meeting's own.
    private func presentTimeEditor(_ summary: PickyMeetingSummary, start: Date?) {
        let modalHost = dependencies.modalHost
        let draft = PickyHubMeetingsPresentation.TimeDraft(meeting: summary, start: start)
        let eventTitle = start != nil ? summary.event?.title : nil
        modalHost.present(width: 440, accessibilityLabel: L10n.t("hub.meetings.time.editor.title")) {
            PickyHubMeetingTimeEditor(
                draft: draft,
                filledFromEvent: eventTitle,
                onCancel: { modalHost.dismiss() },
                onSave: { start in
                    modalHost.dismiss()
                    run(busyKey: PickyHubMeetingsBusy.time) { _ = try await store.edit(summary.id, startedAt: start) }
                }
            )
        }
    }

    private func presentAttendeeEditor(_ summary: PickyMeetingSummary) {
        let modalHost = dependencies.modalHost
        // The list shown is the Google event's until the user saves one that differs.
        let fromCalendar = summary.event?.origin == .google && !summary.people.isEmpty && summary.people == summary.event?.attendees
        modalHost.present(width: 440, accessibilityLabel: L10n.t("hub.meetings.attendees.editor.title")) {
            PickyHubMeetingAttendeeEditor(
                attendees: summary.people,
                fromCalendar: fromCalendar,
                onCancel: { modalHost.dismiss() },
                onSave: { attendees in
                    modalHost.dismiss()
                    run(busyKey: PickyHubMeetingsBusy.attendees) { _ = try await store.edit(summary.id, attendees: attendees) }
                }
            )
        }
    }

    private func presentLocationEditor(_ summary: PickyMeetingSummary) {
        let modalHost = dependencies.modalHost
        // The place shown is the Google event's until the user saves one that differs.
        let fromCalendar = summary.event?.origin == .google && summary.location != nil && summary.location == summary.event?.location
        modalHost.present(width: 440, accessibilityLabel: L10n.t("hub.meetings.location.editor.title")) {
            PickyHubMeetingLocationEditor(
                location: summary.location ?? "",
                fromCalendar: fromCalendar,
                onCancel: { modalHost.dismiss() },
                onSave: { location in
                    modalHost.dismiss()
                    guard location != (summary.location ?? "") else { return }
                    run(busyKey: PickyHubMeetingsBusy.location) { _ = try await store.edit(summary.id, location: location) }
                }
            )
        }
    }

    /// A failed meeting is summarized again when it has a transcript, and transcribed again (with the setting's transcriber) when not.
    private func retryFailed(_ id: String, _ retry: PickyHubMeetingsPresentation.Retry) {
        notesFollowUp.didSummarizeAgain(id)
        run(busyKey: PickyHubMeetingsBusy.retry) {
            switch retry {
            case .summarize: _ = try await store.summarize(id)
            case .retranscribe: _ = try await store.retranscribe(id, transcriber: store.settings?.transcriber ?? PickyMeetingTranscriber.apple)
            }
        }
    }

    /// Opens the confirmation for "피클에 맡기기…" (the card's sheet in the modal host). The command takes exactly the numbers left checked,
    /// all to one Pickle.
    private func presentHandOff(_ summary: PickyMeetingSummary, only number: Int?) {
        guard let detail = store.selectedDetail, detail.id == summary.id else { return }
        let modalHost = dependencies.modalHost
        let folders = handOffFolders
        let presentation = PickyMeetingPresentationBuilder.handoff(
            actions: detail.actions, only: number,
            pinnedFolders: folders?.pinned() ?? [], recentFolders: folders?.recent() ?? []
        )
        guard !presentation.items.isEmpty else { return }
        modalHost.present(width: 400, accessibilityLabel: L10n.t("meeting.handoff.title")) {
            PickyMeetingHandoffSheet(
                presentation: presentation,
                hosting: .hubModal,
                folders: folders,
                onConfirm: { choice in
                    modalHost.dismiss()
                    run { _ = try await store.handOff(summary.id, numbers: choice.numbers, mode: .group, cwd: choice.folder) }
                },
                onCancel: { modalHost.dismiss() }
            )
        }
    }

    /// The speaker count was saved for a meeting that has a transcript: asks whether to transcribe again with it now, and with
    /// which transcriber (it starts on the one the meeting was transcribed with).
    private func askToTranscribeAgain(_ summary: PickyMeetingSummary, speakerCount: Int, interrupts: PickyHubMeetingsPresentation.SpeakerCountFollowUp.Interrupted?) {
        let modalHost = dependencies.modalHost
        let transcriber = PickyHubMeetingsPresentation.defaultRetranscriber(meeting: summary, setting: store.settings?.transcriber)
        modalHost.present(width: 390, accessibilityLabel: L10n.t("hub.meetings.info.speakers.ask.title")) {
            PickyHubMeetingSpeakerCountDialog(
                count: speakerCount > 0 ? speakerCount : nil,
                interrupts: interrupts,
                initialTranscriber: transcriber,
                onLater: { modalHost.dismiss() },
                onTranscribeAgain: { transcriber in
                    modalHost.dismiss()
                    run(busyKey: PickyHubMeetingsBusy.retranscribe) { _ = try await store.retranscribe(summary.id, transcriber: transcriber) }
                }
            )
        }
    }

    private func confirmDeleteMeeting(_ summary: PickyMeetingSummary) {
        let modalHost = dependencies.modalHost
        // A planned meeting of a recurring event: the user may mean every later occurrence, not this one.
        if summary.status == .planned, let seriesRef = summary.event?.seriesRef {
            modalHost.present(width: 390, accessibilityLabel: L10n.t("hub.meetings.delete.confirm.title")) {
                PickyHubPlannedMeetingDeleteDialog(
                    meetingTitle: summary.title,
                    onCancel: { modalHost.dismiss() },
                    onConfirm: { scope in
                        modalHost.dismiss()
                        run(busyKey: PickyHubMeetingsBusy.delete) {
                            switch scope {
                            case .once: try await store.delete(summary.id)
                            // Excluding the series removes its planned meetings, this one included.
                            case .series: try await store.setSeriesExcluded(seriesRef, excluded: true, title: summary.event?.title ?? summary.title)
                            }
                        }
                    }
                )
            }
            return
        }
        modalHost.present(width: 390, accessibilityLabel: L10n.t("hub.meetings.delete.confirm.title")) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.meetings.delete.confirm.title"),
                message: L10n.t("hub.meetings.delete.confirm.message", summary.title),
                confirmTitle: "hub.meetings.delete.confirm.action",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    run(busyKey: PickyHubMeetingsBusy.delete) { try await store.delete(summary.id) }
                }
            )
        }
    }

    private func confirmDeleteAudio(_ summary: PickyMeetingSummary) {
        let modalHost = dependencies.modalHost
        modalHost.present(width: 390, accessibilityLabel: L10n.t("hub.meetings.deleteAudio.confirm.title")) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.meetings.deleteAudio.confirm.title"),
                message: L10n.t("hub.meetings.deleteAudio.confirm.message"),
                confirmTitle: "hub.meetings.deleteAudio.confirm.action",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    run(busyKey: PickyHubMeetingsBusy.deleteAudio) { try await store.deleteAudio(summary.id) }
                }
            )
        }
    }

    /// Runs one command and answers whether it went through, for a caller that keeps the user's words when it did not (the
    /// context and memo editors stay open). A refusal shows above the list, as with `run`.
    private func attempt(busyKey: String, _ work: @escaping () async throws -> Void) async -> Bool {
        busy.insert(busyKey)
        notice = nil
        defer { busy.remove(busyKey) }
        do {
            try await work()
            return true
        } catch {
            notice = .error(PickyHubMeetingsPresentation.errorMessage(error))
            return false
        }
    }

    /// Runs one command. A refusal shows above the list; `busyKey` marks the button that started it until the Host answers.
    private func run(busyKey: String? = nil, _ work: @escaping () async throws -> Void) {
        if let busyKey { busy.insert(busyKey) }
        notice = nil
        Task { @MainActor in
            defer { if let busyKey { busy.remove(busyKey) } }
            do { try await work() } catch { notice = .error(PickyHubMeetingsPresentation.errorMessage(error)) }
        }
    }
}

/// The store's personas as they change, for a dialog the modal host holds: its content is made once, so it reads them here.
private struct PickyHubMeetingPersonasReader<Content: View>: View {
    @ObservedObject var store: PickyMeetingStore
    @ViewBuilder let content: ([PickyMeetingPersona]) -> Content

    var body: some View { content(store.personas) }
}

/// The page's title and its buttons: the two quiet ones that open settings, the file import, and "가상 회의", the one button of the page
/// that starts something now.
struct PickyHubMeetingsPageHeader: View {
    let isCompact: Bool
    let showsImport: Bool
    var isImporting = false
    let onHelpers: () -> Void
    let onSettings: () -> Void
    let onImport: () -> Void
    let onVirtualMeeting: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text("hub.nav.meetings")
                    .pickyFont(size: PickyHubTheme.Typography.pageTitle, weight: .semibold)
                    .tracking(-0.8)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text(isCompact ? "hub.meetings.subtitle.compact" : "hub.meetings.subtitle")
                    .pickyFont(size: PickyHubTheme.Typography.body)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubMeetingSettingsButton(title: "hub.meetings.helpers", systemImage: "wand.and.stars", showsTitle: !isCompact, action: onHelpers)
                PickyHubMeetingSettingsButton(title: "hub.meetings.settings", systemImage: "gearshape", showsTitle: !isCompact, action: onSettings)
                if showsImport {
                    PickyHubButton(title: "hub.meetings.import", role: .secondary, systemImage: "square.and.arrow.down", isBusy: isImporting, action: onImport)
                        .fixedSize()
                }
                PickyHubButton(title: "hub.meetings.virtual.title", role: .primary, systemImage: "bubble.left.and.bubble.right", action: onVirtualMeeting)
                    .fixedSize()
            }
        }
    }
}

/// "회의 도우미" and "회의 설정" in the page header: quiet, because the settings are not the page's job. Each opens Settings at its card
/// (the meeting helpers, the meeting transcriber). In a narrow window only the symbols show, with the name as help and for VoiceOver,
/// so the header keeps room for its subtitle.
private struct PickyHubMeetingSettingsButton: View {
    let title: PickyL10nKey
    let systemImage: String
    var showsTitle = true
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: systemImage)
                    .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                    .accessibilityHidden(true)
                if showsTitle {
                    Text(l10n: title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .foregroundColor(isHovering ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .help(showsTitle ? "" : title.resolved)
        .accessibilityLabel(title.resolved)
        .fixedSize()
    }
}
