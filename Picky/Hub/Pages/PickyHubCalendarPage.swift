import SwiftUI

/// The catalog owns installation. A missing job index is an empty calendar, not
/// evidence that the plugin is missing; never infer installation from jobs.json.
struct PickyHubCalendarPage: View {
    let dependencies: PickyHubDependencies
    @ObservedObject private var catalog: PickyHubPluginCatalogViewModel
    @ObservedObject private var reloadController: PickyPluginReloadController
    @ObservedObject private var identity: PickyMainAgentIdentityStore
    @State private var result: PickyCronJobReadResult?
    @State private var loadedHistoryInterval: DateInterval?
    @State private var visibleInterval = Calendar.current.dateInterval(of: .weekOfYear, for: Date())!
    @State private var recoveryStates: [String: PickyCronJobRecoveryState] = [:]

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        _catalog = ObservedObject(wrappedValue: dependencies.pluginCatalog)
        _reloadController = ObservedObject(wrappedValue: dependencies.pluginReloadController)
        _identity = ObservedObject(wrappedValue: dependencies.mainAgentIdentity)
    }

    private var plugin: PickyHubPluginItem? { catalog.item(id: "cron") }
    /// Only called, never observed; see `pickyHubTaskWhileActive`.
    private var navigator: PickyHubNavigator { dependencies.navigator }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                HStack(alignment: .top) {
                    PickyHubPageHeader(title: "hub.nav.calendar", subtitle: "hub.calendar.subtitle")
                    Button(action: refresh) {
                        Image(systemName: "arrow.clockwise")
                    }
                    .buttonStyle(.borderless)
                    .help(L10n.t("extensions.cron.jobs.refresh"))
                    .accessibilityLabel(Text("extensions.cron.jobs.refresh"))
                }
                if let plugin {
                    if let error = plugin.errorMessage {
                        PickyHubInlineStatus(tone: .error, message: error)
                    }
                    if plugin.isInstalled {
                        PickyHubPluginReloadBanner(controller: reloadController) {
                            Task { await reloadController.reload() }
                        }
                        installedContent
                    } else {
                        installation(plugin)
                    }
                } else {
                    PickyHubEmptyState(
                        systemImage: "exclamationmark.triangle", title: "hub.calendar.unavailable",
                        message: "hub.calendar.unavailable.message", actionTitle: "extensions.cron.jobs.refresh",
                        action: refresh
                    )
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
                do { try await Task.sleep(for: .seconds(30)) }
                catch { return }
            }
        }
        .onChange(of: plugin?.isInstalled) { _, _ in refreshJobs() }
    }

    private func installation(_ plugin: PickyHubPluginItem) -> some View {
        VStack(spacing: PickyHubTheme.Spacing.group) {
            PickyHubEmptyState(
                systemImage: "calendar.badge.plus", title: "hub.calendar.install.title",
                message: "hub.calendar.install.message"
            )
            VStack(spacing: PickyHubTheme.Spacing.related) {
                Text(plugin.title)
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                Text(plugin.plugin.source)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .textSelection(.enabled)
                PickyHubButton(
                    title: plugin.errorMessage == nil ? "hub.calendar.install.action" : "hub.calendar.install.retry",
                    isBusy: plugin.isBusy, isEnabled: plugin.canInstall && !plugin.isBusy
                ) { catalog.install(plugin) }
                if let progress = plugin.progressMessage {
                    Text(progress).foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                Text("hub.calendar.install.note")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            .frame(maxWidth: .infinity)
        }
    }

    @ViewBuilder private var installedContent: some View {
        switch result {
        case nil:
            ProgressView().frame(maxWidth: .infinity)
        case .missing, .empty:
            PickyHubEmptyState(
                systemImage: "calendar",
                literalTitle: L10n.t("hub.calendar.empty.title"),
                literalMessage: L10n.t("hub.calendar.empty.message", identity.displayName),
                literalActionTitle: L10n.t("hub.calendar.conversation", identity.displayName),
                action: { navigator.select(.conversation) }
            )
        case .jobs(let jobs):
            PickyHubCronCalendarView(
                jobs: jobs,
                readPrompt: { occurrence in
                    PickyCronJobContentReader(cronDirectory: reader.jobsURL.deletingLastPathComponent())
                        .readInstructions(for: occurrence.job, executionDate: occurrence.kind == .actual ? occurrence.date : nil)
                },
                loadedHistoryInterval: loadedHistoryInterval,
                onVisibleIntervalChange: { interval in
                    guard interval != visibleInterval else { return }
                    visibleInterval = interval
                    refreshJobs()
                },
                recovery: recovery
            )
        case .malformed:
            readError("extensions.cron.jobs.malformed.title", "extensions.cron.jobs.malformed.description")
        case .unsupportedVersion:
            readError("hub.calendar.unsupported", "hub.calendar.unsupported.message")
        case .unreadable:
            readError("extensions.cron.jobs.unreadable.title", "extensions.cron.jobs.unreadable.description")
        }
    }

    private func readError(_ title: LocalizedStringKey, _ message: LocalizedStringKey) -> some View {
        PickyHubEmptyState(
            systemImage: "exclamationmark.triangle", title: title, message: message,
            actionTitle: "extensions.cron.jobs.refresh", action: refresh
        )
    }

    private func refresh() {
        catalog.refresh()
        refreshJobs()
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
                message: L10n.t("hub.calendar.blocked.createFolder.confirm.message", cwd, job.name),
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
        let title = L10n.t("hub.calendar.blocked.delete.confirm.title", job.name)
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
        result = reader.readCalendar(interval: visibleInterval)
        loadedHistoryInterval = visibleInterval
    }
}
