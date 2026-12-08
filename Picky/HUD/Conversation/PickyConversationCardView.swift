//
//  PickyConversationCardView.swift
//  Picky
//
//  Core conversation-style Pickle card container.
//

import AppKit
import SwiftUI
import UniformTypeIdentifiers

enum PickyConversationCardHeightPolicy {
    static let minimumHeight: CGFloat = 320
    static let defaultHeight: CGFloat = 640

    static func resolvedHeight(
        fixedHeight: CGFloat?,
        maxHeight: CGFloat,
        transientGrowth: CGFloat = 0
    ) -> CGFloat {
        let effectiveMaxHeight = max(minimumHeight, maxHeight)
        let baseHeight = max(fixedHeight ?? defaultHeight, minimumHeight)
        return min(baseHeight + max(0, transientGrowth), effectiveMaxHeight)
    }
}

struct PickyConversationCardView: View {
    /// Imperative capability only; the resolver owns projection observation.
    let viewModel: any PickySessionCommands
    /// Stable registry identity for the mounted card. This is the only session
    /// data input in production; legacy tests/previews use the adapter init.
    let sessionStore: PickySessionStore
    private var session: PickyConversationSessionCard {
        guard let session = PickyConversationStoreResolver.card(from: sessionStore) else {
            preconditionFailure("Conversation card requires loaded session metadata")
        }
        return session
    }
    var onArchiveSession: (String) -> Void = { _ in }
    var onClose: () -> Void = { }
    /// Max height the card may grow to before its inner ScrollView starts handling
    /// overflow. Driven by `PickyHUDPlacement.availableCardMaxHeight` so the card
    /// adapts to whatever space remains below the dock's top edge on this monitor.
    /// Defaults to the historical fixed cap for previews/tests that don't wire a
    /// placement provider.
    var maxHeight: CGFloat = PickyHUDPlacement.defaultAvailableCardMaxHeight
    var width: CGFloat = PickyHUDDockLayout.detailWidth
    var fixedHeight: CGFloat?
    var isPreviewMode = false
    var focusRequestID = 0
    /// The user just opened this card; the composer takes focus once.
    var focusComposerOnOpen = false
    var onComposerFocusOnOpenHandled: () -> Void = { }
    /// Bumped by the HUD when Esc outside the composer should stop the run.
    var stopRequestID = 0
    var isCommandShortcutHintVisible = false
    var isOptionModifierPressed = false
    var isUtilityPanelOpen = false
    var onToggleUtilityPanel: () -> Void = { }
    var onInitialContentReady: () -> Void = { }
    /// Test-only observation hook. Production leaves it nil.
    var onConversationViewportHeightChange: ((CGFloat) -> Void)?
    @State private var droppedFilePaths: [String] = []
    @State private var isFileDropTargeted = false
    @State private var showingRewindPicker = false
    /// One mutable Plan owner for both Live Step and the Journal-bound drawer.
    @State private var isTodoExpanded = false
    @State private var planExpansionSessionID: String?
    @State private var composerFocusRequestID = 0
    @State private var transientComposerHeightGrowth: CGFloat = 0
    @State private var composerSendCount = 0
    @State private var backgroundStopError: String?
    @State private var navigationRequest = PickyConversationNavigationRequest()

    init(
        viewModel: any PickySessionCommands,
        sessionStore: PickySessionStore,
        onArchiveSession: @escaping (String) -> Void = { _ in },
        onClose: @escaping () -> Void = { },
        maxHeight: CGFloat = PickyHUDPlacement.defaultAvailableCardMaxHeight,
        width: CGFloat = PickyHUDDockLayout.detailWidth,
        fixedHeight: CGFloat? = nil,
        isPreviewMode: Bool = false,
        focusRequestID: Int = 0,
        focusComposerOnOpen: Bool = false,
        onComposerFocusOnOpenHandled: @escaping () -> Void = { },
        stopRequestID: Int = 0,
        isCommandShortcutHintVisible: Bool = false,
        isOptionModifierPressed: Bool = false,
        isUtilityPanelOpen: Bool = false,
        onToggleUtilityPanel: @escaping () -> Void = { },
        onInitialContentReady: @escaping () -> Void = { },
        onConversationViewportHeightChange: ((CGFloat) -> Void)? = nil
    ) {
        self.viewModel = viewModel
        self.stopRequestID = stopRequestID
        self.sessionStore = sessionStore
        self.onArchiveSession = onArchiveSession
        self.onClose = onClose
        self.maxHeight = maxHeight
        self.width = width
        self.fixedHeight = fixedHeight
        self.isPreviewMode = isPreviewMode
        self.focusRequestID = focusRequestID
        self.focusComposerOnOpen = focusComposerOnOpen
        self.onComposerFocusOnOpenHandled = onComposerFocusOnOpenHandled
        self.isCommandShortcutHintVisible = isCommandShortcutHintVisible
        self.isOptionModifierPressed = isOptionModifierPressed
        self.isUtilityPanelOpen = isUtilityPanelOpen
        self.onToggleUtilityPanel = onToggleUtilityPanel
        self.onInitialContentReady = onInitialContentReady
        self.onConversationViewportHeightChange = onConversationViewportHeightChange
    }

    /// Compatibility entry point for existing unit tests and previews. Runtime
    /// HUD composition always uses the stable registry-store initializer above.
    init(
        viewModel: any PickySessionCommands,
        session: PickyConversationSessionCard,
        onArchiveSession: @escaping (String) -> Void = { _ in },
        onClose: @escaping () -> Void = { },
        maxHeight: CGFloat = PickyHUDPlacement.defaultAvailableCardMaxHeight,
        width: CGFloat = PickyHUDDockLayout.detailWidth,
        fixedHeight: CGFloat? = nil,
        isPreviewMode: Bool = false,
        focusRequestID: Int = 0,
        isCommandShortcutHintVisible: Bool = false,
        isOptionModifierPressed: Bool = false,
        isUtilityPanelOpen: Bool = false,
        onToggleUtilityPanel: @escaping () -> Void = { },
        onInitialContentReady: @escaping () -> Void = { },
        onConversationViewportHeightChange: ((CGFloat) -> Void)? = nil
    ) {
        self.init(
            viewModel: viewModel,
            sessionStore: PickyConversationStoreResolver.legacyStore(for: session),
            onArchiveSession: onArchiveSession,
            onClose: onClose,
            maxHeight: maxHeight,
            width: width,
            fixedHeight: fixedHeight,
            isPreviewMode: isPreviewMode,
            focusRequestID: focusRequestID,
            isCommandShortcutHintVisible: isCommandShortcutHintVisible,
            isOptionModifierPressed: isOptionModifierPressed,
            isUtilityPanelOpen: isUtilityPanelOpen,
            onToggleUtilityPanel: onToggleUtilityPanel,
            onInitialContentReady: onInitialContentReady,
            onConversationViewportHeightChange: onConversationViewportHeightChange
        )
    }

    var body: some View {
        let _ = PickyPerf.event("conversation_card_body")
        let effectiveMaxHeight = max(PickyConversationCardHeightPolicy.minimumHeight, maxHeight)
        let resolvedHeight = PickyConversationCardHeightPolicy.resolvedHeight(
            fixedHeight: fixedHeight,
            maxHeight: effectiveMaxHeight,
            transientGrowth: transientComposerHeightGrowth
        )
        let focusStackHeightTier = PickyConversationFocusStackHeightTier(availableHeight: resolvedHeight)

        chatContent(
            fillsAvailableHeight: true,
            heightTier: focusStackHeightTier
        )
        .frame(width: PickyHUDDockLayout.detailContentWidth(for: width), alignment: .topLeading)
        .padding(.horizontal, PickyHUDDockLayout.detailHorizontalPadding)
        .padding(.vertical, 12)
        .frame(width: width, height: resolvedHeight, alignment: .top)
        // Max height comes from PickyHUDPlacement (per-panel, reactive). The card
        // keeps one stable default height while Focus Stack chapters disclose or
        // collapse; PickyConversationListView's ScrollView absorbs content changes.
        // User-resized heights still override the default and remain screen-clamped.
        .frame(
            minHeight: PickyConversationCardHeightPolicy.minimumHeight,
            maxHeight: effectiveMaxHeight,
            alignment: .top
        )
        // The maxHeight frame above is a flexible frame. In the vertical HUD the
        // card lives in an HStack(alignment: .top) next to the dock rail, which
        // proposes the (taller) rail height to the card. Without this insulation
        // the flexible frame stretches up to effectiveMaxHeight and top-aligns the
        // content, leaving an empty bordered gap below the composer whenever the
        // resolved card height is shorter than the dock. fixedSize pins the card
        // to its ideal (content- or user-resized) height so it never stretches to
        // match the rail; the maxHeight above still caps growth for scroll.
        .fixedSize(horizontal: false, vertical: true)
        // During first hover the NSPanel grows after SwiftUI reports the measured
        // content size. Without clipping, children can render past the temporary
        // card frame while ScrollView/TextEditor settle into their final layout.
        .clipped()
        .background(cardBackground)
        .contentShape(Rectangle())
        .environment(\.pickyHUDDetailWidth, width)
        .onDrop(of: PickyConversationFileDrop.acceptedTypeIdentifiers, isTargeted: $isFileDropTargeted, perform: handleFileDrop)
        .sheet(isPresented: $showingRewindPicker) {
            PickyRewindPickerView(session: session, commands: viewModel)
        }
    }

    private func chatContent(
        fillsAvailableHeight: Bool,
        heightTier: PickyConversationFocusStackHeightTier
    ) -> some View {
        let plan = PickyConversationPlanProjection(
            metaStore: sessionStore.metaStore,
            todoStore: sessionStore.todoStore
        )
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: DS.Spacing.xs) {
                PickyConversationHeaderView(
                    viewModel: viewModel,
                    metaStore: sessionStore.metaStore,
                    onArchiveSession: onArchiveSession,
                    onClose: onClose,
                    isCommandShortcutHintVisible: isCommandShortcutHintVisible,
                    onRewind: { showingRewindPicker = true }
                )
                if PickyConversationContextLineView.hasContent(for: PickyConversationContextProjection(
                    metaStore: sessionStore.metaStore,
                    artifactStore: sessionStore.artifactStore
                )) {
                    PickyConversationContextLineView(
                        viewModel: viewModel,
                        metaStore: sessionStore.metaStore,
                        artifactStore: sessionStore.artifactStore
                    )
                }
                PickyConversationLiveStepZone(
                    metaStore: sessionStore.metaStore,
                    todoStore: sessionStore.todoStore,
                    extensionUiStore: sessionStore.extensionUiStore,
                    isTodoExpanded: $isTodoExpanded,
                    onToggleTodo: { toggleTodo(plan) },
                    onGoToQuestion: { requestNavigation(.question(requestID: $0)) }
                )
            }
            // The 4pt header/context gap forms one chrome group. A 12pt break
            // separates that group from the transcript, while 8pt keeps the
            // composer visually connected. The list retains its own 2pt content
            // inset; it is transcript-internal spacing rather than card chrome.
            .padding(.bottom, DS.Spacing.md)

            PickyConversationListView(
                session: session,
                viewModel: viewModel,
                conversationStore: sessionStore.conversationStore,
                toolStore: sessionStore.toolStore,
                isCommandShortcutHintVisible: isCommandShortcutHintVisible,
                fillsAvailableHeight: fillsAvailableHeight,
                hasProgressOverlay: false,
                navigationRequest: navigationRequest,
                onViewportHeightChanged: onConversationViewportHeightChange,
                onInitialBottomPinReady: onInitialContentReady
            )
            // Keep the Journal's proposed height identical across disclosure.
            // The overlay reaches upward through the fixed 12pt chrome gap so
            // the full-width list joins Live Step without entering layout.
            .overlay(alignment: .topLeading) {
                GeometryReader { journalProxy in
                    PickyConversationLiveStepTodoDrawer(
                        plan: plan,
                        isExpanded: $isTodoExpanded
                    )
                    .frame(width: journalProxy.size.width, alignment: .top)
                    .frame(
                        maxHeight: journalProxy.size.height + DS.Spacing.md,
                        alignment: .top
                    )
                    .clipped()
                    .offset(y: -DS.Spacing.md)
                }
            }
            .padding(.bottom, DS.Spacing.sm)

            PickyRuntimeRecoveryBanner(metaStore: sessionStore.metaStore, commands: viewModel)
            PickyPromptCacheExpiryNotice(metaStore: sessionStore.metaStore, commands: viewModel, composerSendCount: composerSendCount)

            // Stable sibling: detail mutations invalidate this narrow owner, not the editor.
            PickyRunningTaskFooterView(
                store: sessionStore,
                maxListHeight: max(76, min(180,
                    PickyConversationCardHeightPolicy.resolvedHeight(
                        fixedHeight: fixedHeight, maxHeight: maxHeight,
                        transientGrowth: transientComposerHeightGrowth) * 0.27
                    - 55 - transientComposerHeightGrowth)),
                compact: PickyConversationCardHeightPolicy.resolvedHeight(
                    fixedHeight: fixedHeight, maxHeight: maxHeight,
                    transientGrowth: transientComposerHeightGrowth) < 440,
                bottomSpacing: DS.Spacing.space2
            )

            PickyRewindUndoRow(sessionID: session.id, commands: viewModel)

            PickyConversationComposerView(
                metaStore: sessionStore.metaStore,
                conversationStore: sessionStore.conversationStore,
                queueStore: sessionStore.queueStore,
                viewModel: viewModel,
                droppedFilePaths: $droppedFilePaths,
                isFileDropTargeted: isFileDropTargeted,
                focusRequestID: focusRequestID &+ composerFocusRequestID,
                focusOnOpen: focusComposerOnOpen,
                onFocusOnOpenHandled: onComposerFocusOnOpenHandled,
                stopRequestID: stopRequestID,
                focusStackHeightTier: heightTier,
                isUtilityPanelOpen: isUtilityPanelOpen,
                isCommandShortcutHintVisible: isCommandShortcutHintVisible,
                isOptionModifierPressed: isOptionModifierPressed,
                sharedStopError: $backgroundStopError,
                stopErrorInShelf: false,
                // Roughly 40% of the card, so the floating list never swallows
                // the whole transcript.
                scheduledPanelMaxHeight: PickyConversationCardHeightPolicy.resolvedHeight(
                    fixedHeight: fixedHeight,
                    maxHeight: maxHeight,
                    transientGrowth: transientComposerHeightGrowth
                ) * 0.4,
                onToggleUtilityPanel: onToggleUtilityPanel,
                onRequestRewind: { showingRewindPicker = true },
                onTransientHeightChange: { growth in
                    guard abs(transientComposerHeightGrowth - growth) > 0.5 else { return }
                    transientComposerHeightGrowth = growth
                },
                onMessageSent: { composerSendCount &+= 1 }
            )
        }
        .onAppear { synchronizePlanExpansion(plan) }
        .onChange(of: plan) { _, nextPlan in synchronizePlanExpansion(nextPlan) }
        .onChange(of: plan.sessionID) { _, _ in
            transientComposerHeightGrowth = 0
            backgroundStopError = nil
        }
        .onChange(of: plan.status) { _, status in
            if PickyComposerStopPolicy.stopErrorExpires(at: status) { backgroundStopError = nil }
        }
    }

    private func synchronizePlanExpansion(_ plan: PickyConversationPlanProjection) {
        if planExpansionSessionID != plan.sessionID {
            planExpansionSessionID = plan.sessionID
            isTodoExpanded = plan.todoPresentation.map {
                viewModel.isTodoProgressExpanded(sessionID: plan.sessionID, isComplete: $0.isComplete)
            } ?? false
        }
        guard PickyConversationPlanDrawerPolicy.shouldCollapse(plan) else { return }
        let wasExpanded = isTodoExpanded
        isTodoExpanded = false
        viewModel.setTodoProgressExpanded(false, sessionID: plan.sessionID)
        guard wasExpanded else { return }
        // When Todo data is cleared, the Plan opener is no longer actionable,
        // so move focus to the stable editor.
        composerFocusRequestID &+= 1
    }

    private func toggleTodo(_ plan: PickyConversationPlanProjection) {
        if isTodoExpanded {
            closeTodo(plan)
        } else {
            openTodo(plan)
        }
    }

    private func openTodo(_ plan: PickyConversationPlanProjection) {
        guard !PickyConversationPlanDrawerPolicy.shouldCollapse(plan) else { return }
        isTodoExpanded = true
        viewModel.setTodoProgressExpanded(true, sessionID: plan.sessionID)
    }

    private func closeTodo(_ plan: PickyConversationPlanProjection) {
        isTodoExpanded = false
        viewModel.setTodoProgressExpanded(false, sessionID: plan.sessionID)
    }

    private func requestNavigation(_ target: PickyConversationNavigationTarget) {
        navigationRequest.request(target)
    }

    private func handleFileDrop(_ providers: [NSItemProvider]) -> Bool {
        let fileProviders = providers.filter { PickyConversationFileDrop.acceptsDrop($0) }
        guard !fileProviders.isEmpty else { return false }

        Task {
            let paths = await PickyConversationFileDrop.filePaths(from: fileProviders)
            guard !paths.isEmpty else { return }
            await MainActor.run {
                droppedFilePaths.append(contentsOf: paths)
            }
        }
        return true
    }

    private var cardBackground: some View {
        RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
            .fill(DS.Colors.Card.background.opacity(cardBackgroundOpacity))
            .overlay(
                RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
                    .stroke(cardBorderColor, lineWidth: isFileDropTargeted ? 1.3 : 1)
            )
            .shadow(color: .black.opacity(cardShadowOpacity), radius: PickyHUDExpansion.cardShadowRadius, y: PickyHUDExpansion.cardShadowYOffset)
    }

    /// Relative to the card's own fill, which is 95% opaque without a theme: a preview draws 82%.
    private var cardBackgroundOpacity: Double {
        isPreviewMode ? 0.82 / 0.95 : 1
    }

    private var cardShadowOpacity: Double {
        PickyHUDExpansion.cardShadowOpacity * (isPreviewMode ? 0.45 : 1)
    }

    private var cardBorderColor: Color {
        if isFileDropTargeted { return DS.Colors.accentText.opacity(0.85) }
        return statusColor.opacity(isPreviewMode ? 0.28 : 0.58)
    }

    private var statusColor: Color {
        switch session.status {
        case .running:
            return DS.Colors.PickleStatus.running
        case .completed:
            return DS.Colors.PickleStatus.completed
        case .waiting_for_input:
            return DS.Colors.PickleStatus.waiting
        case .failed:
            return DS.Colors.PickleStatus.failed
        case .blocked:
            return DS.Colors.PickleStatus.blocked
        case .queued, .cancelled:
            return DS.Colors.textTertiary
        }
    }
}

enum PickyConversationFileDrop {
    static let fileURLType = UTType.fileURL.identifier
    static let imageType = UTType.image.identifier
    static let acceptedTypeIdentifiers = [fileURLType, imageType]

    private static let preferredImageTypeIdentifiers = [
        UTType.png.identifier,
        UTType.jpeg.identifier,
        UTType.tiff.identifier,
    ]

    static func acceptsDrop(_ provider: NSItemProvider) -> Bool {
        acceptsFileURL(provider) || imageTypeIdentifier(for: provider) != nil
    }

    static func acceptsFileURL(_ provider: NSItemProvider) -> Bool {
        provider.hasItemConformingToTypeIdentifier(fileURLType)
    }

    static func filePaths(from providers: [NSItemProvider], destinationDirectory: URL? = nil) async -> [String] {
        var paths: [String] = []
        for provider in providers {
            if let path = await filePath(from: provider) {
                paths.append(path)
                continue
            }
            if let path = await imageFilePath(from: provider, destinationDirectory: destinationDirectory) {
                paths.append(path)
            }
        }
        return paths
    }

    private static func filePath(from provider: NSItemProvider) async -> String? {
        guard acceptsFileURL(provider) else { return nil }
        return await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: fileURLType, options: nil) { item, error in
                guard error == nil else {
                    continuation.resume(returning: nil)
                    return
                }
                continuation.resume(returning: filePath(fromDropItem: item))
            }
        }
    }

    private static func imageFilePath(from provider: NSItemProvider, destinationDirectory: URL?) async -> String? {
        guard let typeIdentifier = imageTypeIdentifier(for: provider) else { return nil }
        if let path = await imageFilePathFromFileRepresentation(
            provider,
            typeIdentifier: typeIdentifier,
            destinationDirectory: destinationDirectory
        ) {
            return path
        }
        if let path = await imageFilePathFromDataRepresentation(
            provider,
            typeIdentifier: typeIdentifier,
            destinationDirectory: destinationDirectory
        ) {
            return path
        }
        return await imageFilePathFromItem(
            provider,
            typeIdentifier: typeIdentifier,
            destinationDirectory: destinationDirectory
        )
    }

    private static func imageFilePathFromFileRepresentation(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        destinationDirectory: URL?
    ) async -> String? {
        let suggestedName = provider.suggestedName
        return await withCheckedContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { sourceURL, error in
                guard error == nil, let sourceURL else {
                    continuation.resume(returning: nil)
                    return
                }
                do {
                    let destinationURL = try copyImageFile(
                        from: sourceURL,
                        typeIdentifier: typeIdentifier,
                        suggestedName: suggestedName,
                        destinationDirectory: destinationDirectory
                    )
                    continuation.resume(returning: destinationURL.path)
                } catch {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    private static func imageFilePathFromDataRepresentation(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        destinationDirectory: URL?
    ) async -> String? {
        let suggestedName = provider.suggestedName
        return await withCheckedContinuation { continuation in
            provider.loadDataRepresentation(forTypeIdentifier: typeIdentifier) { data, error in
                guard error == nil, let data else {
                    continuation.resume(returning: nil)
                    return
                }
                do {
                    let destinationURL = try writeImageData(
                        data,
                        typeIdentifier: typeIdentifier,
                        suggestedName: suggestedName,
                        destinationDirectory: destinationDirectory
                    )
                    continuation.resume(returning: destinationURL.path)
                } catch {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    private static func imageFilePathFromItem(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        destinationDirectory: URL?
    ) async -> String? {
        let suggestedName = provider.suggestedName
        return await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: typeIdentifier, options: nil) { item, error in
                guard error == nil else {
                    continuation.resume(returning: nil)
                    return
                }
                do {
                    if let sourceURL = fileURL(fromDropItem: item) {
                        let destinationURL = try copyImageFile(
                            from: sourceURL,
                            typeIdentifier: typeIdentifier,
                            suggestedName: suggestedName,
                            destinationDirectory: destinationDirectory
                        )
                        continuation.resume(returning: destinationURL.path)
                        return
                    }
                    guard let data = imageData(fromDropItem: item) else {
                        continuation.resume(returning: nil)
                        return
                    }
                    let destinationURL = try writeImageData(
                        data,
                        typeIdentifier: typeIdentifier,
                        suggestedName: suggestedName,
                        destinationDirectory: destinationDirectory
                    )
                    continuation.resume(returning: destinationURL.path)
                } catch {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    private static func imageTypeIdentifier(for provider: NSItemProvider) -> String? {
        for typeIdentifier in preferredImageTypeIdentifiers where provider.registeredTypeIdentifiers.contains(typeIdentifier) {
            return typeIdentifier
        }
        if let registeredImageType = provider.registeredTypeIdentifiers.first(where: { identifier in
            UTType(identifier)?.conforms(to: .image) == true
        }) {
            return registeredImageType
        }
        return provider.hasItemConformingToTypeIdentifier(imageType) ? imageType : nil
    }

    private static func filePath(fromDropItem item: Any?) -> String? {
        if let url = fileURL(fromDropItem: item) { return url.path }
        if let string = item as? String { return filePath(fromDropString: string) }
        if let string = item as? NSString { return filePath(fromDropString: string as String) }
        if let data = item as? Data {
            if let url = URL(dataRepresentation: data, relativeTo: nil), url.isFileURL {
                return url.path
            }
            if let string = String(data: data, encoding: .utf8) {
                return filePath(fromDropString: string)
            }
        }
        return nil
    }

    private static func fileURL(fromDropItem item: Any?) -> URL? {
        if let url = item as? URL, url.isFileURL { return url }
        if let url = item as? NSURL, url.isFileURL { return url as URL }
        return nil
    }

    private static func imageData(fromDropItem item: Any?) -> Data? {
        if let data = item as? Data { return data }
        if let image = item as? NSImage,
           let tiffData = image.tiffRepresentation,
           let bitmap = NSBitmapImageRep(data: tiffData) {
            return bitmap.representation(using: .png, properties: [:])
        }
        return nil
    }

    private static func copyImageFile(
        from sourceURL: URL,
        typeIdentifier: String,
        suggestedName: String?,
        destinationDirectory: URL?
    ) throws -> URL {
        let destinationURL = try makeDestinationURL(
            typeIdentifier: typeIdentifier,
            suggestedName: suggestedName,
            sourceURL: sourceURL,
            destinationDirectory: destinationDirectory
        )
        try FileManager.default.copyItem(at: sourceURL, to: destinationURL)
        return destinationURL
    }

    /// Saves image data where dropped images go, with the same naming, for an
    /// image that arrives another way (Paste).
    static func writeAttachmentImage(
        _ data: Data,
        typeIdentifier: String,
        suggestedName: String?,
        destinationDirectory: URL? = nil
    ) throws -> URL {
        try writeImageData(data, typeIdentifier: typeIdentifier, suggestedName: suggestedName, destinationDirectory: destinationDirectory)
    }

    private static func writeImageData(
        _ data: Data,
        typeIdentifier: String,
        suggestedName: String?,
        destinationDirectory: URL?
    ) throws -> URL {
        let destinationURL = try makeDestinationURL(
            typeIdentifier: typeIdentifier,
            suggestedName: suggestedName,
            sourceURL: nil,
            destinationDirectory: destinationDirectory
        )
        try data.write(to: destinationURL, options: .atomic)
        return destinationURL
    }

    private static func makeDestinationURL(
        typeIdentifier: String,
        suggestedName: String?,
        sourceURL: URL?,
        destinationDirectory: URL?
    ) throws -> URL {
        let directory = try preparedDestinationDirectory(destinationDirectory)
        let basename = sanitizedBaseName(from: suggestedName)
        let filenameExtension = preferredFilenameExtension(
            typeIdentifier: typeIdentifier,
            suggestedName: suggestedName,
            sourceURL: sourceURL
        )
        return directory.appendingPathComponent("\(basename)-\(UUID().uuidString).\(filenameExtension)")
    }

    private static func preparedDestinationDirectory(_ destinationDirectory: URL?) throws -> URL {
        let directory = destinationDirectory ?? FileManager.default.temporaryDirectory.appendingPathComponent("PickyDroppedImages", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    private static func sanitizedBaseName(from suggestedName: String?) -> String {
        guard let suggestedName = suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !suggestedName.isEmpty else {
            return "picky-drop"
        }
        let lastPathComponent = (suggestedName as NSString).lastPathComponent
        let base = (lastPathComponent as NSString).deletingPathExtension
        let rawBase = base.isEmpty ? lastPathComponent : base
        let invalidCharacters = CharacterSet(charactersIn: "/\\:\0").union(.newlines)
        let cleaned = rawBase.components(separatedBy: invalidCharacters).joined(separator: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return "picky-drop" }
        return String(cleaned.prefix(80))
    }

    private static func preferredFilenameExtension(typeIdentifier: String, suggestedName: String?, sourceURL: URL?) -> String {
        let candidates = [
            sourceURL?.pathExtension,
            suggestedName.map { ($0 as NSString).pathExtension },
            UTType(typeIdentifier)?.preferredFilenameExtension,
            "png",
        ]
        for candidate in candidates {
            if let sanitizedExtension = sanitizedFilenameExtension(candidate) {
                return sanitizedExtension
            }
        }
        return "png"
    }

    private static func sanitizedFilenameExtension(_ filenameExtension: String?) -> String? {
        guard let filenameExtension = filenameExtension?.trimmingCharacters(in: .whitespacesAndNewlines),
              !filenameExtension.isEmpty else {
            return nil
        }
        let cleaned = filenameExtension.filter { $0.isLetter || $0.isNumber }
        guard !cleaned.isEmpty else { return nil }
        return String(cleaned.prefix(12)).lowercased()
    }

    private static func filePath(fromDropString string: String) -> String? {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "\0")))
        if let url = URL(string: trimmed), url.isFileURL { return url.path }
        if trimmed.hasPrefix("/") { return trimmed }
        return nil
    }
}
