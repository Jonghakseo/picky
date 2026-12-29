import SwiftUI

/// The Hub calendar: meetings, Google events, and the events kept in Picky beside the scheduled jobs. The events kept in Picky are read
/// on their own, so they show whatever Google says. Cron is part of Picky (the primary daemon installs and sets it
/// up), so the calendar never waits for it; while its package is still missing only the jobs are absent. The catalog owns installation:
/// a missing job index is an empty set of jobs, not evidence that the package is missing.
struct PickyHubCalendarPage: View {
    let dependencies: PickyHubDependencies
    @ObservedObject private var catalog: PickyHubPluginCatalogViewModel
    @ObservedObject private var reloadController: PickyPluginReloadController
    @ObservedObject private var identity: PickyMainAgentIdentityStore
    @ObservedObject private var meetings: PickyMeetingStore
    @ObservedObject private var localCalendar: PickyLocalCalendarStore
    @State private var result: PickyCronJobReadResult?
    @State private var loadedHistoryInterval: DateInterval?
    @StateObject private var events: PickyHubCalendarEvents
    @State private var recoveryStates: [String: PickyCronJobRecoveryState] = [:]
    @State private var reveal: PickyHubCalendarReveal?
    @State private var busyItems: Set<String> = []
    @State private var itemFailures: [String: String] = [:]

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        _catalog = ObservedObject(wrappedValue: dependencies.pluginCatalog)
        _reloadController = ObservedObject(wrappedValue: dependencies.pluginReloadController)
        _identity = ObservedObject(wrappedValue: dependencies.mainAgentIdentity)
        _meetings = ObservedObject(wrappedValue: dependencies.meetings)
        _localCalendar = ObservedObject(wrappedValue: dependencies.localCalendar)
        _events = StateObject(wrappedValue: PickyHubCalendarEvents(
            meetings: dependencies.meetings, localCalendar: dependencies.localCalendar,
            interval: Calendar.current.dateInterval(of: .weekOfYear, for: Date())!))
    }

    private var plugin: PickyHubPluginItem? { catalog.item(id: "cron") }
    /// Only called, never observed; see `pickyHubTaskWhileActive`.
    private var navigator: PickyHubNavigator { dependencies.navigator }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
                    PickyHubPageHeader(title: "hub.nav.calendar", subtitle: "hub.calendar.subtitle")
                    Button(action: refresh) {
                        Image(systemName: "arrow.clockwise")
                    }
                    .buttonStyle(.borderless)
                    .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                    .help(L10n.t("extensions.cron.jobs.refresh"))
                    .accessibilityLabel(Text("extensions.cron.jobs.refresh"))
                    PickyHubButton(title: "hub.calendar.local.add", systemImage: "plus", action: addLocalEvent)
                        .fixedSize()
                }
                if plugin?.isInstalled == true {
                    PickyHubPluginReloadBanner(controller: reloadController) {
                        Task { await reloadController.reload() }
                    }
                }
                jobsStatus
                if events.localEventsFailed {
                    PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.local.error.read"),
                                         actionTitle: "hub.calendar.google.retry", action: { Task { await events.loadLocal() } })
                }
                PickyHubCronCalendarView(
                    jobs: jobs,
                    items: events.items,
                    itemActions: itemActions,
                    googleStatus: events.googleStatus,
                    connectGoogle: { navigator.select(.integrations) },
                    retryGoogle: { Task { await events.loadGoogle(force: true) } },
                    readPrompt: { occurrence in
                        PickyCronJobContentReader(cronDirectory: reader.jobsURL.deletingLastPathComponent())
                            .readInstructions(for: occurrence.job, executionDate: occurrence.kind == .actual ? occurrence.date : nil)
                    },
                    loadedHistoryInterval: loadedHistoryInterval,
                    onVisibleIntervalChange: { interval in
                        guard interval != events.interval else { return }
                        events.interval = interval
                        refreshJobs()
                        Task { await events.loadGoogle() }
                        Task { await events.loadLocal() }
                    },
                    recovery: recovery,
                    reveal: reveal,
                    keyboardSuspended: { dependencies.modalHost.isPresenting }
                )
                if jobsAreEmpty {
                    emptyJobsHint
                }
            }
            .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
            .padding(.top, PickyHubTheme.Layout.contentTopPadding)
            .padding(.bottom, PickyHubTheme.Spacing.group)
        }
        .pickyHubTaskWhileActive(.calendar) {
            catalog.refresh()
            while !Task.isCancelled {
                refreshJobs()
                // Side by side: a slow read of one never holds back the other.
                async let local: Void = events.loadLocal()
                await events.loadGoogle()
                await local
                do { try await Task.sleep(for: .seconds(30)) }
                catch { return }
            }
        }
        .onChange(of: plugin?.isInstalled) { _, _ in refreshJobs() }
        .onChange(of: localCalendar.changeCount) { _, _ in Task { await events.loadLocal() } }
    }

    // MARK: Jobs

    private var jobs: [PickyCronJobPresentation] {
        if case .jobs(let jobs) = result { return jobs }
        return []
    }

    private var jobsAreEmpty: Bool {
        guard let result else { return false }
        switch result {
        case .missing, .empty: return true
        default: return false
        }
    }

    /// Why jobs are missing from the calendar, when they are: the package is still being put in place, or the job file cannot be read.
    @ViewBuilder private var jobsStatus: some View {
        if let plugin, !plugin.isInstalled {
            switch PickyCronSetupBanner.choose(
                errorMessage: plugin.errorMessage, isBusy: plugin.isBusy,
                conflictOwners: Array(Set(plugin.blockingConflicts.map(\.ownerPath))).sorted(), canRemoveDuplicates: plugin.canRemoveDuplicates
            ) {
            case .failed(let error):
                PickyHubInlineStatus(tone: .error, message: L10n.t("hub.calendar.jobs.setupFailed", error),
                                     actionTitle: "hub.calendar.jobs.retry", action: { catalog.install(plugin) })
            case .duplicate(let owners, let canRemove):
                // Picky does not install Cron next to another copy of its tool; the daemon stops trying until the copy is gone.
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.jobs.duplicate", owners.joined(separator: "\n")),
                                     actionTitle: canRemove ? "hub.plugins.duplicate.remove" : nil,
                                     action: canRemove ? { catalog.removeDuplicates(plugin) } : nil)
            case .settingUp:
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.calendar.jobs.settingUp"))
            }
        } else if plugin == nil {
            PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.unavailable.message"),
                                 actionTitle: "extensions.cron.jobs.refresh", action: refresh)
        } else if let result {
            switch result {
            case .malformed:
                PickyHubInlineStatus(tone: .warning, message: L10n.t("extensions.cron.jobs.malformed.title"),
                                     actionTitle: "extensions.cron.jobs.refresh", action: refresh)
            case .unsupportedVersion:
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.unsupported.message"),
                                     actionTitle: "extensions.cron.jobs.refresh", action: refresh)
            case .unreadable:
                PickyHubInlineStatus(tone: .warning, message: L10n.t("extensions.cron.jobs.unreadable.title"),
                                     actionTitle: "extensions.cron.jobs.refresh", action: refresh)
            case .jobs, .missing, .empty:
                EmptyView()
            }
        }
    }

    /// With no jobs yet, how to make one.
    private var emptyJobsHint: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Text(verbatim: L10n.t("hub.calendar.empty.message", identity.displayName))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button(L10n.t("hub.calendar.conversation", identity.displayName)) { navigator.select(.conversation) }
                .buttonStyle(.borderless)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .fixedSize()
        }
    }

    // MARK: Events kept in Picky

    private func addLocalEvent() {
        let now = Date()
        let form = PickyLocalCalendarEventForm(newOn: PickyLocalCalendarEventForm.defaultDay(showing: events.interval, now: now), now: now)
        let id = PickyLocalCalendarEvent.makeID()
        presentEditor(title: L10n.t("hub.calendar.local.add"), form: form) { [localCalendar] in try await localCalendar.add(id, $0) }
    }

    private func editLocalEvent(_ event: PickyLocalCalendarEvent) {
        presentEditor(title: L10n.t("hub.calendar.local.editor.edit"), form: PickyLocalCalendarEventForm(event)) { [localCalendar] in try await localCalendar.update(event.id, to: $0) }
    }

    /// The calendar goes to the saved event's day when it shows other days, so the event does not seem lost.
    private func presentEditor(title: String, form: PickyLocalCalendarEventForm, save: @escaping (PickyLocalCalendarDraft) async throws -> Void) {
        let modalHost = dependencies.modalHost
        let model = PickyHubCalendarEventEditorModel(form: form, save: save)
        var presentation: UUID?
        presentation = modalHost.present(width: 480, accessibilityLabel: title, canDismiss: { model.allowsClose }) {
            PickyHubCalendarEventEditor(title: title, model: model, onCancel: { modalHost.dismiss() }, onSaved: { draft in
                modalHost.dismiss(ifPresenting: presentation)
                let day = switch draft.time {
                case .timed(let start, _): start
                case .allDay(let firstDay, _): firstDay.start() ?? Date()
                }
                reveal = PickyHubCalendarReveal(day: day)
            })
        }
    }

    private func confirmDeleteLocalEvent(_ event: PickyLocalCalendarEvent) {
        let modalHost = dependencies.modalHost
        let title = L10n.t("hub.calendar.local.delete.confirm.title", event.title)
        modalHost.present(width: 420, accessibilityLabel: title) {
            PickyHubConfirmDialog(
                title: title, message: L10n.t("hub.calendar.local.delete.confirm.message"), confirmTitle: "hub.calendar.local.delete.confirm.action",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    run("local:\(event.id)") { [localCalendar] in try await localCalendar.remove(event.id) }
                }
            )
        }
    }

    private var itemActions: PickyCalendarItemActions {
        let store = meetings
        return PickyCalendarItemActions(
            startRecording: { item in
                // The popover said what happens to a recording in progress (it ends and its notes start), so say so to the Host.
                let switching = store.recordingMeeting != nil
                switch item.kind {
                case .plannedMeeting(let meeting): run(item.id) { _ = try await store.startRecording(meetingID: meeting.id, switchRecording: switching) }
                case .event(let event):
                    run(item.id) { _ = try await store.startRecording(event: event.meetingEvent(untitled: L10n.t("hub.calendar.event.untitled")), switchRecording: switching) }
                case .meeting, .localEvent: break
                }
            },
            setAutoRecord: { meeting, on in run("meeting:\(meeting.id)") { _ = try await store.setAutoRecord(meeting.id, on: on) } },
            planMeeting: { event in run("event:\(event.ref)") { _ = try await store.plan(event.meetingEvent(untitled: L10n.t("hub.calendar.event.untitled"))) } },
            openMeeting: { meeting in
                store.select(meeting.id)
                navigator.select(.meetings)
            },
            openInboxItem: { navigator.showInbox(itemID: $0) },
            editLocalEvent: editLocalEvent,
            deleteLocalEvent: confirmDeleteLocalEvent,
            linkMeeting: { meeting, event in
                run("meeting:\(meeting.id)") { _ = try await store.link(meeting.id, to: event.meetingEvent(untitled: L10n.t("hub.calendar.event.untitled"))) }
            },
            excludeSeries: { item, seriesRef, title in
                PickyHubMeetingSeriesExclusion.confirm(modalHost: dependencies.modalHost, eventTitle: title) {
                    run(item.id) {
                        try await store.setSeriesExcluded(seriesRef, excluded: true, title: title)
                        await events.loadGoogle(force: true)
                    }
                }
            },
            includeSeries: { event in
                guard let seriesRef = event.seriesRef else { return }
                run("event:\(event.ref)") {
                    try await store.setSeriesExcluded(seriesRef, excluded: false)
                    await events.loadGoogle(force: true)
                }
            },
            recording: store.recordingMeeting,
            busy: busyItems,
            failures: itemFailures
        )
    }

    private func run(_ itemID: String, _ work: @escaping () async throws -> Void) {
        guard !busyItems.contains(itemID) else { return }
        busyItems.insert(itemID)
        itemFailures[itemID] = nil
        Task { @MainActor in
            do { try await work() } catch {
                itemFailures[itemID] = error is PickyLocalCalendarError ? PickyLocalCalendarError.message(for: error) : PickyHubMeetingsPresentation.errorMessage(error)
            }
            busyItems.remove(itemID)
        }
    }

    private func refresh() {
        catalog.refresh()
        refreshJobs()
        Task { await events.loadLocal() }
        Task { await events.loadGoogle(force: true) }
    }

    private var reader: PickyCronJobReader {
        PickyCronJobReader(preferences: PickyPiInstallation.preferences(from: dependencies.settingsStore.load()))
    }

    private var recovery: PickyCronJobRecoveryActions {
        PickyCronJobRecoveryActions(
            agentName: identity.displayName, states: recoveryStates,
            ask: askAgent, createFolder: confirmCreateFolder, delete: confirmDelete
        )
    }

    /// Sends the job's facts to the main conversation, as if typed in the Hub composer, then opens it.
    private func askAgent(_ job: PickyCronJobPresentation) {
        let message = PickyCronJobRecovery.askMessage(for: job, cronDirectory: reader.jobsURL.deletingLastPathComponent())
        recoveryStates[job.id] = nil
        let companion = dependencies.companionManager
        Task { @MainActor in
            if await companion.sendDirectMessage(message) {
                navigator.select(.conversation)
            } else {
                recoveryStates[job.id] = .failed(L10n.t("hub.calendar.blocked.askFailed", companion.directMessageError ?? ""))
            }
        }
    }

    private func confirmCreateFolder(_ job: PickyCronJobPresentation) {
        guard let cwd = job.blocker?.cwd else { return }
        let modalHost = dependencies.modalHost
        let title = L10n.t("hub.calendar.blocked.createFolder.confirm.title")
        modalHost.present(width: 420, accessibilityLabel: title) {
            PickyHubConfirmDialog(
                title: title,
                message: L10n.t("hub.calendar.blocked.createFolder.confirm.message", cwd, job.displayName),
                confirmTitle: "hub.calendar.blocked.createFolder.confirm.action", confirmRole: .primary,
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    createFolder(job)
                }
            )
        }
    }

    private func createFolder(_ job: PickyCronJobPresentation) {
        switch PickyCronJobRecovery.createMissingFolder(for: job) {
        case .success: recoveryStates[job.id] = .folderCreated(Date())
        case .failure(.notMissing): recoveryStates[job.id] = nil
        case .failure(.failed(let detail)): recoveryStates[job.id] = .failed(L10n.t("hub.calendar.blocked.folderFailed", detail))
        }
        refreshJobs()
    }

    private func confirmDelete(_ job: PickyCronJobPresentation) {
        let modalHost = dependencies.modalHost
        let title = L10n.t("hub.calendar.blocked.delete.confirm.title", job.displayName)
        modalHost.present(width: 420, accessibilityLabel: title) {
            PickyHubConfirmDialog(
                title: title,
                message: L10n.t("hub.calendar.blocked.delete.confirm.message"),
                confirmTitle: "hub.calendar.blocked.delete",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    delete(job)
                }
            )
        }
    }

    private func delete(_ job: PickyCronJobPresentation) {
        recoveryStates[job.id] = .working
        let client = dependencies.agentClient
        Task { @MainActor in
            switch await PickyCronJobClient.remove(id: job.id, client: client) {
            case .success: recoveryStates[job.id] = nil
            case .failure(let failure): recoveryStates[job.id] = .failed(PickyCronJobRecovery.deletionFailure(failure))
            }
            refreshJobs()
        }
    }

    private func refreshJobs() {
        guard plugin?.isInstalled == true else { result = nil; return }
        result = reader.readCalendar(interval: events.interval)
        loadedHistoryInterval = events.interval
    }
}
