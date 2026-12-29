//
//  PickyLocalCalendarProtocolContractTests.swift
//  PickyTests
//
//  The messages of the calendar events kept in Picky, pinned by contracts/local-calendar/. The TypeScript half is
//  agentd/src/host/local-calendar.test.ts.
//

import Foundation
import Testing
@testable import Picky

struct PickyLocalCalendarProtocolContractTests {
    private let korea: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        return calendar
    }()

    private func fixture(_ name: String) throws -> Data {
        let urls = try fixtureURLs(in: "contracts/local-calendar")
        let url = try #require(urls.first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func date(_ text: String) throws -> Date { try #require(ISO8601DateFormatter().date(from: text)) }

    @Test func theCommandsTheAppBuildsMatchTheirFixtures() throws {
        let week = DateInterval(start: try date("2027-01-03T15:00:00Z"), end: try date("2027-01-10T15:00:00Z"))
        let visit = PickyLocalCalendarDraft(title: "치과", time: .timed(start: try date("2027-01-05T05:00:00Z"), end: try date("2027-01-05T06:00:00Z")),
                                            location: "연세바른치과 3층", notes: "신분증 챙기기")
        let vacation = PickyLocalCalendarDraft(title: "연차", time: .allDay(firstDay: .init(text: "2027-01-07"), lastDay: .init(text: "2027-01-08")), location: "", notes: "")
        var moved = visit
        moved.title = "치과 (변경)"
        moved.time = .timed(start: try date("2027-01-05T06:00:00Z"), end: try date("2027-01-05T07:00:00Z"))
        moved.location = ""
        let built: [String: PickyCommandEnvelope] = [
            "list-local-calendar-events.command.json": .listLocalCalendarEvents(in: week, calendar: korea, id: "localcal-cmd-list-001"),
            "add-local-calendar-event.command.json": .addLocalCalendarEvent("picky:dentist", visit, id: "localcal-cmd-add-001"),
            "add-local-calendar-event-all-day.command.json": .addLocalCalendarEvent("picky:off", vacation, id: "localcal-cmd-add-day-001"),
            "update-local-calendar-event.command.json": .updateLocalCalendarEvent("picky:dentist", to: moved, id: "localcal-cmd-update-001"),
            "remove-local-calendar-event.command.json": .removeLocalCalendarEvent("picky:dentist", id: "localcal-cmd-remove-001"),
        ]
        let names = try fixtureURLs(in: "contracts/local-calendar").map(\.lastPathComponent).filter { $0.hasSuffix(".command.json") }
        #expect(names == built.keys.sorted())
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            let sent = try #require(try JSONSerialization.jsonObject(with: encoded) as? NSDictionary)
            let expected = try #require(try JSONSerialization.jsonObject(with: fixture(name)) as? NSDictionary)
            #expect(sent == expected, "\(name)")
        }
    }

    @Test func theHostsAnswersDecode() throws {
        func decode(_ name: String) throws -> PickyLocalCalendarMessage? {
            let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixture(name))
            if case .localCalendar(let message) = envelope.event { return message }
            return nil
        }
        let visit = PickyLocalCalendarEvent(id: "picky:dentist", title: "치과", time: .timed(start: try date("2027-01-05T05:00:00Z"), end: try date("2027-01-05T06:00:00Z")),
                                            location: "연세바른치과 3층", notes: "신분증 챙기기")
        let vacation = PickyLocalCalendarEvent(id: "picky:off", title: "연차", time: .allDay(firstDay: .init(text: "2027-01-07"), lastDay: .init(text: "2027-01-08")))
        #expect(try decode("local-calendar-command-result-list.event.json") == .commandResult(.init(commandId: "localcal-cmd-list-001", event: nil, events: [vacation, visit])))
        #expect(try decode("local-calendar-command-result-event.event.json") == .commandResult(.init(commandId: "localcal-cmd-add-001", event: visit, events: nil)))
        #expect(try decode("local-calendar-command-result-removed.event.json") == .commandResult(.init(commandId: "localcal-cmd-remove-001", event: nil, events: nil)))
        #expect(try decode("local-calendar-changed.event.json") == .changed)
    }
}
