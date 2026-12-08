//
//  PickyVaultRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the production Vault (인증 정보) surfaces: the Hub page (list, empty, not connected), the Add and detail
//  dialogs (a token, a web login with and without an OTP), the OTP dialog, the approval question for a request, a login typed into a
//  page, and an OTP registration, and the corner card of a waiting use. They mount the production
//  views with fixed fixtures. Writes PNGs only when `PICKY_VAULT_GALLERY_OUTPUT` names an output directory, e.g. by
//  `TEST_RUNNER_PICKY_VAULT_GALLERY_OUTPUT=/private/tmp/vault xcodebuild test -only-testing:PickyTests/PickyVaultRenderGalleryTests`.
//  A render shows the static appearance; it does not prove a menu, a switch, a countdown, or focus.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyVaultRenderGalleryTests {
    private static let renderScale: CGFloat = 2
    private static let now = Date()

    private struct Scene {
        let name: String
        let width: CGFloat
        var fontScale: CGFloat = 1
        var backdrop: Backdrop = .hub
        let content: () -> AnyView
    }

    private enum Backdrop { case hub, hud, desktop }

    // MARK: Fixtures

    private func target(_ hosts: [String], prefix: String = "Bearer ", methods: [String]? = nil, paths: [String]? = nil) -> PickyVaultTarget {
        PickyVaultTarget(hosts: hosts, header: "Authorization", prefix: prefix, methods: methods, pathPrefixes: paths)
    }

    private func items() -> [PickyVaultItem] {
        let created = Self.now.addingTimeInterval(-86_400 * 30)
        return [
            PickyVaultItem(id: "sentry", name: "Sentry API", target: target(["sentry.io"], methods: ["GET", "POST"], paths: ["/api/0/"]), subject: .both, approval: .direct, createdAt: created, lastUsedAt: Self.now.addingTimeInterval(-12 * 60)),
            PickyVaultItem(id: "linear", name: "Linear API", target: target(["api.linear.app"], prefix: ""), subject: .pickle, approval: .notify, notifySeconds: 5, createdAt: created, lastUsedAt: Self.now.addingTimeInterval(-86_400)),
            PickyVaultItem(id: "github", name: "GitHub 개인 토큰", target: target(["api.github.com", "uploads.github.com"]), subject: .main, approval: .ask, createdAt: created, lastUsedAt: Self.now.addingTimeInterval(-3 * 86_400)),
            PickyVaultItem(id: "datadog", name: "Datadog", target: target(["api.datadoghq.com"]), subject: .both, approval: .ask, askTimeoutSeconds: 30, createdAt: created),
            PickyVaultItem(id: "figma", name: "Figma API", target: target(["api.figma.com"]), enabled: false, subject: .both, approval: .ask, createdAt: created),
            PickyVaultItem(id: "eleven", name: "ElevenLabs", target: target([], prefix: ""), subject: .both, approval: .notify, notifySeconds: 5, createdAt: created, lastUsedAt: Self.now.addingTimeInterval(-2 * 3600), note: "영상 나레이션 음성을 만들 때. 목소리는 Rachel을 써요."),
            PickyVaultItem(id: "aws", name: "AWS 콘솔", kind: .login, target: PickyVaultTarget(hosts: ["signin.aws.amazon.com"], username: "ops@example.com"), subject: .both, approval: .ask, otp: PickyVaultOtpSettings(approval: .ask, notifySeconds: 5), createdAt: created, lastUsedAt: Self.now.addingTimeInterval(-40 * 60)),
            PickyVaultItem(id: "admin", name: "사내 어드민", kind: .login, target: PickyVaultTarget(hosts: ["admin.example.com"], username: "me@example.com"), subject: .main, approval: .notify, createdAt: created),
        ]
    }

    /// `withoutValue`: ids of items whose value this Mac lacks (every other item has one, and a login with an OTP has its seed).
    private func store(items: [PickyVaultItem], grants: [PickyVaultGrant] = [], notices: [PickyVaultNotice] = [], withoutValue: Set<String> = [], connected: Bool = true, snapshot: Bool = true) -> PickyVaultStore {
        let values = PickyVaultInMemoryValueStore()
        for item in items where !withoutValue.contains(item.id) {
            try? values.write("value", itemID: item.id, slot: item.kind == .login ? .password : .token)
            if item.otp != nil { try? values.write(Self.otp.normalizedLink, itemID: item.id, slot: .otp) }
        }
        let store = PickyVaultStore(environment: .init(send: { _ in }, log: { _ in }, values: values))
        if connected { store.connectionStarted() }
        if snapshot { store.apply(PickyVaultSnapshot(revision: 1, items: items, grants: grants, notices: notices)) }
        return store
    }

    /// The seed behind the AWS login's OTP, and the QR the OTP dialog "reads".
    private static let otp = PickyTOTP(secret: Data("12345678901234567890".utf8), issuer: "Amazon Web Services", account: "ops@example.com")

    private func uses() -> [PickyVaultUse] {
        func use(_ id: Int, _ minutesAgo: Double, _ requester: PickyVaultRequester, _ target: String, _ approval: PickyVaultUseApproval, _ outcome: PickyVaultUseOutcome, detail: String? = nil) -> PickyVaultUse {
            PickyVaultUse(id: id, itemId: "sentry", itemName: "Sentry API", requester: requester, route: .http, target: target, approval: approval, outcome: outcome, detail: detail, at: Self.now.addingTimeInterval(-minutesAgo * 60))
        }
        let pickle = PickyVaultRequester(kind: .pickle, sessionId: "s1", label: "에러 리포트 정리")
        let release = PickyVaultRequester(kind: .pickle, sessionId: "s2", label: "릴리즈 준비")
        let main = PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky")
        return [
            use(7, 12, pickle, "GET sentry.io/api/0/projects/…/issues/", .grant, .used),
            use(6, 95, main, "GET sentry.io/api/0/organizations/…/stats/", .direct, .used),
            PickyVaultUse(id: 8, itemId: "sentry", itemName: "Sentry API", requester: main, route: .browser, target: "login.vaultlab.test/login", secrets: ["password"], approval: .notified, outcome: .cancelled, detail: nil, at: Self.now.addingTimeInterval(-30 * 60)),
            use(5, 190, release, "POST sentry.io/api/0/issues/", .direct, .refused, detail: "vaultTargetNotAllowed"),
            use(4, 600, main, "GET sentry.io/api/0/projects/", .asked, .timeout),
            use(3, 1_500, release, "GET sentry.io/api/0/projects/", .asked, .denied),
        ]
    }

    private static let personalChrome = PickyVaultSource(kind: .chrome, label: "개인")
    private static let workChrome = PickyVaultSource(kind: .chrome, label: "회사")

    /// What imports brought in: three logins from the "개인" Chrome profile, one from "회사", two from a file. All are off.
    private func importedItems() -> [PickyVaultItem] {
        let created = Self.now.addingTimeInterval(-60)
        func login(_ id: String, _ name: String, _ host: String, _ username: String, _ source: PickyVaultSource) -> PickyVaultItem {
            PickyVaultItem(id: id, name: name, kind: .login, target: PickyVaultTarget(hosts: [host], username: username), enabled: false, createdAt: created, source: source)
        }
        return [
            login("i1", "accounts.google.com", "accounts.google.com", "me@example.com", Self.personalChrome),
            login("i2", "figma.com", "www.figma.com", "me@example.com", Self.personalChrome),
            login("i3", "id.atlassian.com", "id.atlassian.com", "me@example.com", Self.personalChrome),
            login("i4", "nid.naver.com", "nid.naver.com", "me_personal", Self.workChrome),
            login("i5", "slack.com", "example.slack.com", "me@example.com", .file),
            login("i6", "vercel.com", "vercel.com", "me@example.com", .file),
        ]
    }

    /// The list of a Vault in use after imports: the items it had, the imported ones in their groups, and one imported login the user
    /// turned on, which is a row of the list.
    private func groupedItems() -> [PickyVaultItem] {
        var imported = importedItems()
        imported[1].enabled = true
        imported[1].subject = .main
        imported[1].approval = .ask
        return items() + imported
    }

    private func grants() -> [PickyVaultGrant] {
        [PickyVaultGrant(itemId: "sentry", sessionId: "s1", sessionLabel: "에러 리포트 정리", createdAt: Self.now.addingTimeInterval(-600))]
    }

    private func notices() -> [PickyVaultNotice] {
        // Counted from the moment of the render, so the card shows a few seconds left whenever the scene is drawn.
        let now = Date()
        return [
            PickyVaultNotice(id: "n1", itemId: "linear", itemName: "Linear API", requester: PickyVaultRequester(kind: .pickle, sessionId: "s1", label: "이슈 정리"), target: "POST api.linear.app/graphql", startedAt: now.addingTimeInterval(-1), firesAt: now.addingTimeInterval(4)),
            PickyVaultNotice(id: "n3", itemId: "admin", itemName: "사내 어드민", requester: PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky"), route: .browser, target: "admin.example.com/login", secrets: ["password"], startedAt: now.addingTimeInterval(-2), firesAt: now.addingTimeInterval(3)),
            PickyVaultNotice(id: "n2", itemId: "sentry", itemName: "Sentry API", requester: PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky", task: "경쟁사 가격 조사"), target: "GET sentry.io/api/0/projects/", startedAt: now.addingTimeInterval(-6), firesAt: now.addingTimeInterval(4)),
        ]
    }

    /// The question a Pickle or the main agent asks, in the shape the daemon sends it (docs/vault-implementation.md 7.3).
    private func approvalRequest(main: Bool, timeout: Int?, item: String = "Sentry API", target: String = "GET sentry.io/api/0/projects/", route: String? = nil, secrets: [String]? = nil, scopes: [String]? = nil, task: String? = nil) throws -> PickyExtensionUiRequest {
        var params: [String: Any] = [
            "item": item,
            "requesterKind": main ? "main" : "pickle",
            "target": target,
            "scopes": scopes ?? (main ? ["once", "always"] : ["once", "session", "always"]),
        ]
        if let route { params["route"] = route }
        if let secrets { params["secrets"] = secrets }
        if !main { params["requesterLabel"] = "에러 리포트 정리" }
        if main { params["requesterLabel"] = "Picky" }
        if let task { params["requesterTask"] = task }
        if let timeout { params["timeoutSeconds"] = timeout }
        let object: [String: Any] = [
            "id": "q-\(main ? "main" : "pickle")", "sessionId": main ? "picky" : "s1", "method": "askUserQuestion",
            "title": "Use \(item)?", "createdAt": ISO8601DateFormatter().string(from: Self.now.addingTimeInterval(-6)),
            "questions": [["id": "scope", "type": "radio", "options": ["once", "session", "always"].map { ["value": $0, "label": $0] }]],
            "presentation": ["code": "vaultUseApproval", "params": params],
        ]
        return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyExtensionUiRequest.self, from: try JSONSerialization.data(withJSONObject: object))
    }

    // MARK: Import fixtures

    private static let chromeProfiles = [
        PickyChromeProfile(folder: "Default", name: "개인", email: "me@example.com"),
        PickyChromeProfile(folder: "Profile 1", name: "회사", email: "me@work.example"),
    ]

    /// Never reads Chrome or a file: a render only draws the window's states.
    private struct NoKey: PickyChromeSafeStorageKeyProviding {
        func safeStorageSecret() throws -> Data { throw PickyVaultImportFailure.keychainDenied }
    }

    private static let importEnvironment = PickyVaultImportModel.Environment(
        chrome: PickyChromeSource(root: URL(fileURLWithPath: "/nonexistent/picky-render-chrome"), keyProvider: NoKey()),
        readFile: { _ in nil },
        trash: { _ in false }
    )

    /// A review with something in each group. `onlyKnown`: nothing to import.
    private static func importPlan(onlyKnown: Bool = false) -> PickyVaultImportPlan {
        var plan = PickyVaultImportPlan()
        plan.read = 312
        plan.unchanged = (0..<4).map { PickyVaultImportPlan.Unchanged(name: "Known \($0)", host: "known\($0).example", username: "me@example.com") }
        if onlyKnown { return plan }
        plan.new = (0..<308).map { PickyVaultImportPlan.NewLogin(name: "site\($0).example", host: "site\($0).example", username: "me@example.com", password: "render-fixture") }
        plan.updates = [
            PickyVaultImportPlan.Update(itemID: "1", name: "GitHub", host: "github.com", username: "me@example.com", password: "render-fixture"),
            PickyVaultImportPlan.Update(itemID: "2", name: "Figma", host: "www.figma.com", username: "me@example.com", password: "render-fixture"),
            PickyVaultImportPlan.Update(itemID: "3", name: "사내 어드민", host: "admin.example.com", username: "me", password: "render-fixture"),
        ]
        plan.skipped = [
            PickyVaultImportPlan.Skipped(site: "http://old.example/", username: "me", reason: .notHTTPS),
            PickyVaultImportPlan.Skipped(site: "https://192.168.0.1/admin", username: "admin", reason: .invalidHost),
            PickyVaultImportPlan.Skipped(site: "https://blank.example/", username: "me", reason: .emptyPassword),
            PickyVaultImportPlan.Skipped(site: "android://hash@com.example.app/", username: "me@example.com", reason: .notHTTPS),
        ]
        return plan
    }

    // MARK: Scenes

    private struct Stores {
        let populated: PickyVaultStore
        let detail: PickyVaultStore
        let empty: PickyVaultStore
        /// The list after imports: the groups of the logins brought in, and one of them turned on.
        let imported: PickyVaultStore
    }

    /// The stores the scenes draw from. The Keychain check that flags an item without a value runs off the main actor, so the
    /// renders wait for it.
    private func makeStores() async -> Stores {
        let stores = Stores(
            populated: store(items: items(), grants: grants(), withoutValue: ["datadog"]),
            detail: store(items: items(), grants: grants(), withoutValue: ["datadog"]),
            empty: store(items: []),
            imported: store(items: groupedItems(), grants: grants())
        )
        for store in [stores.populated, stores.detail, stores.empty, stores.imported] { await store.settleForTesting() }
        return stores
    }

    private func scenes(_ stores: Stores) throws -> [Scene] {
        let populated = stores.populated
        let detailStore = stores.detail
        let emptyStore = stores.empty
        let importedStore = stores.imported
        let pickleCard = try approvalRequest(main: false, timeout: 30).localizedForDisplay()
        let loginCard = try approvalRequest(main: false, timeout: 30, item: "GitHub", target: "github.com/login", route: "browser", secrets: ["password", "otp"], scopes: ["once", "session", "always"]).localizedForDisplay()
        let enrollCard = try approvalRequest(main: true, timeout: nil, item: "AWS 콘솔", target: "signin.aws.amazon.com/mfa", route: "otpEnroll", scopes: ["once"]).localizedForDisplay()
        let hubActions = PickyHubVaultActions(
            delegateOtp: { _ in .main }, openConversation: {}, openPickle: { _ in },
            findQROnScreen: { .failure(.noQR) }
        )
        let awsItem = detailStore.item(id: "aws")!
        var awsPickleItem = awsItem
        awsPickleItem.subject = .pickle
        let commands = PickySessionListViewModel(client: FakePickyAgentClient())
        let navigator = PickyHubNavigator()
        let modalHost = PickyHubModalHost()

        func page(_ store: PickyVaultStore, width: CGFloat = 830, height: CGFloat = 640) -> AnyView {
            AnyView(PickyHubVaultContent(store: store, modalHost: modalHost)
                .environmentObject(navigator)
                .environmentObject(modalHost)
                .environment(\.pickyHubTypographyEnabled, true)
                .environment(\.pickyHubContentWidth, PickyHubGridPolicy.contentWidth(forViewportWidth: width))
                .frame(width: width, height: height, alignment: .top))
        }
        func importDialog(_ phase: PickyVaultImportModel.Phase, source: PickyVaultImportModel.Source = .chrome, plan: PickyVaultImportPlan? = nil, unreadable: Int = 0, stage: PickyChromeReadStage? = nil, file: URL? = nil, fileTrashed: Bool? = nil, expanded: PickyHubVaultImportReview.Section? = nil, profiles: [PickyChromeProfile]? = nil) -> AnyView {
            let model = PickyVaultImportModel(store: populated, environment: Self.importEnvironment)
            model.source = source
            model.showForTesting(phase, plan: plan, profiles: profiles ?? [Self.chromeProfiles[0]], unreadable: unreadable, stage: stage, fileURL: file, fileTrashed: fileTrashed)
            return dialog(PickyHubVaultImportDialog(model: model, onClose: {}, reviewExpanded: expanded))
        }
        func grouped(_ store: PickyVaultStore, tab: PickyVaultTab = .all, importResult: PickyVaultImportOutcome? = nil, importedFrom: PickyVaultSource? = nil, expanded: Set<PickyVaultSource> = [], width: CGFloat = 830, height: CGFloat = 1000) -> AnyView {
            AnyView(PickyHubVaultContent(store: store, modalHost: modalHost, startsOn: tab, importResult: importResult, importedFrom: importedFrom, expanded: expanded)
                .environmentObject(navigator)
                .environmentObject(modalHost)
                .environment(\.pickyHubTypographyEnabled, true)
                .environment(\.pickyHubContentWidth, PickyHubGridPolicy.contentWidth(forViewportWidth: width))
                .frame(width: width, height: height, alignment: .top))
        }
        func dialog<Content: View>(_ content: Content, width: CGFloat = 560) -> AnyView {
            AnyView(content
                .frame(width: width)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).fill(PickyHubTheme.Colors.modal))
                .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).stroke(PickyHubTheme.Colors.border, lineWidth: 1)))
        }
        /// The dialog as the Hub's modal host lays it out in a window of `height`: as is when it fits, scrolling when it does not.
        func fitted<Content: View>(_ content: Content, height: CGFloat) -> AnyView {
            dialog(PickyHubModalBody { content }.frame(maxHeight: height))
        }
        /// The dialog presented by the Hub's modal host over a window of `height`, backdrop included.
        func modal<Content: View>(_ content: Content, width: CGFloat = 1020, height: CGFloat) -> AnyView {
            let host = PickyHubModalHost()
            host.present(width: 560, accessibilityLabel: "Vault") { content }
            return AnyView(PickyHubModalOverlay(host: host) { PickyHubTheme.Colors.canvas }.frame(width: width, height: height))
        }
        func roles(_ seed: PickyHubSubagentRolesDialog.Seed) -> PickyHubSubagentRolesDialog {
            let state = PickySubagentsState(enabled: true, roles: [
                PickySubagentRole(name: "reviewer", description: "Reviews a change", tier: .balanced, prompt: "Review the change.", builtin: true, modified: false, usedBySkills: []),
                PickySubagentRole(name: "doc-writer", description: "Writes docs", tier: .fast, prompt: "Write the docs.", builtin: false, modified: false, usedBySkills: []),
            ], deletedBuiltins: [])
            return PickyHubSubagentRolesDialog(viewModel: PickyHubSubagentsViewModel(client: FakePickyAgentClient(), state: state), seed: seed, onClose: {})
        }
        func strip<Content: View>(_ line: String, @ViewBuilder _ content: () -> Content) -> AnyView {
            let built = content()
            return AnyView(VStack(alignment: .leading, spacing: 10) {
                Text(verbatim: line).font(PickyHUDTypography.body).foregroundColor(DS.Colors.textPrimary).padding(.horizontal, 4)
                built
            }
            .padding(.horizontal, PickyHUDDockLayout.detailHorizontalPadding)
            .padding(.vertical, DS.Spacing.space3)
            .environment(\.pickyHUDDetailWidth, PickyHUDDockLayout.detailWidth)
            .frame(width: PickyHUDDockLayout.detailWidth, alignment: .leading)
            .background(DS.Colors.surface1))
        }
        let detailWithUses = PickyHubVaultDetailDialog(store: detailStore, itemID: "sentry", onClose: {}, preloadedUses: uses())
        let detailQuiet = PickyHubVaultDetailDialog(store: detailStore, itemID: "linear", onClose: {}, preloadedUses: [])
        let detailMissing = PickyHubVaultDetailDialog(store: detailStore, itemID: "datadog", onClose: {}, preloadedUses: [])
        let detailLogin = PickyHubVaultDetailDialog(store: detailStore, itemID: "aws", onClose: {}, preloadedUses: [], preloadedOtp: Self.otp)
        let detailLoginNoOtp = PickyHubVaultDetailDialog(store: detailStore, itemID: "admin", onClose: {}, preloadedUses: [])
        let detailNoDestination = PickyHubVaultDetailDialog(store: detailStore, itemID: "eleven", onClose: {}, preloadedUses: [
            PickyVaultUse(id: 21, itemId: "eleven", itemName: "ElevenLabs", requester: PickyVaultRequester(kind: .pickle, sessionId: "s3", label: "나레이션 만들기"), route: .command, target: "ELEVENLABS_API_KEY=… python3 narrate.py --voice Rachel --out narration.mp3", approval: .notified, outcome: .used, detail: nil, at: Self.now.addingTimeInterval(-2 * 3600)),
            PickyVaultUse(id: 20, itemId: "eleven", itemName: "ElevenLabs", requester: PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky", task: "제품 소개 나레이션 만들기"), route: .http, target: "GET api.elevenlabs.io/v1/voices", approval: .notified, outcome: .used, detail: nil, at: Self.now.addingTimeInterval(-26 * 3600)),
        ])
        let commandCard = try approvalRequest(main: false, timeout: nil, item: "ElevenLabs", target: "ELEVENLABS_API_KEY=… python3 narrate.py --voice Rachel --out narration.mp3", route: "command").localizedForDisplay()

        return [
            Scene(name: "page-list", width: 830) { page(populated) },
            Scene(name: "page-list-narrow-130", width: 710, fontScale: 1.3) { page(populated, width: 710, height: 760) },
            Scene(name: "page-list-minimum", width: 570) { page(populated, width: 570, height: 640) },
            Scene(name: "page-list-minimum-130", width: 570, fontScale: 1.3) { page(populated, width: 570, height: 760) },
            Scene(name: "page-empty", width: 830) { page(emptyStore) },
            Scene(name: "page-disconnected", width: 830) { page(self.store(items: [], connected: false, snapshot: false)) },
            Scene(name: "page-empty-narrow-130", width: 710, fontScale: 1.3) { page(emptyStore, width: 710, height: 460) },
            Scene(name: "page-imported", width: 830) {
                grouped(importedStore, importResult: PickyVaultImportOutcome(created: 3, updated: 0, failed: 0), importedFrom: Self.personalChrome)
            },
            Scene(name: "page-groups-collapsed", width: 830) { grouped(importedStore) },
            Scene(name: "page-groups-open", width: 830) { grouped(importedStore, expanded: [Self.personalChrome, .file], height: 1250) },
            Scene(name: "page-groups-off-tab", width: 830) { grouped(importedStore, tab: .disabled, expanded: [Self.workChrome]) },
            Scene(name: "page-list-narrow-130-groups", width: 710, fontScale: 1.3) { grouped(importedStore, expanded: [Self.personalChrome], width: 710, height: 1800) },
            Scene(name: "dialog-group-remove-chrome", width: 430) {
                dialog(PickyHubVaultGroupRemoveDialog(store: importedStore, source: Self.personalChrome, onCancel: {}, onStarted: {}, onFinished: { _ in }), width: 430)
            },
            Scene(name: "dialog-group-remove-file", width: 430) {
                dialog(PickyHubVaultGroupRemoveDialog(store: importedStore, source: .file, onCancel: {}, onStarted: {}, onFinished: { _ in }), width: 430)
            },
            Scene(name: "dialog-bulk", width: 460) {
                dialog(PickyHubVaultBulkDialog(
                    store: importedStore,
                    target: PickyVaultBulkTarget.make(importedStore.visibleItems, tab: .enabled, query: "", expanded: []),
                    onCancel: {}, onFinished: { _ in }
                ), width: 460)
            },
            Scene(name: "dialog-bulk-turning-on", width: 460) {
                dialog(PickyHubVaultBulkDialog(
                    store: importedStore,
                    target: PickyVaultBulkTarget.make(importedStore.visibleItems, tab: .all, query: "", expanded: []),
                    change: PickyVaultBulkChange(enabled: true, subject: .main, approval: .direct),
                    onCancel: {}, onFinished: { _ in }
                ), width: 460)
            },
            Scene(name: "dialog-bulk-search", width: 460) {
                dialog(PickyHubVaultBulkDialog(
                    store: importedStore,
                    target: PickyVaultBulkTarget.make(importedStore.visibleItems, tab: .disabled, query: "example", expanded: []),
                    change: PickyVaultBulkChange(approval: .askThenDeny(seconds: 60)),
                    onCancel: {}, onFinished: { _ in }
                ), width: 460)
            },
            Scene(name: "import-chrome-start", width: 560) { importDialog(.start) },
            Scene(name: "import-chrome-start-profiles", width: 560) { importDialog(.start, profiles: Self.chromeProfiles) },
            Scene(name: "import-chrome-keychain", width: 560) { importDialog(.reading, stage: .waitingForKeychain) },
            Scene(name: "import-chrome-denied", width: 560) { importDialog(.failed(.keychainDenied)) },
            Scene(name: "import-chrome-changed", width: 560) { importDialog(.failed(.formatChanged)) },
            Scene(name: "import-chrome-review", width: 560) { importDialog(.review, plan: Self.importPlan(), unreadable: 2) },
            Scene(name: "import-chrome-review-skipped", width: 560) { importDialog(.review, plan: Self.importPlan(), unreadable: 2, expanded: .skipped) },
            Scene(name: "import-chrome-review-updates", width: 560) { importDialog(.review, plan: Self.importPlan(), expanded: .updates) },
            Scene(name: "import-chrome-review-nothing-new", width: 560) { importDialog(.review, plan: Self.importPlan(onlyKnown: true)) },
            Scene(name: "import-file-start", width: 560) { importDialog(.start, source: .file) },
            Scene(name: "import-file-failed", width: 560) { importDialog(.failed(.fileNotReadable), source: .file) },
            Scene(name: "import-file-review", width: 560) { importDialog(.review, source: .file, plan: Self.importPlan(), file: URL(fileURLWithPath: "/Users/me/Downloads/Chrome 비밀번호.csv")) },
            Scene(name: "import-importing", width: 560) { importDialog(.importing(done: 500, total: 1_203)) },
            Scene(name: "import-finished", width: 560) { importDialog(.finished(PickyVaultImportOutcome(created: 308, updated: 3, failed: 0))) },
            Scene(name: "import-finished-file", width: 560) { importDialog(.finished(PickyVaultImportOutcome(created: 308, updated: 0, failed: 2)), source: .file, fileTrashed: true) },
            Scene(name: "dialog-add", width: 560) { dialog(PickyHubVaultAddDialog(store: populated, onClose: {})) },
            Scene(name: "dialog-add-token", width: 560) { dialog(PickyHubVaultAddDialog(store: populated, startsAs: .token, onClose: {})) },
            Scene(name: "dialog-detail", width: 560) { dialog(detailWithUses) },
            Scene(name: "dialog-detail-notify", width: 560) { dialog(detailQuiet) },
            Scene(name: "dialog-detail-missing-value", width: 560) { dialog(detailMissing) },
            Scene(name: "dialog-detail-login", width: 560) { dialog(detailLogin) },
            Scene(name: "dialog-detail-login-no-otp", width: 560) { dialog(detailLoginNoOtp) },
            Scene(name: "dialog-detail-no-destination", width: 560) { dialog(detailNoDestination) },
            Scene(name: "dialog-edit-login", width: 560) { dialog(PickyHubVaultDetailDialog(store: detailStore, itemID: "aws", onClose: {}, startsEditing: true)) },
            Scene(name: "dialog-edit-no-destination", width: 560) { dialog(PickyHubVaultDetailDialog(store: detailStore, itemID: "eleven", onClose: {}, startsEditing: true)) },
            Scene(name: "dialog-edit-tall-window", width: 560) { fitted(PickyHubVaultDetailDialog(store: detailStore, itemID: "eleven", onClose: {}, startsEditing: true), height: 760) },
            Scene(name: "modal-edit-tall-window", width: 1020) { modal(PickyHubVaultDetailDialog(store: detailStore, itemID: "eleven", onClose: {}, startsEditing: true), height: 900) },
            Scene(name: "modal-detail-short-window", width: 1020) { modal(detailWithUses, height: 560) },
            Scene(name: "modal-edit-login", width: 1020) { modal(PickyHubVaultDetailDialog(store: detailStore, itemID: "aws", onClose: {}, startsEditing: true), height: 900) },
            Scene(name: "modal-edit-narrow-window", width: 760) { modal(PickyHubVaultDetailDialog(store: detailStore, itemID: "eleven", onClose: {}, startsEditing: true), width: 760, height: 560) },
            Scene(name: "modal-add-token", width: 1020) { modal(PickyHubVaultAddDialog(store: populated, startsAs: .token, onClose: {}), height: 900) },
            // The subagent role editor shares the Vault's multi-line box, the one caller that lets it grow into spare room.
            Scene(name: "modal-subagent-role-edit", width: 1020) { modal(roles(PickyHubSubagentRolesDialog.Seed(expandedName: "reviewer")), height: 900) },
            Scene(name: "modal-subagent-role-edit-short-window", width: 1020) { modal(roles(PickyHubSubagentRolesDialog.Seed(expandedName: "reviewer")), height: 560) },
            Scene(name: "modal-subagent-role-add", width: 1020) { modal(roles(PickyHubSubagentRolesDialog.Seed(isAdding: true)), height: 900) },
            Scene(name: "approval-command", width: PickyHUDDockLayout.detailWidth, backdrop: .hud) {
                strip("ElevenLabs로 나레이션을 만들게요.") {
                    PickyQuestionBubbleView(request: commandCard, cancelledAt: nil, isActiveRequest: true, commands: commands, draftStore: PickyQuestionDraftStore())
                }
            },
            Scene(name: "dialog-otp-add", width: 560) { dialog(PickyHubVaultOtpDialog(store: populated, item: awsItem, actions: hubActions, onClose: {}).padding(PickyHubTheme.Spacing.cardInset)) },
            Scene(name: "dialog-otp-read", width: 560) { dialog(PickyHubVaultOtpDialog(store: populated, item: awsItem, actions: hubActions, preloadedPreview: PickyVaultOtpPreview(totp: Self.otp), onClose: {}).padding(PickyHubTheme.Spacing.cardInset)) },
            Scene(name: "dialog-otp-sent", width: 560) { dialog(PickyHubVaultOtpDialog(store: populated, item: awsItem, actions: hubActions, preloadedDelegation: .main, onClose: {}).padding(PickyHubTheme.Spacing.cardInset)) },
            Scene(name: "dialog-otp-sent-pickle", width: 560) { dialog(PickyHubVaultOtpDialog(store: populated, item: awsPickleItem, actions: hubActions, preloadedDelegation: .pickle("s9"), onClose: {}).padding(PickyHubTheme.Spacing.cardInset)) },
            Scene(name: "approval-pickle", width: PickyHUDDockLayout.detailWidth, backdrop: .hud) {
                strip("지난 24시간 에러를 Sentry에서 가져올게요.") {
                    PickyQuestionBubbleView(request: pickleCard, cancelledAt: nil, isActiveRequest: true, commands: commands, draftStore: PickyQuestionDraftStore())
                }
            },
            Scene(name: "approval-login", width: PickyHUDDockLayout.detailWidth, backdrop: .hud) {
                strip("GitHub에 로그인해서 이슈를 확인할게요.") {
                    PickyQuestionBubbleView(request: loginCard, cancelledAt: nil, isActiveRequest: true, commands: commands, draftStore: PickyQuestionDraftStore())
                }
            },
            Scene(name: "approval-otp-enroll", width: PickyHUDDockLayout.detailWidth, backdrop: .hud) {
                strip("AWS 콘솔에 OTP를 설정할게요.") {
                    PickyQuestionBubbleView(request: enrollCard, cancelledAt: nil, isActiveRequest: true, commands: commands, draftStore: PickyQuestionDraftStore())
                }
            },
            Scene(name: "approval-main", width: PickyMainQuestionPanelLayout.panelWidth, backdrop: .desktop) {
                let model = PickyMainQuestionPanelViewModel()
                model.configure(request: try! self.approvalRequest(main: true, timeout: 30))
                return AnyView(PickyMainQuestionPanelView(viewModel: model))
            },
            Scene(name: "approval-main-task", width: PickyMainQuestionPanelLayout.panelWidth, backdrop: .desktop) {
                let model = PickyMainQuestionPanelViewModel()
                model.configure(request: try! self.approvalRequest(main: true, timeout: nil, item: "ElevenLabs", target: "ELEVENLABS_API_KEY=… python3 narrate.py --voice Rachel --out narration.mp3", route: "command", task: "제품 소개 나레이션 만들기"))
                return AnyView(PickyMainQuestionPanelView(viewModel: model))
            },
            Scene(name: "approval-main-task-request", width: PickyMainQuestionPanelLayout.panelWidth, backdrop: .desktop) {
                let model = PickyMainQuestionPanelViewModel()
                model.configure(request: try! self.approvalRequest(main: true, timeout: 30, task: "경쟁사 가격 조사"))
                return AnyView(PickyMainQuestionPanelView(viewModel: model))
            },
            Scene(name: "notice-cards", width: PickyHUDVaultNoticePanelPolicy.panelWidth, backdrop: .desktop) {
                AnyView(PickyHUDVaultNoticePanelRoot(notices: self.notices(), onAction: { _, _ in }))
            },
            Scene(name: "notice-cards-answer-states", width: PickyHUDVaultNoticePanelPolicy.panelWidth, backdrop: .desktop) {
                AnyView(PickyHUDVaultNoticePanelRoot(notices: self.notices(), resolutions: ["n1": .resolving, "n2": .failed(.cancel)], onAction: { _, _ in }))
            },
        ]
    }

    // MARK: Writing

    @Test func writesVaultGalleryWhenOutputDirectoryIsRequested() async throws {
        guard let raw = ProcessInfo.processInfo.environment["PICKY_VAULT_GALLERY_OUTPUT"], !raw.isEmpty else { return }
        let output = URL(fileURLWithPath: raw, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let stores = await makeStores()
        for (language, code) in [(PickyLanguage.korean, "ko"), (.english, "en")] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(language) {
                for scene in try scenes(stores) {
                    // The English pass covers the pages and dialogs, where the longest labels are.
                    if code == "en", scene.name.hasPrefix("page-list-narrow") || scene.name == "page-list-minimum" { continue }
                    for dark in [true, false] {
                        let png = try render(scene, dark: dark, english: code == "en")
                        try png.write(to: output.appendingPathComponent("\(scene.name)-\(code)-\(dark ? "dark" : "light").png"), options: .atomic)
                        #expect(NSImage(data: png) != nil)
                    }
                }
            }
        }
    }

    private enum RenderError: Error { case empty(String), encode(String) }

    private func render(_ scene: Scene, dark: Bool, english: Bool) throws -> Data {
        let fontStore = PickyAppFontScaleStore()
        let padding: CGFloat = scene.backdrop == .hub ? 0 : 24
        func root(frame: CGSize?) -> AnyView {
            AnyView(PickyAppFontScaleRoot(store: fontStore) {
                scene.content()
                    .environment(\.locale, Locale(identifier: english ? "en_US" : "ko_KR"))
                    .environment(\.pickyAppFontScale, scene.fontScale)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(padding)
                    .frame(width: frame?.width, height: frame?.height, alignment: .topLeading)
                    .background(background(scene.backdrop, dark: dark))
                    .preferredColorScheme(dark ? .dark : .light)
            })
        }
        let appearance: NSAppearance.Name = dark ? .darkAqua : .aqua
        let measuring = NSHostingView(rootView: root(frame: nil))
        measuring.appearance = NSAppearance(named: appearance)
        measuring.layoutSubtreeIfNeeded()
        let size = measuring.fittingSize
        guard size.width > 0, size.height > 0 else { throw RenderError.empty(scene.name) }
        let renderSize = CGSize(width: size.width.rounded(.up), height: size.height.rounded(.up))
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(root(frame: renderSize), logicalSize: renderSize, scale: Self.renderScale, appearance: appearance, settlesLayout: true),
              let png = bitmap.representation(using: .png, properties: [:]) else { throw RenderError.encode(scene.name) }
        return png
    }

    private func background(_ backdrop: Backdrop, dark: Bool) -> Color {
        switch backdrop {
        case .hub: PickyHubTheme.Colors.canvas
        case .hud: DS.Colors.surface1
        case .desktop: dark ? Color(white: 0.16) : Color(white: 0.86)
        }
    }
}
