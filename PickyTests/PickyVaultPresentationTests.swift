//
//  PickyVaultPresentationTests.swift
//  PickyTests
//
//  What Vault shows and accepts, apart from any view: how the one "before use" menu maps to the Host's three numbers, what
//  the list's tabs and search show, how a use reads in the log, what the add form lets through, and how a Pickle's or the main
//  agent's question to use a token becomes the card the user answers.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyVaultPresentationTests {
    private func item(
        _ id: String = "a",
        name: String = "Sentry API",
        hosts: [String] = ["sentry.io"],
        enabled: Bool = true,
        approval: PickyVaultApproval = .ask,
        notifySeconds: Int = 5,
        askTimeoutSeconds: Int? = nil
    ) -> PickyVaultItem {
        PickyVaultItem(
            id: id, name: name,
            target: PickyVaultTarget(hosts: hosts, header: "Authorization", prefix: "Bearer "),
            enabled: enabled, approval: approval, notifySeconds: notifySeconds, askTimeoutSeconds: askTimeoutSeconds,
            createdAt: Date(timeIntervalSince1970: 0)
        )
    }

    // MARK: - The "before use" menu

    @Test func theMenuChoiceIsReadFromTheThreeNumbersTheHostKeeps() {
        #expect(PickyVaultApprovalChoice(item: item(approval: .direct)) == .direct)
        #expect(PickyVaultApprovalChoice(item: item(approval: .notify, notifySeconds: 10)) == .notify(seconds: 10))
        #expect(PickyVaultApprovalChoice(item: item(approval: .ask)) == .ask)
        #expect(PickyVaultApprovalChoice(item: item(approval: .ask, askTimeoutSeconds: 60)) == .askThenDeny(seconds: 60))
        // The time limit only counts under "ask"; a leftover one does not turn "direct" or "notify" into something else.
        #expect(PickyVaultApprovalChoice(item: item(approval: .direct, askTimeoutSeconds: 30)) == .direct)
        #expect(PickyVaultApprovalChoice(item: item(approval: .notify, askTimeoutSeconds: 30)) == .notify(seconds: 5))
    }

    @Test func anApprovalThisBuildDoesNotKnowIsShownAsTheMostCarefulChoice() {
        #expect(PickyVaultApprovalChoice(item: item(approval: .unknown)) == .ask)
    }

    @Test func eachChoiceChangesTheItemTheWayItIsNamed() {
        let choices: [PickyVaultApprovalChoice] = [.direct, .notify(seconds: 3), .ask, .askThenDeny(seconds: 300)]
        for choice in choices {
            // Start from an item that differs in every number, so the patch has to say what it means.
            let changed = item(approval: .ask, notifySeconds: 7, askTimeoutSeconds: 45).applying(choice.patch)
            #expect(PickyVaultApprovalChoice(item: changed) == choice)
        }
    }

    @Test func choosingAskClearsTheTimeLimitAndChoosingDirectLeavesTheNumbersAlone() {
        #expect(PickyVaultApprovalChoice.ask.patch == PickyVaultItemPatch(approval: .ask, askTimeout: .clear))
        #expect(PickyVaultApprovalChoice.direct.patch == PickyVaultItemPatch(approval: .direct))
        #expect(PickyVaultApprovalChoice.notify(seconds: 10).patch == PickyVaultItemPatch(approval: .notify, notifySeconds: 10))
        #expect(PickyVaultApprovalChoice.askThenDeny(seconds: 30).patch == PickyVaultItemPatch(approval: .ask, askTimeout: .seconds(30)))
    }

    @Test func aNewItemIsSentWithTheNumbersOfTheChoiceMade() {
        var new = PickyVaultNewItem(name: "N", hosts: ["a.example"])
        PickyVaultApprovalChoice.notify(seconds: 10).applying(to: &new)
        #expect(new.approval == .notify && new.notifySeconds == 10 && new.askTimeoutSeconds == nil)
        PickyVaultApprovalChoice.askThenDeny(seconds: 60).applying(to: &new)
        #expect(new.approval == .ask && new.askTimeoutSeconds == 60)
        PickyVaultApprovalChoice.ask.applying(to: &new)
        #expect(new.approval == .ask && new.askTimeoutSeconds == nil)
    }

    @Test func theMenuOffersTheStandardChoicesAndTheItemsOwnNumberWhenItIsNotOneOfThem() {
        let standard = PickyVaultApprovalChoice.options(for: nil)
        #expect(standard == [.direct, .notify(seconds: 3), .notify(seconds: 5), .notify(seconds: 10), .ask, .askThenDeny(seconds: 30), .askThenDeny(seconds: 60), .askThenDeny(seconds: 300)])

        let custom = PickyVaultApprovalChoice.options(for: item(approval: .notify, notifySeconds: 7))
        #expect(custom.contains(.notify(seconds: 7)))
        #expect(custom.firstIndex(of: .notify(seconds: 7))! > custom.firstIndex(of: .notify(seconds: 5))!)
        #expect(custom.firstIndex(of: .notify(seconds: 7))! < custom.firstIndex(of: .notify(seconds: 10))!)
        // The current choice is always one of the entries, so the menu never shows nothing selected.
        let current = PickyVaultApprovalChoice(item: item(approval: .ask, askTimeoutSeconds: 120))
        #expect(PickyVaultApprovalChoice.options(for: item(approval: .ask, askTimeoutSeconds: 120)).contains(current))
    }

    @Test func theSubjectChoiceRoundTrips() {
        for subject in [PickyVaultSubject.main, .pickle, .both] {
            #expect(PickyVaultSubjectChoice(subject: subject).subject == subject)
        }
        #expect(PickyVaultSubjectChoice(subject: .unknown) == .both)
    }

    // MARK: - List

    @Test func theTabsCountAndFilterByWhetherAgentsMayUseTheItem() {
        let items = [item("a"), item("b", enabled: false), item("c")]
        #expect(PickyVaultListPresentation.count(.all, in: items) == 3)
        #expect(PickyVaultListPresentation.count(.enabled, in: items) == 2)
        #expect(PickyVaultListPresentation.count(.disabled, in: items) == 1)
        #expect(PickyVaultListPresentation.items(items, tab: .disabled, query: "").map(\.id) == ["b"])
    }

    @Test func theSearchReadsTheNameAndTheHostsIgnoringCase() {
        let items = [item("a", name: "Sentry API", hosts: ["sentry.io"]), item("b", name: "Linear", hosts: ["api.linear.app", "us.linear.app"])]
        #expect(PickyVaultListPresentation.items(items, tab: .all, query: "SENTRY").map(\.id) == ["a"])
        #expect(PickyVaultListPresentation.items(items, tab: .all, query: "us.linear").map(\.id) == ["b"])
        #expect(PickyVaultListPresentation.items(items, tab: .all, query: "  ").map(\.id) == ["a", "b"])
        #expect(PickyVaultListPresentation.items(items, tab: .enabled, query: "nothing").isEmpty)
    }

    @Test func aRowNamesWhereTheTokenGoesAndWhenItWasLastUsed() {
        let used = item()
        var withUse = used
        withUse.lastUsedAt = Date(timeIntervalSince1970: 1_000)
        #expect(PickyVaultListPresentation.subtitle(used) == "sentry.io")
        let subtitle = PickyVaultListPresentation.subtitle(withUse, now: Date(timeIntervalSince1970: 1_000 + 12 * 60))
        #expect(subtitle.hasPrefix("sentry.io · "))
        #expect(subtitle.count > "sentry.io · ".count)
        #expect(PickyVaultListPresentation.hostsText(PickyVaultTarget(hosts: ["a.example", "b.example", "c.example"], header: "H", prefix: "")).hasPrefix("a.example"))
    }

    // MARK: - A token tied to no destination (docs/vault-implementation.md 14)

    /// The user's request (2026-11-14): an API key that is only kept, to be taken out where it is needed, has nowhere to "send to".
    @Test func aTokenCanBeAddedWithoutADestinationAndALoginCannot() throws {
        var form = PickyVaultFormValues()
        form.name = "ElevenLabs"
        form.token = "el-key"
        form.hostsText = "  \n "
        let item = try form.newItem().get()
        #expect(item.kind == .token && item.hosts.isEmpty)
        #expect(item.draft(id: "x").target.hosts.isEmpty)

        form.kind = .login
        form.password = "pw"
        #expect(form.newItem() == .failure(.hostsMissing))
    }

    @Test func aTokenWithoutADestinationSaysSoWhereAHostWouldShow() {
        let free = item(name: "ElevenLabs", hosts: [])
        let subtitle = PickyVaultListPresentation.subtitle(free)
        #expect(!subtitle.isEmpty && subtitle != PickyVaultListPresentation.subtitle(item()))
        #expect(PickyVaultListPresentation.destinationText(free.target) != "")
        #expect(PickyVaultListPresentation.destinationText(item().target) == "sentry.io")
        // The edit form opens empty and saves the same item back.
        #expect(PickyVaultFormValues(item: free).hostsText == "")
        #expect(try! PickyVaultFormValues(item: free).patch(from: free).get().isEmpty)
    }

    @Test func aCommandIsAskedAboutWithTheCommandShownAndSaysTheCommandCanReadTheValue() throws {
        let command = "ELEVENLABS_API_KEY=… python3 narrate.py --out a.mp3"
        let card = try #require(try request(item: "ElevenLabs", target: command, route: "command").vaultApproval)
        #expect(card.route == .command)
        #expect(card.title != (try #require(try request(item: "ElevenLabs").vaultApproval)).title)
        // The command is the user's to read as written (markdown characters escaped, nothing left out).
        #expect(card.detail.contains("python3 narrate.py"))
        #expect(card.detail.contains("ELEVENLABS"))
        #expect(card.detail != (try #require(try request(item: "ElevenLabs", target: command).vaultApproval)).detail)
        #expect(card.scopes == [.once, .session, .always])
        let main = try #require(try request(requesterKind: "main", requesterLabel: "Picky", item: "ElevenLabs", target: command, route: "command").vaultApproval)
        #expect(main.detail != card.detail && main.detail.contains("python3 narrate.py"))
    }

    @Test func aCommandUseIsToldApartInTheNoticeAndTheLog() {
        let command = "ELEVENLABS_API_KEY=… python3 narrate.py"
        func notice(_ route: PickyVaultUseRoute) -> String {
            PickyVaultNoticePresentation(PickyVaultNotice(
                id: "n", itemId: "a", itemName: "ElevenLabs", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
                route: route, target: command, startedAt: Date(timeIntervalSince1970: 100), firesAt: Date(timeIntervalSince1970: 105)
            ), now: Date(timeIntervalSince1970: 100)).detail
        }
        #expect(notice(.command).contains(command) && notice(.command) != notice(.http))
        func row(_ route: PickyVaultUseRoute) -> String {
            PickyVaultUsePresentation.row(PickyVaultUse(
                id: 1, itemId: "a", itemName: "ElevenLabs", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
                route: route, target: command, approval: .direct, outcome: .used, detail: nil, at: Date(timeIntervalSince1970: 0)
            )).what
        }
        #expect(row(.command).contains(command) && row(.command) != row(.http))
    }

    // MARK: - A Task of the main agent asks (docs/vault-implementation.md 15)

    /// The card comes up in the main conversation while the main agent may be idle, so it has to say which work is asking.
    @Test func aTaskIsNamedOnTheApprovalCardTheNoticeAndTheUseLog() throws {
        let command = "ELEVENLABS_API_KEY=… python3 narrate.py"
        func card(route: String? = nil, target: String = "GET sentry.io/api/0/projects/", task: String? = "가격 *조사*", kind: String = "main") throws -> PickyVaultApprovalPresentation {
            try #require(try request(scopes: ["once", "always"], requesterKind: kind, requesterLabel: "Picky", target: target, route: route, requesterTask: task).vaultApproval)
        }
        // The Task's title is the user's text: shown as written, with markdown characters escaped.
        #expect(try card().detail.contains("가격 \\*조사\\*"))
        #expect(try card().detail != card(task: nil).detail)
        #expect(try card(route: "command", target: command).detail.contains("가격") && card(route: "command", target: command).detail.contains("python3 narrate.py"))
        #expect(try card(route: "command", target: command).detail != card(route: "command", target: command, task: nil).detail)
        // A blank title, and a title on a Pickle's request, change nothing.
        #expect(try card(task: "  ").detail == card(task: nil).detail)
        #expect(try card(task: "가격 조사", kind: "pickle").detail == card(task: nil, kind: "pickle").detail)

        let task = PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky", task: "가격 조사")
        let main = PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky")
        func notice(_ requester: PickyVaultRequester) -> String {
            PickyVaultNoticePresentation(PickyVaultNotice(
                id: "n", itemId: "a", itemName: "Sentry API", requester: requester, route: .http, target: "GET sentry.io/api/0/",
                startedAt: Date(timeIntervalSince1970: 100), firesAt: Date(timeIntervalSince1970: 105)
            ), now: Date(timeIntervalSince1970: 100)).detail
        }
        #expect(notice(task).contains("가격 조사") && notice(task) != notice(main))
        #expect(PickyVaultRequesterText.name(task).contains("가격 조사") && PickyVaultRequesterText.name(task).contains("Picky"))
        #expect(PickyVaultRequesterText.name(main) == "Picky")
        #expect(PickyVaultRequesterText.name(PickyVaultRequester(kind: .pickle, sessionId: "s", label: "릴리즈 준비", task: "가격 조사")) == PickyVaultRequesterText.name(PickyVaultRequester(kind: .pickle, sessionId: "s", label: "릴리즈 준비")))
    }

    // MARK: - Use log

    private func use(_ outcome: PickyVaultUseOutcome, approval: PickyVaultUseApproval = .asked, detail: String? = nil, requester: PickyVaultRequester? = nil) -> PickyVaultUse {
        PickyVaultUse(
            id: 1, itemId: "a", itemName: "Sentry API",
            requester: requester ?? PickyVaultRequester(kind: .pickle, sessionId: "s", label: "릴리즈 준비"),
            route: .http, target: "GET sentry.io/api/0/projects/", approval: approval, outcome: outcome, detail: detail, at: Date(timeIntervalSince1970: 0)
        )
    }

    @Test func eachOutcomeHasItsOwnToneAndLabel() {
        let outcomes: [(PickyVaultUseOutcome, PickyVaultUseRowPresentation.Tone)] = [
            (.used, .success), (.denied, .neutral), (.timeout, .neutral), (.cancelled, .neutral), (.refused, .warning), (.failed, .warning),
        ]
        for (outcome, tone) in outcomes {
            #expect(PickyVaultUsePresentation.row(use(outcome, detail: "vaultTargetNotAllowed")).tone == tone)
        }
        // A denial by the user and a denial by silence read differently, and so do a use and a refusal.
        let denied = PickyVaultUsePresentation.row(use(.denied))
        let timedOut = PickyVaultUsePresentation.row(use(.timeout))
        #expect(denied.what != timedOut.what)
        #expect(denied.result != PickyVaultUsePresentation.row(use(.used)).result)
    }

    @Test func aUseAlwaysNamesWhatItWasFor() {
        for outcome in [PickyVaultUseOutcome.used, .denied, .timeout, .cancelled, .refused, .failed, .unknown] {
            #expect(PickyVaultUsePresentation.row(use(outcome)).what.hasPrefix("GET sentry.io/api/0/projects/"))
        }
    }

    @Test func aUsedTokenSaysHowItWasAllowedAndARefusalSaysWhichRuleStoppedIt() {
        let approvals: [PickyVaultUseApproval] = [.direct, .grant, .asked, .notified]
        let notes = approvals.map { PickyVaultUsePresentation.row(use(.used, approval: $0)).what }
        #expect(Set(notes).count == approvals.count)

        let codes = ["vaultItemUnavailable", "vaultTargetNotAllowed", "vaultNeedsUser", "vaultApprovalExpired", "vaultChanged", "vaultAppUnavailable", "vaultValueMissing"]
        let reasons = codes.map { PickyVaultUsePresentation.row(use(.refused, detail: $0)).what }
        #expect(Set(reasons).count == codes.count)
        // A code from a newer Host still reads as a blocked use, not as the raw code.
        let unknown = PickyVaultUsePresentation.row(use(.refused, detail: "vaultFutureRule")).what
        #expect(!unknown.contains("vaultFutureRule"))
    }

    @Test func theMainAgentAndAPickleAreNamedTheWayTheyAreAskedAbout() {
        #expect(PickyVaultUsePresentation.row(use(.used)).who.contains("릴리즈 준비"))
        let main = PickyVaultUsePresentation.row(use(.used, requester: PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky")))
        #expect(main.who == "Picky")
        let untitled = PickyVaultUsePresentation.row(use(.used, requester: PickyVaultRequester(kind: .pickle, sessionId: "s")))
        #expect(!untitled.who.isEmpty)
    }

    // MARK: - Failures

    @Test func aTakenNameIsSaidInPlainWords() {
        let taken = PickyVaultErrorText.message(for: PickyVaultStoreError.refused(code: PickyVaultErrorCode.nameTaken, message: "x"))
        let other = PickyVaultErrorText.message(for: PickyVaultStoreError.refused(code: PickyVaultErrorCode.notFound, message: "x"))
        #expect(!taken.isEmpty && taken != other)
        #expect(!taken.contains("vault"))
    }

    // MARK: - The add form

    @Test func hostsAreLowercasedDeduplicatedAndReadFromPastedAddresses() throws {
        let hosts = try PickyVaultFormPolicy.hosts("API.Linear.app\nhttps://sentry.io/api/0/\napi.linear.app, us.sentry.io").get()
        #expect(hosts == ["api.linear.app", "sentry.io", "us.sentry.io"])
    }

    @Test func aHostTheHostWouldRefuseIsNamedBeforeAnythingIsSent() {
        for bad in ["*.example.com", "example.com:8443", "http://example.com", "example.com/path", "-bad.example", "bad_host.example"] {
            let result = PickyVaultFormPolicy.hosts(bad)
            guard case .failure(.hostInvalid) = result else {
                Issue.record("\(bad) was accepted")
                continue
            }
        }
        #expect(PickyVaultFormPolicy.hosts("  \n ") == .failure(.hostsMissing))
        let many = (1...11).map { "h\($0).example" }.joined(separator: "\n")
        #expect(PickyVaultFormPolicy.hosts(many) == .failure(.hostsTooMany))
    }

    @Test func aMethodLimitOfNoneOrAllMeansNoLimit() {
        #expect(PickyVaultFormPolicy.methods([]) == nil)
        #expect(PickyVaultFormPolicy.methods(Set(PickyVaultFormPolicy.allMethods)) == nil)
        #expect(PickyVaultFormPolicy.methods(["POST", "GET"]) == ["GET", "POST"])
    }

    @Test func pathsMustStartWithASlash() throws {
        #expect(try PickyVaultFormPolicy.pathPrefixes("").get() == nil)
        #expect(try PickyVaultFormPolicy.pathPrefixes("/api/0/\n/v1/").get() == ["/api/0/", "/v1/"])
        #expect(PickyVaultFormPolicy.pathPrefixes("api/0/") == .failure(.pathInvalid("api/0/")))
    }

    @Test func aHeaderNameIsAnHTTPToken() {
        #expect(PickyVaultFormPolicy.headerName("X-API-Key") == .success("X-API-Key"))
        #expect(PickyVaultFormPolicy.headerName("Bad Header") == .failure(.headerInvalid))
        #expect(PickyVaultFormPolicy.headerName(" ") == .failure(.headerInvalid))
        #expect(PickyVaultFormPolicy.prefix("Bearer ") == .success("Bearer "))
        #expect(PickyVaultFormPolicy.prefix("a\nb") == .failure(.prefixInvalid))
    }

    @Test func aCompleteFormBecomesTheItemTheHostIsToldAbout() throws {
        var form = PickyVaultFormValues()
        form.name = "  Linear API "
        form.token = "lin_api_x"
        form.hostsText = "api.linear.app"
        form.headerPreset = .authorization
        form.methods = ["GET"]
        form.subject = .pickle
        form.approval = .askThenDeny(seconds: 30)
        form.enabled = false

        let item = try form.newItem().get()
        #expect(item.name == "Linear API")
        #expect(item.hosts == ["api.linear.app"] && item.header == "Authorization" && item.prefix == "")
        #expect(item.methods == ["GET"] && item.pathPrefixes == nil)
        #expect(item.subject == .pickle && item.approval == .ask && item.askTimeoutSeconds == 30 && item.enabled == false)
    }

    @Test func aNewItemStartsAtNotifyThenUseAfterFiveSeconds() throws {
        var token = PickyVaultFormValues()
        token.name = "Linear API"
        token.token = "lin_api_x"
        token.hostsText = "api.linear.app"
        var login = PickyVaultFormValues()
        login.kind = .login
        login.name = "GitHub"
        login.password = "pw"
        login.hostsText = "github.com"

        for form in [token, login] {
            #expect(form.approval == .notify(seconds: 5))
            let item = try form.newItem().get()
            #expect(item.approval == .notify && item.notifySeconds == 5 && item.askTimeoutSeconds == nil)
        }
    }

    @Test func theFirstThingToFixIsTheNameThenTheTokenThenTheTarget() {
        var form = PickyVaultFormValues()
        #expect(form.newItem() == .failure(.nameMissing))
        form.name = "N"
        #expect(form.newItem() == .failure(.tokenMissing))
        form.token = "t"
        // A token needs no destination; one that is written still has to be a host.
        form.hostsText = "*.example.com"
        #expect(form.newItem() == .failure(.hostInvalid("*.example.com")))
        form.hostsText = "a.example"
        form.headerPreset = .custom
        form.customHeader = "Bad Header"
        #expect(form.newItem() == .failure(.headerInvalid))
        form.name = String(repeating: "n", count: 81)
        #expect(form.newItem() == .failure(.nameTooLong))
    }

    @Test func editingSendsOnlyWhatChanged() throws {
        let original = item(name: "Sentry API", hosts: ["sentry.io"])
        var form = PickyVaultFormValues(item: original)
        #expect(try form.patch(from: original).get().isEmpty)

        form.name = "Sentry"
        #expect(try form.patch(from: original).get() == PickyVaultItemPatch(name: "Sentry"))

        form.hostsText = "sentry.io\nus.sentry.io"
        let patch = try form.patch(from: original).get()
        #expect(patch.target?.hosts == ["sentry.io", "us.sentry.io"])
        #expect(patch.target?.header == "Authorization" && patch.target?.prefix == "Bearer ")
    }

    // MARK: - The note on when to use an item (docs/vault-implementation.md 16)

    @Test func aNewItemCarriesItsNoteWithoutTheSpaceAroundItAndNoneWhenTheBoxIsEmpty() throws {
        var form = PickyVaultFormValues()
        form.name = "ElevenLabs"
        form.token = "sk_live_0123456789"
        #expect(try form.newItem().get().note == nil)
        #expect(try form.newItem().get().draft(id: "x").note == nil)

        form.noteText = "  영상 나레이션 음성을\n만들 때 \n"
        #expect(try form.newItem().get().draft(id: "x").note == "영상 나레이션 음성을\n만들 때")
    }

    @Test func aNoteLongerThanTheHostTakesIsRefusedBeforeItIsSent() {
        var form = PickyVaultFormValues()
        form.name = "ElevenLabs"
        form.token = "sk_live_0123456789"
        form.noteText = String(repeating: "가", count: 200)
        #expect((try? form.newItem().get()) != nil)
        form.noteText += "나"
        #expect(form.newItem() == .failure(.noteTooLong))
        // The Host counts code points, so an emoji of several is counted the same way here.
        form.noteText = String(repeating: "👨‍👩‍👧", count: 41)
        #expect(form.newItem() == .failure(.noteTooLong))
    }

    @Test func aNoteThatHoldsTheValueBeingAddedIsRefusedBecauseAgentsReadTheNote() {
        var token = PickyVaultFormValues()
        token.name = "ElevenLabs"
        token.token = " sk_live_0123456789\n"
        token.noteText = "나레이션을 만들 때. 키는 sk_live_0123456789"
        #expect(token.newItem() == .failure(.noteHoldsValue))
        token.noteText = "나레이션을 만들 때"
        #expect((try? token.newItem().get()) != nil)

        var login = PickyVaultFormValues()
        login.kind = .login
        login.name = "GitHub"
        login.hostsText = "github.com"
        login.password = "correct horse"
        login.noteText = "비밀번호는 correct horse"
        #expect(login.newItem() == .failure(.noteHoldsValue))
        // A few characters turn up in ordinary words, so a short value is not looked for.
        login.password = "pr"
        login.noteText = "PR을 확인할 때 (pr review)"
        #expect((try? login.newItem().get()) != nil)
    }

    @Test func editingTheNoteSendsTheNewTextAndAnEmptyOneToRemoveIt() throws {
        let plain = item(name: "Sentry API", hosts: ["sentry.io"])
        var form = PickyVaultFormValues(item: plain)
        form.noteText = " 장애를 조사할 때 "
        #expect(try form.patch(from: plain).get() == PickyVaultItemPatch(note: "장애를 조사할 때"))

        var noted = plain
        noted.note = "장애를 조사할 때"
        form = PickyVaultFormValues(item: noted)
        #expect(form.noteText == "장애를 조사할 때")
        #expect(try form.patch(from: noted).get().isEmpty)
        form.noteText = "   "
        #expect(try form.patch(from: noted).get() == PickyVaultItemPatch(note: ""))
        // The list shows the change before the Host answers.
        #expect(noted.applying(PickyVaultItemPatch(note: "")).note == nil)
        #expect(plain.applying(PickyVaultItemPatch(note: "배포할 때")).note == "배포할 때")
        #expect(noted.applying(PickyVaultItemPatch(enabled: false)).note == "장애를 조사할 때")
    }

    @Test func anExistingItemOpensTheFormOnTheSameValues() {
        let original = PickyVaultItem(
            id: "a", name: "X", target: PickyVaultTarget(hosts: ["a.example", "b.example"], header: "X-Key", prefix: "Token ", methods: ["GET"], pathPrefixes: ["/v1/"]),
            subject: .main, approval: .notify, notifySeconds: 10, createdAt: Date(timeIntervalSince1970: 0)
        )
        let form = PickyVaultFormValues(item: original)
        #expect(form.headerPreset == .custom && form.customHeader == "X-Key" && form.customPrefix == "Token ")
        #expect(form.methods == ["GET"] && form.pathsText == "/v1/")
        #expect(form.subject == .main && form.approval == .notify(seconds: 10))
        #expect(form.hostsText == "a.example\nb.example")
        #expect(PickyVaultHeaderPreset(header: "authorization", prefix: "Bearer ") == .bearer)
    }

    // MARK: - The question to use a token

    private func request(
        scopes: [String] = ["once", "session", "always"],
        requesterKind: String = "pickle",
        requesterLabel: String? = "릴리즈 준비",
        timeoutSeconds: Int? = 30,
        omitting omitted: String? = nil,
        item: String = "Sentry API",
        target: String = "GET sentry.io/api/0/projects/",
        route: String? = nil,
        secrets: [String]? = nil,
        requesterTask: String? = nil
    ) throws -> PickyExtensionUiRequest {
        var params: [String: Any] = ["item": item, "requesterKind": requesterKind, "target": target, "scopes": scopes]
        if let requesterTask { params["requesterTask"] = requesterTask }
        if let route { params["route"] = route }
        if let secrets { params["secrets"] = secrets }
        if let requesterLabel { params["requesterLabel"] = requesterLabel }
        if let timeoutSeconds { params["timeoutSeconds"] = timeoutSeconds }
        if let omitted { params[omitted] = nil }
        let object: [String: Any] = [
            "id": "q1", "sessionId": "session-42", "method": "askUserQuestion", "title": "Use Sentry API?", "createdAt": "2026-11-13T02:00:00.000Z",
            "questions": [["id": "scope", "type": "radio", "prompt": "Scope", "options": scopes.map { ["value": $0, "label": $0.capitalized] }, "allowOther": true]],
            "presentation": ["code": "vaultUseApproval", "params": params],
        ]
        let data = try JSONSerialization.data(withJSONObject: object)
        return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyExtensionUiRequest.self, from: data)
    }

    @Test func aPickleIsOfferedTheThreeScopesInTheOrderTheCardListsThem() throws {
        let card = try request().localizedForDisplay()
        let options = try #require(card.questions?.first?.options)
        #expect(options.map(\.value) == ["once", "session", "always"])
        #expect(options.allSatisfy { !$0.label.isEmpty })
        // Only the last two say what they change.
        #expect(options.map { $0.description != nil } == [false, true, true])
    }

    @Test func theMainAgentIsOfferedOnlyWhatTheDaemonOffered() throws {
        let card = try request(scopes: ["once", "always"], requesterKind: "main", requesterLabel: "Picky").localizedForDisplay()
        #expect(card.questions?.first?.options?.map(\.value) == ["once", "always"])
        let external = try request(scopes: ["once"], requesterKind: "main", requesterLabel: nil).localizedForDisplay()
        #expect(external.questions?.first?.options?.map(\.value) == ["once"])
    }

    @Test func theCardStartsOnThisTimeOnlyAndHasNoRowForTypingAnAnswer() throws {
        let question = try #require(try request().localizedForDisplay().questions?.first)
        #expect(question.defaultValue == .string("once"))
        #expect(question.allowsOther == false)
        #expect(question.type == .radio)
        #expect(question.prompt == nil)
        var form = PickyAskUserQuestionFormState()
        form.seedDefaults(for: [question])
        #expect(form.isOptionSelected(question: question, index: 0, value: "once"))
        #expect(form.isSubmittable(questions: [question]))
    }

    @Test func theCardStartsOnTheFirstScopeOfferedWhenThisTimeIsNotOffered() throws {
        let question = try #require(try request(scopes: ["always", "session"]).localizedForDisplay().questions?.first)
        #expect(question.defaultValue == .string("session"))
        var form = PickyAskUserQuestionFormState()
        form.seedDefaults(for: [question])
        #expect(form.isOptionSelected(question: question, index: 0, value: "session"))
    }

    @Test func aScopeTheAppDoesNotKnowIsNotOfferedAndNoScopeFallsBackToThisTimeOnly() throws {
        let odd = try request(scopes: ["forever", "session"]).vaultApproval
        #expect(odd?.scopes == [.session])
        let none = try request(scopes: []).vaultApproval
        #expect(none?.scopes == [.once])
    }

    @Test func theTitleAndSentenceNameTheItemWhoAsksAndWhatForInTheUsersOwnWords() throws {
        let card = try request().localizedForDisplay()
        let title = try #require(card.title)
        let detail = try #require(card.description)
        #expect(title.contains("Sentry API"))
        #expect(detail.contains("릴리즈 준비") && detail.contains("GET sentry.io/api/0/projects/"))
        // The main agent's own name is the user's text: the sentence names its role, whatever the name is.
        let main = try request(requesterKind: "main", requesterLabel: "Jarvis").localizedForDisplay().description ?? ""
        #expect(main.contains("GET sentry.io/api/0/projects/"))
        #expect(!main.contains("Jarvis"))
    }

    @Test func aNameWithMarkdownCharactersIsShownAsTyped() {
        #expect(PickyVaultApprovalPresentation.escapeMarkdown("my*key_[x]") == "my\\*key\\_\\[x\\]")
    }

    @Test func onlyAVaultQuestionIsAVaultApproval() throws {
        #expect(try request().vaultApproval != nil)
        let gmail = PickyExtensionUiRequest(
            id: "g", sessionId: "s", method: "askUserQuestion", createdAt: Date(timeIntervalSince1970: 0),
            presentation: PickyExtensionUiPresentation(code: .connectorGmailSearch, params: PickyExtensionUiPresentationParams(query: "invoice"))
        )
        #expect(gmail.vaultApproval == nil)
    }

    @Test func aQuestionMissingWhatItNeedsFallsBackToTheDaemonsOwnText() throws {
        let broken = try request(omitting: "target")
        #expect(broken.presentation?.code == nil)
        #expect(broken.vaultApproval == nil)
        let shown = broken.localizedForDisplay()
        #expect(shown.title == "Use Sentry API?")
    }

    @Test func silenceDeniesAtTheCreationTimePlusTheLimit() throws {
        let card = try #require(try request(timeoutSeconds: 30).vaultApproval)
        let created = Date(timeIntervalSince1970: 1_000)
        let deadline = try #require(card.deadline(createdAt: created))
        #expect(deadline == Date(timeIntervalSince1970: 1_030))
        #expect(PickyVaultApprovalPresentation.remainingSeconds(until: deadline, now: Date(timeIntervalSince1970: 1_006.2)) == 24)
        #expect(PickyVaultApprovalPresentation.remainingSeconds(until: deadline, now: Date(timeIntervalSince1970: 1_031)) == 0)
        #expect(try #require(try request(timeoutSeconds: nil).vaultApproval).deadline(createdAt: created) == nil)
    }

    // MARK: - The question to type a login or register an OTP

    @Test func aLoginTypedIntoAPageOffersAlwaysEvenWhenItTypesAnOtp() throws {
        let card = try request(item: "GitHub", target: "github.com/login", route: "browser", secrets: ["password", "otp"]).localizedForDisplay()
        let options = try #require(card.questions?.first?.options)
        #expect(options.map(\.value) == ["once", "session", "always"])
        // "Always" says it covers every secret the use types.
        let always = try #require(options.last?.description)
        let passwordOnly = try #require(try request(route: "browser", secrets: ["password"]).localizedForDisplay().questions?.first?.options?.last?.description)
        let otpOnly = try #require(try request(route: "browser", secrets: ["otp"]).localizedForDisplay().questions?.first?.options?.last?.description)
        #expect(Set([always, passwordOnly, otpOnly]).count == 3)
    }

    @Test func theSentenceNamesTheSiteAndWhichSecretsAreTyped() throws {
        let both = try request(item: "GitHub", target: "github.com/login", route: "browser", secrets: ["password", "otp"]).localizedForDisplay()
        let passwordOnly = try request(item: "GitHub", target: "github.com/login", route: "browser", secrets: ["password"]).localizedForDisplay()
        let usernameOnly = try request(item: "GitHub", target: "github.com/login", route: "browser", secrets: []).localizedForDisplay()
        for card in [both, passwordOnly, usernameOnly] {
            #expect(card.title?.contains("GitHub") == true)
            #expect(card.description?.contains("github.com/login") == true && card.description?.contains("릴리즈 준비") == true)
        }
        #expect(Set([both.description, passwordOnly.description, usernameOnly.description]).count == 3)
        // The login is not a token: the title does not ask about a token.
        let token = try request(item: "GitHub").localizedForDisplay()
        #expect(token.title != both.title)
    }

    @Test func anOtpRegistrationWarnsAboutTheAuthenticatorTheUserAlreadyHasAndIsAllowedByRegistering() throws {
        let enroll = try #require(try request(scopes: ["once"], requesterKind: "main", requesterLabel: nil, item: "AWS 콘솔", target: "signin.aws.amazon.com/mfa", route: "otpEnroll").vaultApproval)
        let card = try request(scopes: ["once"], requesterKind: "main", requesterLabel: nil, item: "AWS 콘솔", target: "signin.aws.amazon.com/mfa", route: "otpEnroll").localizedForDisplay()
        #expect(card.title?.contains("AWS 콘솔") == true)
        #expect(card.description?.contains("signin.aws.amazon.com/mfa") == true)
        // The warning is a paragraph of its own under the sentence.
        #expect(card.description?.components(separatedBy: "\n\n").count == 2)
        let token = try #require(try request().vaultApproval)
        #expect(enroll.allowTitle != token.allowTitle)
        #expect(try #require(try request(route: "browser", secrets: ["password"]).vaultApproval).allowTitle == token.allowTitle)
    }

    @Test func aCardWithOnlyThisTimeHasNoRowToChooseFromButStillAnswersOnce() throws {
        let once = try #require(try request(scopes: ["once"]).vaultApproval)
        #expect(!once.showsScopeChoice)
        let question = try #require(try request(scopes: ["once"]).localizedForDisplay().questions?.first)
        var form = PickyAskUserQuestionFormState()
        form.seedDefaults(for: [question])
        #expect(form.isSubmittable(questions: [question]))
        #expect(try #require(try request(scopes: ["once", "always"]).vaultApproval).showsScopeChoice)
    }

    @Test func aRouteThisAppDoesNotKnowKeepsTheDaemonsOwnText() throws {
        let future = try request(route: "wire-transfer")
        #expect(future.vaultApproval == nil)
        #expect(future.localizedForDisplay().title == "Use Sentry API?")
        // A request from a Host that predates routes is a request.
        #expect(try #require(try request().vaultApproval).route == .http)
    }

    // MARK: - Logins in the list, the form, and the log

    private func login(otp: PickyVaultOtpSettings? = nil) -> PickyVaultItem {
        PickyVaultItem(
            id: "g", name: "GitHub", kind: .login, target: PickyVaultTarget(hosts: ["github.com"], username: "me@example.com"),
            otp: otp, createdAt: Date(timeIntervalSince1970: 0)
        )
    }

    @Test func aLoginRowNamesTheSiteAndTheUsernameAndTheSearchFindsBoth() {
        #expect(PickyVaultListPresentation.subtitle(login()) == "github.com · me@example.com")
        #expect(PickyVaultListPresentation.items([login()], tab: .all, query: "ME@EXAMPLE").count == 1)
        #expect(PickyVaultListPresentation.items([login()], tab: .all, query: "github").count == 1)
    }

    @Test func aLoginFormBecomesALoginTheHostIsToldAbout() throws {
        var form = PickyVaultFormValues()
        form.kind = .login
        form.name = " GitHub "
        form.hostsText = "https://github.com/login\nGITHUB.com"
        form.username = " me@example.com "
        form.password = "  p@ss word "
        form.subject = .main

        let item = try form.newItem().get()
        #expect(item.kind == .login && item.name == "GitHub" && item.username == "me@example.com")
        // The pasted address is cut down to its host, once.
        #expect(item.hosts == ["github.com"])
        let draft = item.draft(id: "x")
        #expect(draft.kind == .login && draft.target == PickyVaultTarget(hosts: ["github.com"], username: "me@example.com"))
        #expect(item.primarySlot == .password)
    }

    @Test func aLoginNeedsAPasswordAndSitesWithADotButNotAnyToken() {
        var form = PickyVaultFormValues()
        form.kind = .login
        form.name = "N"
        form.hostsText = "github.com"
        #expect(form.newItem() == .failure(.passwordMissing))
        form.password = "x"
        form.token = ""
        #expect(throws: Never.self) { try form.newItem().get() }
        // `com` alone would cover every site under it.
        form.hostsText = "com"
        #expect(form.newItem() == .failure(.hostNeedsDot("com")))
        form.hostsText = "github.com\nlocalhost"
        #expect(form.newItem() == .failure(.hostNeedsDot("localhost")))
        form.hostsText = "github.com"
        form.username = String(repeating: "u", count: 201)
        #expect(form.newItem() == .failure(.usernameTooLong))
    }

    @Test func aTokenKeepsItsOwnRulesAndStillAcceptsABareHost() {
        // The dot rule is for logins: a token goes to exact hosts, so an internal name is fine.
        #expect(PickyVaultFormPolicy.hosts("localhost") == .success(["localhost"]))
        #expect(PickyVaultFormPolicy.loginHosts("localhost") == .failure(.hostNeedsDot("localhost")))
    }

    @Test func editingALoginSendsItsSitesAndUsernameAsOneTarget() throws {
        let original = login()
        var form = PickyVaultFormValues(item: original)
        #expect(form.kind == .login && form.username == "me@example.com" && form.hostsText == "github.com")
        #expect(try form.patch(from: original).get().isEmpty)

        form.username = "other@example.com"
        form.hostsText = "github.com\ngithub.io"
        let patch = try form.patch(from: original).get()
        #expect(patch.target == PickyVaultTarget(hosts: ["github.com", "github.io"], username: "other@example.com"))
    }

    @Test func theOtpIsApprovedByItsOwnThreeNumbersWithTheSameChoices() {
        let otp = PickyVaultOtpSettings(approval: .ask, notifySeconds: 5, askTimeoutSeconds: 60)
        #expect(PickyVaultApprovalChoice(otp: otp) == .askThenDeny(seconds: 60))
        #expect(PickyVaultApprovalChoice(otp: PickyVaultOtpSettings(approval: .notify, notifySeconds: 7)) == .notify(seconds: 7))
        #expect(PickyVaultApprovalChoice(otp: PickyVaultOtpSettings(approval: .unknown, notifySeconds: 5)) == .ask)
        // The choice changes the OTP's numbers and leaves the password's alone.
        let patch = PickyVaultApprovalChoice.notify(seconds: 10).otpPatch
        #expect(patch.approval == nil && patch.notifySeconds == nil)
        #expect(patch.otp == .set(PickyVaultOtpPatch(approval: .notify, notifySeconds: 10)))
        // The menu offers an OTP's own unusual number too.
        let odd = PickyVaultApprovalChoice.options(forOtp: PickyVaultOtpSettings(approval: .notify, notifySeconds: 7))
        #expect(odd.contains(.notify(seconds: 7)))
        // What the list shows while the Host's answer is on its way.
        let applied = login(otp: otp).applying(PickyVaultApprovalChoice.direct.otpPatch)
        #expect(applied.otp?.approval == .direct && applied.approval == login(otp: otp).approval)
        #expect(login(otp: otp).applying(PickyVaultItemPatch(otp: .remove)).otp == nil)
    }

    @Test func aUseThatTypedALoginOrRegisteredAnOtpSaysSoAndASiteMismatchIsExplained() {
        func row(_ route: PickyVaultUseRoute, outcome: PickyVaultUseOutcome = .used, detail: String? = nil) -> PickyVaultUseRowPresentation {
            PickyVaultUsePresentation.row(PickyVaultUse(
                id: 1, itemId: "g", itemName: "GitHub", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
                route: route, target: "github.com/login", approval: .asked, outcome: outcome, detail: detail, at: Date(timeIntervalSince1970: 0)
            ))
        }
        #expect(row(.browser).what.contains("github.com/login"))
        #expect(row(.browser).what != row(.http).what)
        #expect(row(.otpEnroll).what != row(.browser).what)
        // A request needs no label of its own: only the target and how it was allowed.
        #expect(row(.http).what.hasPrefix("github.com/login"))
        let codes = ["vaultPageMismatch", "vaultBrowserUnavailable", "vaultFillFailed", "vaultOtpMissing", "vaultOtpExists", "vaultOtpNoQr", "vaultOtpUnsupported"]
        let notes = Set(codes.map { row(.browser, outcome: .refused, detail: $0).what })
        #expect(notes.count == codes.count)
        #expect(!notes.contains(row(.browser, outcome: .refused, detail: "vaultSomethingNew").what))
    }

    /// Regression (VM check, 2026-11-14): the log showed the Host's English record `fill login.example.com/login (password)`.
    @Test func aLoginRowNamesThePageAndWhatWasTypedAndAnOldRowKeepsItsTarget() {
        func row(secrets: [String]?, target: String = "login.example.com/login") -> String {
            PickyVaultUsePresentation.row(PickyVaultUse(
                id: 1, itemId: "g", itemName: "Login", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
                route: .browser, target: target, secrets: secrets, approval: .notified, outcome: .used, detail: nil, at: Date(timeIntervalSince1970: 0)
            )).what
        }
        let password = row(secrets: ["password"])
        #expect(password.contains("login.example.com/login") && !password.contains("fill") && !password.contains("(password)"))
        // What was typed tells the rows apart, including a page that took only the username.
        #expect(Set([row(secrets: ["password"]), row(secrets: ["otp"]), row(secrets: ["password", "otp"]), row(secrets: [])]).count == 4)
        #expect(row(secrets: nil).contains("login.example.com/login"))
        let old = row(secrets: nil, target: "fill login.example.com/login (password)")
        #expect(old.contains("fill login.example.com/login (password)"))
    }

    @Test func aRememberedPermissionOfALoginSaysWhichSecretItCovers() {
        let password = PickyVaultGrant(itemId: "g", sessionId: "s", secret: .primary, createdAt: Date(timeIntervalSince1970: 0))
        let otp = PickyVaultGrant(itemId: "g", sessionId: "s", secret: .otp, createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyVaultGrantText.secretLabel(password, in: login()) != PickyVaultGrantText.secretLabel(otp, in: login()))
        #expect(PickyVaultGrantText.secretLabel(password, in: item()) == nil)
    }

    // MARK: - Handing OTP registration to an agent

    @Test func registrationGoesToAPickleOnlyForAnItemOnlyPicklesMayUse() {
        #expect(PickyVaultOtpDelegate(subject: .pickle) == .pickle)
        #expect(PickyVaultOtpDelegate(subject: .main) == .main)
        #expect(PickyVaultOtpDelegate(subject: .both) == .main)
    }

    @Test func theMessageToTheMainAgentCountsAsTheUsersOwnAndTheConversationShowsOneLineNotTheInstruction() {
        let submission = PickyVaultOtpHandoff.mainSubmission(itemName: "GitHub", hosts: ["github.com"], locale: Locale(identifier: "en"))
        #expect(submission.context.source == "text")
        // The agent gets the full instruction; the bubble shows a single line that names the login.
        #expect(submission.transcript == submission.context.transcript)
        #expect(submission.transcript.contains("vault_otp_enroll") && submission.transcript.contains("github.com"))
        let shown = submission.context.displayTranscript
        #expect(shown != nil && shown != submission.transcript)
        #expect(shown?.contains("GitHub") == true && shown?.contains("\n") == false)
        #expect(shown?.contains("vault_otp_enroll") == false)
    }

    @Test func theRowSaysWhatThisMacLacksTheValueFirstAndOtherwiseOnlyTheOtpKey() {
        #expect(PickyVaultListPresentation.missingNote(valueMissing: false, otpMissing: false) == nil)
        let value = PickyVaultListPresentation.missingNote(valueMissing: true, otpMissing: false)
        let otp = PickyVaultListPresentation.missingNote(valueMissing: false, otpMissing: true)
        #expect(value != nil && otp != nil && value != otp)
        #expect(PickyVaultListPresentation.missingNote(valueMissing: true, otpMissing: true) == value)
    }

    // MARK: - The corner card of a waiting use

    @Test func theCardCountsDownToTheHostsFiringTime() {
        let notice = PickyVaultNotice(
            id: "n", itemId: "a", itemName: "Linear API",
            requester: PickyVaultRequester(kind: .pickle, sessionId: "s", label: "이슈 정리"), target: "POST api.linear.app/graphql",
            startedAt: Date(timeIntervalSince1970: 100), firesAt: Date(timeIntervalSince1970: 105)
        )
        let start = PickyVaultNoticePresentation(notice, now: Date(timeIntervalSince1970: 100))
        #expect(start.remainingSeconds == 5 && start.fractionLeft == 1)
        let mid = PickyVaultNoticePresentation(notice, now: Date(timeIntervalSince1970: 101.5))
        #expect(mid.remainingSeconds == 4)
        #expect(abs(mid.fractionLeft - 0.7) < 0.0001)
        let late = PickyVaultNoticePresentation(notice, now: Date(timeIntervalSince1970: 130))
        #expect(late.remainingSeconds == 0 && late.fractionLeft == 0)
        #expect(start.title.contains("Linear API"))
        #expect(start.detail.contains("이슈 정리") && start.detail.contains("POST api.linear.app/graphql"))
        // The seconds show once, in the badge: the sentence under the title does not repeat them.
        #expect(!start.detail.contains("5"))
    }

    /// Regression (VM check, 2026-11-14): the card showed the Host's English record `fill login.example.com/login (password)`.
    @Test func theCardWordsALoginAndAnOtpRegistrationFromTheRouteAndNeverShowsTheHostsEnglishRecord() {
        func detail(_ route: PickyVaultUseRoute?, secrets: [String]?, target: String = "login.example.com/login") -> String {
            let notice = PickyVaultNotice(
                id: "n", itemId: "a", itemName: "Login", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
                route: route, target: target, secrets: secrets,
                startedAt: Date(timeIntervalSince1970: 100), firesAt: Date(timeIntervalSince1970: 105)
            )
            return PickyVaultNoticePresentation(notice, now: Date(timeIntervalSince1970: 100)).detail
        }
        let variants = [
            detail(.browser, secrets: ["password"]), detail(.browser, secrets: ["otp"]),
            detail(.browser, secrets: ["password", "otp"]), detail(.browser, secrets: []), detail(.otpEnroll, secrets: nil),
        ]
        #expect(Set(variants).count == variants.count)
        for text in variants {
            #expect(text.contains("login.example.com/login") && !text.contains("fill ") && !text.contains("(password)"))
        }
        // A request keeps its `GET host/path`; a Host that sent no route reads as a request.
        #expect(detail(.http, secrets: nil, target: "GET api.example.com/v1").hasSuffix("GET api.example.com/v1"))
        #expect(detail(nil, secrets: nil, target: "GET api.example.com/v1").hasSuffix("GET api.example.com/v1"))
    }
}
